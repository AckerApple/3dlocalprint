import { mountCheckoutPrintQr } from "./cart-print-qr.js";
import { productDetailLink } from "./product-detail-link.js";
import { checkoutItemTitle } from "./checkout-item-title.js";
import { checkoutBlockReason, openHostedOrderCheckout } from "./order-checkout-link.js";
import { isNameBadgeProduct, validateBadgeName } from "./name-badges.js";
import { loadProducts } from "./admin/shared/firebase.js";
import { fetchApiWithFallback } from "./api-url.js";
import type { ProductItem } from "./types/product.js";
import { effectiveTaxPercent, type CheckoutTaxBreakdown } from "../firebase-hosting/functions/src/orderTax.js";
import {
  clearCart,
  loadCart,
  removeFromCart,
  updateCartItemQuantity,
  type CartItem,
} from "./cart-store.js";
import {
  tag,
  tagElement,
  section,
  div,
  h2,
  p,
  img,
  input,
  label,
  a,
  button,
  strong,
  span,
} from "taggedjs";
import { Subject } from "taggedjs/js/subject/Subject.class.js";
import { subscribe } from "taggedjs/js/TagJsTags/subscribe.function.js";

const root = document.getElementById("homeCartRoot");
if (root) mountCheckoutPrintQr(document.querySelector<HTMLElement>(".home-main-cart > .cart-page-title"));
const cartRender$ = new Subject<number>(0, (subscription) => {
  subscription.next(0);
});
let cartMounted = false;
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);
const localStripeSandboxEngaged = LOCAL_HOSTNAMES.has(window.location.hostname);
let stripePublishableKey = String(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || "").trim();
let orderId=new URLSearchParams(window.location.search).get("orderId")||"";
const orderSessionProof=new URLSearchParams(window.location.hash.slice(1)).get("checkout")||"";
const shortPayPage=/^\/pay(?:\/index\.html)?\/?$/.test(window.location.pathname);
const checkoutToken=shortPayPage?window.location.hash.slice(1):"";
const buyerCredentials=()=>shortPayPage?{token:checkoutToken}:{orderId,sessionId:orderSessionProof};
const orderMode=Boolean(orderId)||shortPayPage;
let cartRequestKey=crypto.randomUUID();
type OrderCheckoutView={id:string;customerReference?:string;canPay:boolean;canStartCheckout:boolean;stripeMode:string;status:string;paymentStatus:string;currency:string;amountTotal:number;checkoutTax?:CheckoutTaxBreakdown;lineItems:Array<{productId:string;variationId:string;badgeName:string;title:string;quantity:number;unitAmount:number;currency:string;imageUrl:string;complimentary?:boolean;catalogUnitAmount?:number}>};
let existingOrder:OrderCheckoutView|null=null;
let previewGeneration=0;
const expectedSandbox=()=>orderMode?existingOrder?.stripeMode==="sandbox":localStripeSandboxEngaged;
const selectOrderKey=()=>{const fallback=String(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY||"").trim();const explicit=String(expectedSandbox()?import.meta.env.VITE_STRIPE_TEST_PUBLISHABLE_KEY||"":import.meta.env.VITE_STRIPE_LIVE_PUBLISHABLE_KEY||"").trim();stripePublishableKey=explicit||fallback;};
selectOrderKey();
const STRIPE_JS_URL = "https://js.stripe.com/clover/stripe.js";

type EmbeddedCheckout = {
  mount: (selector: string | HTMLElement) => void;
  destroy: () => void;
};

type StripeClient = {
  initEmbeddedCheckout: (options: { clientSecret: string }) => Promise<EmbeddedCheckout>;
};

declare global {
  interface Window {
    Stripe?: (publishableKey: string) => StripeClient;
  }
}

let embeddedCheckout: EmbeddedCheckout | null = null;
let stripeScriptPromise: Promise<void> | null = null;
let checkoutGeneration = 0;

type ProductVariationView = {
  id: string;
  label: string;
  unitAmount: number;
  active: boolean;
};

type CartViewState = {
  loading: boolean;
  products: ProductItem[];
  statusText: string;
  checkoutLoading: boolean;
  termsAccepted: boolean;
  organizationCheckout: boolean;
  organizationEmail: string;
  exemptionCertificateNumber: string;
  verifiedOrganizationName: string;
  organizationVerifyLoading: boolean;
  embeddedCheckoutOpen: boolean;
};

const savedOrganizationIdentity = (() => {
  try {
    return JSON.parse(localStorage.getItem("organizationCheckoutIdentity") || "{}");
  } catch {
    return {};
  }
})();

const cartState: CartViewState = {
  loading: true,
  products: [],
  statusText: "",
  checkoutLoading: false,
  termsAccepted: false,
  organizationCheckout: Boolean(savedOrganizationIdentity.email),
  organizationEmail: String(savedOrganizationIdentity.email || ""),
  exemptionCertificateNumber: String(savedOrganizationIdentity.certificateNumber || ""),
  verifiedOrganizationName: "",
  organizationVerifyLoading: false,
  embeddedCheckoutOpen: false,
};

const loadStripeJs = () => {
  if (window.Stripe) return Promise.resolve();
  if (stripeScriptPromise) return stripeScriptPromise;
  stripeScriptPromise = new Promise<void>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(`script[src="${STRIPE_JS_URL}"]`);
    const script = existingScript || document.createElement("script");
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => { stripeScriptPromise=null; script.remove(); reject(new Error("Stripe checkout could not be loaded. Try again.")); }, { once: true });
    if (!existingScript) {
      script.src = STRIPE_JS_URL;
      script.async = true;
      document.head.append(script);
    }
  });
  return stripeScriptPromise;
};

const mountEmbeddedCheckout = async (clientSecret: string, generation: number) => {
  if (!stripePublishableKey) {
    throw new Error("Stripe publishable key is not configured.");
  }
  
  await loadStripeJs();
  
  if (!window.Stripe) {
    throw new Error("Stripe checkout is unavailable.");
  }
  if (generation !== checkoutGeneration) return;
  const candidate = await window.Stripe(stripePublishableKey).initEmbeddedCheckout({ clientSecret });
  if (generation !== checkoutGeneration || !cartState.embeddedCheckoutOpen) { candidate.destroy(); return; }
  if (!document.getElementById("stripeEmbeddedCheckout")) await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
  const container=document.getElementById("stripeEmbeddedCheckout");
  if (!container || generation !== checkoutGeneration) {candidate.destroy();return;}
  embeddedCheckout?.destroy();
  embeddedCheckout=candidate;
  candidate.mount(container);
};

const formatPrice = (unitAmount = 0, currency = "usd") =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: String(currency || "usd").toUpperCase(),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format((Math.max(0, Number(unitAmount) || 0)) / 100);

const mapProducts = (items: ProductItem[]) =>
  new Map((Array.isArray(items) ? items : []).map((item) => [item.id, item]));

const normalizeVariations = (product: ProductItem): ProductVariationView[] =>
  (Array.isArray(product?.variations) ? product.variations : [])
    .map((variation) => ({
      id: String(variation?.id || "").trim(),
      label: String(variation?.label || "").trim(),
      unitAmount: Math.max(0, Math.round(Number(variation?.unitAmount) || 0)),
      active: Boolean(variation?.active),
    }))
    .filter((variation) => variation.id && variation.label && variation.active);

const getVariationForCart = (product: ProductItem, variationId = "") => {
  const variations = normalizeVariations(product);
  const normalizedId = String(variationId || "").trim();
  if (normalizedId) {
    const matched = variations.find((variation) => variation.id === normalizedId);
    if (matched) return matched;
  }
  if (variations.length) return variations[0];
  return null;
};

const getPrimaryImageUrl = (product: ProductItem) => {
  const images = Array.isArray(product?.images) ? product.images : [];
  const firstImageUrl = String(images[0]?.imageUrl || "").trim();
  if (firstImageUrl) return firstImageUrl;
  return String(product?.imageUrl || "").trim();
};

type CartProductView = ProductItem & { detailUrl?: string; complimentary?: boolean; catalogUnitAmount?: number };

const getCartViewItems = () => {
  if(orderMode){
    const lines=existingOrder?.lineItems||[];
    const catalog=mapProducts(cartState.products);
    const productsById=new Map(lines.map((x,i)=>[String(i),{id:String(i),title:x.title,unitAmount:x.unitAmount,currency:x.currency,imageUrl:x.imageUrl,complimentary:x.complimentary===true,catalogUnitAmount:x.catalogUnitAmount,images:[],variations:[],detailUrl:productDetailLink(catalog.get(x.productId))} as unknown as CartProductView]));
    return {productsById,cart:lines.map((x,i)=>({productId:String(i),variationId:"",badgeName:x.badgeName,quantity:x.quantity}))};
  }
  const productsById = mapProducts(cartState.products);
  const cart = loadCart().filter((item) => productsById.has(item.productId));
  return {
    productsById,
    cart,
  };
};

const startCheckout = async (cart: CartItem[], productsById: Map<string, ProductItem>, generation: number) => {
  const lineItems = cart
    .map((item) => ({
      item,
      product: productsById.get(item.productId),
    }))
    .filter((entry) => Boolean(entry.product))
    .map(({ item, product }) => {
      return {
        quantity: item.quantity,
        productId: String(product?.id || item.productId || "").trim(),
        variationId: String(item.variationId || "").trim(),
        badgeName: product && isNameBadgeProduct(product) ? validateBadgeName(item.badgeName) : "",
      };
    });

  const response = await fetchApiWithFallback("/api/create-checkout-session", "createCheckoutSession", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Idempotency-Key": lineItems.some(entry=>entry.productId==="checkout-test-1usd") ? cartRequestKey : `cart_${Date.now().toString(36)}`,
    },
    body: JSON.stringify(orderMode?{...buyerCredentials(),termsAccepted:cartState.termsAccepted}:{
      cartItems: lineItems.map((entry) => ({
        productId: entry.productId,
        variationId: entry.variationId,
        quantity: entry.quantity,
        badgeName: entry.badgeName,
      })),
      successUrl: `${window.location.origin}/receipt.html`,
      cancelUrl: `${window.location.origin}/cart.html`,
      organizationEmail: cartState.organizationCheckout ? cartState.organizationEmail : "",
      exemptionCertificateNumber: cartState.organizationCheckout ? cartState.exemptionCertificateNumber : "",
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || "Checkout failed");
  }

  const payload = await response.json();
  if (generation !== checkoutGeneration) return;
  const expectedMode=expectedSandbox()?"sandbox":"live";
  if(payload.stripeMode !== expectedMode)throw new Error("Checkout mode does not match this page. No payment form was opened.");
  if (orderMode && typeof payload.checkoutUrl === "string" && payload.checkoutUrl) {
    openHostedOrderCheckout(payload.checkoutUrl);
    return;
  }
  const clientSecret = String(payload?.clientSecret || "").trim();
  if (clientSecret) {
    cartState.embeddedCheckoutOpen = true;
    setCheckoutStatus("", false);
    renderCartView();
    await mountEmbeddedCheckout(clientSecret,generation);
    return;
  }

  throw new Error("Embedded Checkout session missing in response");
};

const verifyOrganization = async () => {
  const email = cartState.organizationEmail;
  const certificateNumber = cartState.exemptionCertificateNumber;
  const stillCurrent = () => cartState.organizationCheckout && email === cartState.organizationEmail
    && certificateNumber === cartState.exemptionCertificateNumber;
  cartState.organizationVerifyLoading = true;
  cartState.verifiedOrganizationName = "";
  setCheckoutStatus("Verifying organization…");
  renderCartView();
  try {
    const response = await fetchApiWithFallback(
      "/api/organization-checkout/verify",
      "verifyOrganizationCheckout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          certificateNumber,
        }),
      },
    );
    const payload = await response.json().catch(() => ({}));
    if (!stillCurrent()) return;
    if (!response.ok) throw new Error(payload.error || "Organization could not be verified.");
    cartState.verifiedOrganizationName = String(payload.organizationName || "");
    localStorage.setItem("organizationCheckoutIdentity", JSON.stringify({
      email,
      certificateNumber,
    }));
    setCheckoutStatus(`Tax-exempt checkout verified for ${cartState.verifiedOrganizationName}.`);
  } catch (error) {
    if (stillCurrent()) setCheckoutStatus(error instanceof Error ? error.message : "Organization could not be verified.");
  } finally {
    cartState.organizationVerifyLoading = false;
    renderCartView();
  }
};

const renderCartView = () => {
  if (!root) return;
  if (!cartMounted) {
    root.replaceChildren();
    tagElement(CartApp, root);
    cartMounted = true;
    return;
  }
  cartRender$.next((Number(cartRender$.value) || 0) + 1);
};

const setCheckoutStatus = (statusText: string, checkoutLoading = false) => {
  cartState.statusText = statusText;
  cartState.checkoutLoading = checkoutLoading;
};

const checkoutDisabledReason = () => checkoutBlockReason({loading:cartState.loading,opening:cartState.checkoutLoading,embeddedOpen:cartState.embeddedCheckoutOpen,terms:cartState.termsAccepted,organization:!orderMode&&cartState.organizationCheckout,verifiedOrganization:cartState.verifiedOrganizationName,key:stripePublishableKey,local:expectedSandbox(),orderMode,order:existingOrder});

const resetCheckout = () => {
  checkoutGeneration++;
  embeddedCheckout?.destroy();embeddedCheckout=null;
  cartState.embeddedCheckoutOpen=false;cartState.checkoutLoading=false;cartState.statusText="";
};

const handleCheckout = async () => {
  if(cartState.checkoutLoading||cartState.embeddedCheckoutOpen)return;
  const { cart, productsById } = getCartViewItems();
  const reason=checkoutDisabledReason();
  if (reason || !cart.length) {
    setCheckoutStatus(reason || "Your cart is empty.", false);
    renderCartView();
    return;
  }
  const generation=++checkoutGeneration;
  setCheckoutStatus("Opening secure checkout...", true);
  renderCartView();
  try {
    await startCheckout(cart, productsById,generation);
  } catch (error) {
    if(generation !== checkoutGeneration)return;
    embeddedCheckout?.destroy();
    embeddedCheckout = null;
    cartState.embeddedCheckoutOpen = false;
    setCheckoutStatus(error instanceof Error ? error.message : "Checkout failed", false);
    renderCartView();
  } finally {
    if(generation === checkoutGeneration){cartState.checkoutLoading=false;renderCartView();}
  }
};

const CartMessage = (title: string, text: string) =>
  div.class`home-card home-card-muted`(
    h2(title),
    p(text)
  );

const StripeSandboxBadge = () =>
  expectedSandbox()
    ? div.class`stripe-sandbox-badge`("stripe sandbox")
    : null;

const CartTotals = () => {
  const order = () => orderMode ? existingOrder : null;
  const tax = () => order()?.checkoutTax;
  const currency = () => order()?.currency || "usd";
  const known = () => tax()?.status === "calculated" || tax()?.status === "recorded";
  const itemsAmount = () => {
    const {cart, productsById} = getCartViewItems();
    return tax()?.amountItems ?? cart.reduce((sum, item) => {
      const product = productsById.get(item.productId);
      if (!product) return sum;
      const variation = getVariationForCart(product, item.variationId || "");
      return sum + (variation?.unitAmount ?? product.unitAmount) * item.quantity;
    }, 0);
  };
  const percentage = (quote: CheckoutTaxBreakdown, effective = true) => {
    const pct = effectiveTaxPercent(quote.amountTotal, quote.amountTaxIncluded, quote.amountTaxAdded);
    return pct ? ` (${pct}${quote.exempt || !effective ? "" : " effective"})` : "";
  };
  return div.class`checkout-totals`(
    div(_=> {
      const quote = tax();
      const containsIncluded = (known() || quote?.status === "estimated") && quote && quote.amountTaxIncluded > 0;
      return containsIncluded
        ? `Subtotal before tax: ${formatPrice(quote.amountTotal - quote.amountTaxIncluded - quote.amountTaxAdded, currency())}`
        : quote?.status === "estimated" && !quote.fixedTotal && !quote.amountShipping
        ? `Subtotal before tax: ${formatPrice(itemsAmount(), currency())}`
        : `Items subtotal: ${formatPrice(itemsAmount(), currency())}`;
    }),
    _=> tax()?.amountShipping && !((known() || tax()?.status === "estimated") && tax()?.amountTaxIncluded)
      ? div(_=> `Shipping: ${formatPrice(tax()?.amountShipping, currency())}`) : null,
    _=> {
      const quote = tax();
      if (quote?.status === "estimated")
        return div(_=> quote.fixedTotal
          ? `Sales tax included${percentage(quote)}: ${formatPrice(quote.amountTaxIncluded, currency())}`
          : `Sales tax${percentage(quote, false)}: ${formatPrice(quote.amountTaxAdded, currency())}`);
      if (known() && quote?.amountTaxIncluded)
        return div(_=> `Sales tax included${!quote.amountTaxAdded ? percentage(quote) : ""}: ${formatPrice(quote.amountTaxIncluded, currency())}`);
      return null;
    },
    _=> tax()?.status !== "estimated" && (!known() || tax()?.amountTaxAdded || !tax()?.amountTaxIncluded)
      ? div(_=> {
        const quote = tax();
        if (known() && quote)
          return `Sales tax added${!quote.amountTaxIncluded ? percentage(quote) : ""}: ${formatPrice(quote.amountTaxAdded, currency())}${quote.exempt ? " (exempt)" : ""}`;
        if (!order() && cartState.organizationCheckout && cartState.verifiedOrganizationName)
          return "Sales tax: Approved exemption on file.";
        if (quote?.fixedTotal) return "Sales tax included if applicable.";
        if (order()?.paymentStatus === "paid") return "Sales tax breakdown unavailable.";
        return "Sales tax not yet included.";
      }) : null,
    strong(_=> {
      const final = known() || tax()?.fixedTotal || order()?.paymentStatus === "paid";
      const amountTotal = tax()?.amountTotal ?? order()?.amountTotal ?? itemsAmount();
      return `${final ? "Total" : tax()?.status === "estimated" ? "Estimated total" : "Before any added tax"}: ${formatPrice(amountTotal, currency())}`;
    }),
    _=> tax()?.status === "estimated" ? div("Final tax depends on the delivery address used at checkout.") : null,
  );
};

const CartLineRow = (item: CartItem, product: CartProductView) => {
  const variation = getVariationForCart(product, item.variationId);
  const title = checkoutItemTitle(product.title, item.badgeName, variation?.label);
  const unitAmount = variation?.unitAmount ?? product.unitAmount;
  const primaryImageUrl = getPrimaryImageUrl(product);
  const detailUrl = orderMode ? product.detailUrl || "" : productDetailLink(product);
  const image = primaryImageUrl
    ? img.class("home-cart-row-image").src(_=>primaryImageUrl).alt(_=>title).loading("lazy")
    : span.class`home-cart-row-image-fallback`("🛒");
  const detailLink = (className: string, content: any) => a.class(className)
    .href(_=>detailUrl).target`_blank`.rel`noopener noreferrer`
    .ariaLabel(_=>`View ${title} product details (opens in a new tab)`)(content);

  return div.class`home-cart-row`(
    div.class`home-cart-row-preview`(
      detailUrl ? detailLink("home-cart-product-image-link", image) : image
    ),
    div.class`home-cart-row-title`(
      detailUrl ? detailLink("home-cart-product-title-link", ()=>title) : ()=>title
    ),
    div.class`home-cart-field home-cart-row-unit`(
      span.class`home-cart-field-label`("Unit price"),
      span.class`home-cart-field-value`(
        product.complimentary
          ? (Number.isSafeInteger(product.catalogUnitAmount) && (product.catalogUnitAmount ?? 0) > 0
            ? span.class`home-cart-complimentary-price`(
              span.class`home-cart-regular-price`.ariaLabel(_=>`Regular unit price: ${formatPrice(product.catalogUnitAmount, product.currency)}`)(
                _=>formatPrice(product.catalogUnitAmount, product.currency)
              ),
              span("Complimentary")
            )
            : "Complimentary")
          : _=>formatPrice(unitAmount, product.currency)
      )
    ),
    div.class`home-cart-field home-cart-row-quantity`(
      span.class`home-cart-field-label`("Quantity"),
      orderMode ? span(_=>String(item.quantity)) : input
        .class`home-cart-qty-input`
        .type`number`
        .min`1`
        .max`99`
        .step`1`
        .value(_=> String(item.quantity))
        .ariaLabel`Quantity for ${title}`
        .onChange((event) => {
          updateCartItemQuantity(product.id, Number(event.target.value) || 1, item.variationId || "", item.badgeName || "");
        })()
    ),
    div.class`home-cart-field home-cart-row-subtotal`(
      span.class`home-cart-field-label`("Item total"),
      span.class`home-cart-field-value`(
        _=> formatPrice(unitAmount * item.quantity, product.currency)
      )
    ),
    orderMode ? null : button
      .type`button`
      .class`ghost-button delete-button`
      .onClick(() => {
        removeFromCart(product.id, item.variationId || "", item.badgeName || "");
      })(
      "🗑️ Remove"
    )
  );
};

const CartContent = () => {
  const shellItems = [
    StripeSandboxBadge(),
  ];

  if (cartState.loading) {
    return [
      ...shellItems,
      div.class`home-products-loading`(
        div.class`home-products-spinner`().attr("aria-hidden", "true"),
        p.class`home-products-loading-text`("Loading cart...")
      ),
    ];
  }

  const { cart, productsById } = getCartViewItems();
  if (!cart.length) {
    return [
      ...shellItems,
      CartMessage(orderMode?"Order checkout unavailable":"Your cart is empty", orderMode?(cartState.statusText||"Request a current order checkout link."):"Add products to start checkout."),
    ];
  }

  return [
    ...shellItems,
    section.class`home-card home-cart-panel`(
      h2(orderMode?"Order Items":"Cart Items"),
      orderMode? p(_=>`Order Id: ${existingOrder?.customerReference || orderId}`):null,
      div.class`home-cart-rows`(
        cart.map((item) => {
          const product = productsById.get(item.productId);
          return product ? CartLineRow(item, product) : null;
        })
      ),
      div.class`home-cart-footer`(
        CartTotals(),
        p.class`legal-notice`(
          "Checkout opens secure Stripe payment. Stripe processes payment details; 3D Local Print receives order and payment status information, not full card numbers."
        ),
        label.class`legal-checkbox-row`(
          input
            .type`checkbox`
            .checked(_=> cartState.termsAccepted)
            .onChange((event) => {
              cartState.termsAccepted = Boolean(event.target.checked);
              cartState.statusText="";
              renderCartView();
            })(),
          span(
            "I agree to the ",
            a.class`legal-inline-link`.href("./terms.html")("Terms of Service"),
            " and ",
            a.class`legal-inline-link`.href("./sales-policy.html")("Sales Policy"),
            "."
          )
        ),
        div.class`home-cart-actions`(
          orderMode ? null : button
            .type`button`
            .class`ghost-button`
            .onClick(() => {
              clearCart();
            })(
            "🗑️ Clear Cart"
          ),
          button
            .type`button`
            .class`add-button`
            .id`checkoutAction`
            .disabled(_=> Boolean(checkoutDisabledReason()))
            .onClick(handleCheckout)(
            _=> cartState.checkoutLoading
              ? "💳 Opening..."
              : cartState.embeddedCheckoutOpen
                ? "💳 Checkout opened below"
                : "💳 Checkout"
          )
        ),
        span.class`home-cart-note`.attr("role","status")(_=> cartState.statusText || checkoutDisabledReason()),
        _=> {
          return cartState.embeddedCheckoutOpen
          ? stripePayArea()
          : null
        },
        orderMode ? null : div.class`organization-checkout-box`(
          label.class`legal-checkbox-row`(
            input
              .type`checkbox`
              .checked(_=> cartState.organizationCheckout)
              .onChange((event) => {
                cartState.organizationCheckout = Boolean(event.target.checked);
                cartState.verifiedOrganizationName = "";
                cartState.statusText="";
                renderCartView();
              })(),
            span("Purchasing for an approved tax-exempt organization")
          ),
          _=> cartState.organizationCheckout
            ? div.class`organization-checkout-fields`(
                label(
                  span("Organization contact email"),
                  input
                    .type`email`
                    .value(_=> cartState.organizationEmail)
                    .onInput((event) => {
                      cartState.organizationEmail = event.target.value;
                      cartState.verifiedOrganizationName = "";
                      renderCartView();
                    })()
                ),
                label(
                  span("Exemption certificate number"),
                  input
                    .value(_=> cartState.exemptionCertificateNumber)
                    .onInput((event) => {
                      cartState.exemptionCertificateNumber = event.target.value;
                      cartState.verifiedOrganizationName = "";
                      renderCartView();
                    })()
                ),
                button
                  .type`button`
                  .class`ghost-button`
                  .disabled(_=> cartState.organizationVerifyLoading || !cartState.organizationEmail || !cartState.exemptionCertificateNumber)
                  .onClick(verifyOrganization)(
                    _=> cartState.organizationVerifyLoading ? "Verifying…" : "Verify organization"
                  ),
                _=> cartState.verifiedOrganizationName
                  ? strong.class`organization-verified`(_=> `✓ ${cartState.verifiedOrganizationName}`)
                  : a.class`legal-inline-link`.href("./organization-checkout.html")("Not approved yet? Request organizational checkout")
              )
            : null
        )
      )
    ),
  ];
};

export const CartApp = tag(() => subscribe(cartRender$, CartContent));

const loadCartView = async () => {
  if (!root) return;
  renderCartView();

  try {
    if(orderMode)await loadOrderCheckout();else cartState.products = await loadProducts();
  } catch (error) {
    console.error("Failed loading products for cart", error);
    cartState.products = [];
  } finally {
    cartState.loading = false;
    renderCartView();
  }
};

async function loadOrderCheckout(){
  if(!orderMode||cartState.checkoutLoading||cartState.embeddedCheckoutOpen)return;
  const generation=++previewGeneration;
  try{
    // Optional catalog metadata supplies destinations only and never delays the payable order preview.
    void loadProducts().catch(()=>[]).then(products=>{
      if(generation!==previewGeneration)return;
      cartState.products=products;
      if(!cartState.checkoutLoading&&!cartState.embeddedCheckoutOpen)renderCartView();
    });
    const response=await fetchApiWithFallback("/api/order-checkout","getOrderCheckout",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(buyerCredentials())});
    const payload=await response.json();if(generation!==previewGeneration)return;
    if(!response.ok||!payload.order)throw Error(payload.error||"Order checkout unavailable.");
    existingOrder=payload.order;orderId=payload.order.id;selectOrderKey();cartState.statusText="";
  }catch(error){if(generation!==previewGeneration)return;existingOrder=null;cartState.statusText=error instanceof Error?error.message:"Unable to load order.";}
  finally{if(generation===previewGeneration){cartState.loading=false;renderCartView();}}
}
window.addEventListener("focus",()=>{if(orderMode)void loadOrderCheckout();});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&orderMode)void loadOrderCheckout();});
window.addEventListener("pagehide",()=>{previewGeneration++;resetCheckout();renderCartView();});
window.addEventListener("cart:updated", ()=>{if(!orderMode){cartRequestKey=crypto.randomUUID();resetCheckout();renderCartView();}});
loadCartView();

const stripePayArea = tag(() => {
  return div.class`embedded-checkout-shell`(
    h2("Secure checkout"),
    p.class`home-cart-note`("Payment is securely processed by Stripe without leaving this website."),
    div
      .id`stripeEmbeddedCheckout`
      .class`embedded-checkout-container`
  )
})