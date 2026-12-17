import type Stripe from "stripe";
import { createHash } from "node:crypto";
import { hasValidCheckoutUnitAmount, isComplimentaryLine, fixedCheckoutLine } from "./fixedCheckout";
import { checkoutFingerprint, CheckoutStateError, assertOrderSession } from "./orderCheckoutService";
import { normalizeDeliveryAddress } from "./orderDelivery";

const conflict = (message: string): never => { throw new CheckoutStateError(409, message); };
type Line = {productId:string; title:string; currency:string; quantity:number; unitAmount:number; complimentary?:boolean};
export function inclusiveDeliveryInput(order: any, customer: any, customerId: string) {
  const email = String(order?.customerEmail || "").trim().toLowerCase();
  if (!email || String(customer?.email || "").trim().toLowerCase() !== email)
    conflict("Use the customer whose email matches the order.");
  let address;
  try { address = normalizeDeliveryAddress(customer?.deliveryAddress); }
  catch { conflict("Save a complete US delivery address on the matched customer first."); }
  if (!address) return conflict("Save a complete US delivery address on the matched customer first.");
  if (order.orderType !== "custom_order" || order.status !== "checkout_created" || order.paidAt || order.checkoutTransition
    || !["live","sandbox"].includes(order.stripeMode) || !order.checkoutSessionId || order.currency !== "usd"
    || (order.checkoutChannel && order.checkoutChannel !== "hosted") || order.taxExemptCustomer || order.organizationCheckoutRequestId)
    conflict("Only open, unpaid, standard USD hosted orders are eligible. Tax-exempt orders use their existing flow.");
  const lines = (Array.isArray(order.lineItems) ? order.lineItems : []) as Line[];
  const paid = lines.filter(x => !isComplimentaryLine(x));
  if (!paid.length || paid.some(fixedCheckoutLine) || lines.some(x => !hasValidCheckoutUnitAmount(x) ||
    !Number.isSafeInteger(x.quantity) || x.quantity < 1 || x.currency !== "usd"))
    conflict("Use this option only for standard custom products.");
  const itemsAmount = paid.reduce((sum,x) => sum+x.unitAmount*x.quantity,0);
  const shipping = order.amountShipping ?? 0;
  if (!Number.isSafeInteger(shipping) || shipping < 0 || !Number.isSafeInteger(itemsAmount+shipping)
    || itemsAmount+shipping !== order.amountTotal || itemsAmount !== order.amountSubtotal || Number(order.amountTax || 0)!==0)
    conflict("This order does not have a supported fixed total.");
  const binding = createHash("sha256").update(JSON.stringify([customerId,email,address,order.updatedAt,checkoutFingerprint(order),order.taxPricing??""])).digest("hex");
  return {address, paid, shipping, itemsAmount, amountTotal:order.amountTotal as number, binding};
}
export function validateInclusiveSource(orderId: string, order: any, session: Stripe.Checkout.Session) {
  assertOrderSession(orderId,order,session);
  if (session.status !== "open" || session.payment_status !== "unpaid" || session.currency !== "usd"
    || session.automatic_tax?.enabled !== true || (session.ui_mode && session.ui_mode !== "hosted")
    || (session.payment_intent && (typeof session.payment_intent === "string" || !["requires_payment_method","requires_confirmation"].includes(session.payment_intent.status))))
    conflict("The original checkout is no longer open and safely replaceable.");
  if (session.customer_details?.tax_exempt && session.customer_details.tax_exempt !== "none")
    conflict("Use the existing tax-exempt checkout process.");
}
type Input = ReturnType<typeof inclusiveDeliveryInput>;
export function inclusiveCalculationParams(input: Input, taxBehavior: "inclusive" | "exclusive" = "inclusive"): Stripe.Tax.CalculationCreateParams {
  return {
    currency:"usd", customer_details:{address:input.address,address_source:"shipping"},
    line_items:input.paid.map((x,i)=>({reference:`line_${i+1}`,amount:x.unitAmount*x.quantity,quantity:x.quantity,tax_behavior:taxBehavior})),
    ...(input.shipping ? {shipping_cost:{amount:input.shipping,tax_behavior:taxBehavior}} : {}),
  };
}
export function readInclusiveCalculation(input: Input, quote: Stripe.Tax.Calculation, taxBehavior: "inclusive" | "exclusive" = "inclusive") {
  if (taxBehavior === "exclusive") {
    const added = quote.tax_amount_exclusive;
    if (quote.currency !== "usd" || quote.tax_amount_inclusive !== 0 || !Number.isSafeInteger(added) ||
        added < 0 || !Number.isSafeInteger(quote.amount_total) || quote.amount_total !== input.amountTotal + added)
      conflict("Stripe did not confirm tax added to the agreed subtotal.");
    return {amountTotal:quote.amount_total,amountBeforeTax:input.amountTotal,amountTaxIncluded:0,amountTaxAdded:added,
      approval:createHash("sha256").update(JSON.stringify([input.binding,taxBehavior,added,quote.tax_breakdown])).digest("hex")};
  }
  const included = quote.tax_amount_inclusive;
  if (quote.currency !== "usd" || quote.amount_total !== input.amountTotal || quote.tax_amount_exclusive !== 0
    || !Number.isSafeInteger(included) || included < 0 || included > input.amountTotal)
    conflict("Stripe did not confirm an inclusive tax calculation for the unchanged total.");
  return {amountTotal:input.amountTotal,amountTaxIncluded:included,amountTaxAdded:0,amountBeforeTax:input.amountTotal-included,
    approval:createHash("sha256").update(JSON.stringify([input.binding,included,quote.tax_breakdown])).digest("hex")};
}
export function inclusiveCheckoutFields(input: Input, taxBehavior: "inclusive" | "exclusive" = "inclusive"): Partial<Stripe.Checkout.SessionCreateParams> {
  return {
    line_items:input.paid.map(x=>({quantity:x.quantity,price_data:{currency:"usd",unit_amount:x.unitAmount,
      tax_behavior:taxBehavior,product_data:{name:x.title,metadata:{productId:x.productId}}}})),
    ...(input.shipping ? {shipping_options:[{shipping_rate_data:{type:"fixed_amount",display_name:"Shipping",
      fixed_amount:{amount:input.shipping,currency:"usd"},tax_behavior:taxBehavior}}]} : {}),
    automatic_tax:{enabled:true}, billing_address_collection:"required", shipping_address_collection:{allowed_countries:["US"]},
    allow_promotion_codes:false,
  };
}
