import { fixedCheckoutLine, isComplimentaryLine, hasValidCheckoutUnitAmount } from "./fixedCheckout";
import { stripeCheckoutTaxBreakdown, type CheckoutTaxBreakdown } from "./orderTax";
import { createHash, timingSafeEqual } from "node:crypto";
export function ownsCheckout(order: any, orderId: string, sessionId: string) {
    if (!/^custom_[a-f0-9]{32}$/.test(orderId) || !/^cs_(live|test)_[A-Za-z0-9]{16,200}$/.test(sessionId) || order?.orderType !== "custom_order")
        return false;
    const digest = (x: string) => createHash("sha256").update(x).digest();
    return typeof order.checkoutSessionId === "string" && timingSafeEqual(digest(order.checkoutLinkSessionId || order.checkoutSessionId), digest(sessionId));
}
export function publicProductImage(product: any): string {
    // Unlisted products can still have public detail pages and catalog photos.
    if (!product || product.active === false)
        return "";
    const urls = [...(Array.isArray(product.images) ? product.images.map((x: any) => x?.imageUrl) : []), product.imageUrl];
    for (const raw of urls) {
        try {
            const url = new URL(String(raw || ""));
            if (url.protocol !== "https:" || url.username || url.password)
                continue;
            if (/(^|\/)order-images\//i.test(decodeURIComponent(url.pathname)))
                continue;
            return url.toString();
        }
        catch { }
    }
    return "";
}
export function publicOrderCheckout(orderId: string, order: any, session: any, products: Map<string, any>) {
    const lines = Array.isArray(order.lineItems) ? order.lineItems : [];
    const currency = String(order.currency || "");
    const shipping = Number(order.amountShipping || 0);
    const billable = lines.filter((x: any) => !isComplimentaryLine(x));
    if (!billable.length || !Number.isSafeInteger(shipping) || shipping < 0 || lines.some((x: any) => !Number.isSafeInteger(x.quantity) || x.quantity < 1 || !hasValidCheckoutUnitAmount(x) || (x.currency && x.currency !== currency)))
        throw Error("order_checkout_invalid");
    const subtotal = lines.reduce((sum: number, x: any) => sum + x.quantity * x.unitAmount, 0);
    const total = Number(order.amountTotal);
    const storedTax = Number(order.amountTax || 0);
    const fixedPaymentFlow = billable.every(fixedCheckoutLine);
    const fixedTotal = fixedPaymentFlow || order.taxPricing === "inclusive";
    const storedAddedTax = total - subtotal - shipping;
    if (!Number.isSafeInteger(subtotal + shipping) || !Number.isSafeInteger(total) || !Number.isSafeInteger(storedTax)
        || storedTax < 0 || storedAddedTax < 0 || storedAddedTax > storedTax || (fixedTotal && storedAddedTax !== 0))
        throw Error("order_checkout_invalid");
    const mode = order.stripeMode;
    if (!["live", "sandbox"].includes(mode) || session.id !== order.checkoutSessionId || session.livemode !== (mode === "live") || session.client_reference_id !== orderId || session.metadata?.orderId !== orderId)
        throw Error("order_checkout_mismatch");
    const storedStatus = String(order.status || "unknown");
    const intentStatus = typeof session.payment_intent === "object" ? session.payment_intent?.status : undefined;
    const paymentStatus = session.payment_status === "paid" || order.paidAt || storedStatus === "paid" || intentStatus === "succeeded" ? "paid"
        : session.status === "complete" || ["processing", "requires_capture"].includes(intentStatus) ? "processing"
        : session.status === "expired" ? "expired" : session.payment_status === "unpaid" ? "unpaid" : "unknown";
    const canPay = storedStatus === "checkout_created" && paymentStatus === "unpaid" && session.status === "open";
    const calculated = stripeCheckoutTaxBreakdown(session, subtotal, shipping, currency, fixedTotal);
    // Don't relax the agreed-price guard unless Stripe proves the entire
    // difference is tax. Fixed-price checkout still requires the exact total.
    if (canPay && (session.currency !== currency || (session.amount_total !== total
        && (fixedTotal || !calculated || calculated.amountTotal < total))))
        throw Error("order_checkout_mismatch");
    const useQuote = Boolean(calculated && (canPay || paymentStatus === "processing"
        || (paymentStatus === "paid" && (calculated.amountTotal === total
            || (storedStatus === "checkout_created" && !order.paidAt && session.payment_status === "paid")))));
    const recorded = paymentStatus === "paid" && storedTax > 0;
    // Only a server-verified, product/destination-specific preview can add this line.
    // Never use a display estimate to change payable amounts or validate Stripe.
    const savedEstimate = order.checkoutTaxEstimate;
    const canShowEstimate = order.taxPricing === "inclusive" && canPay && !order.checkoutTransition
        && Number.isSafeInteger(savedEstimate) && savedEstimate >= 0 && savedEstimate < total
        && session.automatic_tax?.status === "requires_location_inputs";
    const estimateAge = Date.now() - Date.parse(String(order.checkoutTaxEstimateAt || ""));
    const estimatedAdded = order.taxPricing === "exclusive" && canPay && !order.checkoutTransition &&
        Number.isSafeInteger(savedEstimate) && savedEstimate >= 0 && Number.isSafeInteger(total + savedEstimate) &&
        estimateAge >= 0 && estimateAge < 24 * 60 * 60 * 1000 &&
        session.automatic_tax?.status === "requires_location_inputs";
    const checkoutTax: CheckoutTaxBreakdown = useQuote && calculated ? calculated : {
        status: recorded ? "recorded" : (canShowEstimate || estimatedAdded) ? "estimated" : session.automatic_tax?.status === "failed" || paymentStatus === "paid" ? "unavailable" : "pending",
        amountItems: subtotal, amountShipping: shipping, amountTotal: estimatedAdded ? total + savedEstimate : total,
        amountTaxAdded: recorded ? storedAddedTax : estimatedAdded ? savedEstimate : 0, amountTaxIncluded: recorded ? storedTax - storedAddedTax : canShowEstimate ? savedEstimate : 0,
        fixedTotal, exempt: false,
    };
    const canContinueHosted = canPay && !order.checkoutTransition && (session.ui_mode == null || session.ui_mode === "hosted")
        && (session.payment_intent == null || ["requires_payment_method", "requires_confirmation"].includes(intentStatus));
    let checkoutUrl = "";
    if (canContinueHosted) {
        const url = new URL(String(session.url || ""));
        if (url.origin !== "https://checkout.stripe.com" || url.username || url.password)
            throw Error("order_checkout_mismatch");
        checkoutUrl = url.toString();
    }
    // Non-fixed items keep their existing Stripe-hosted tax/pricing policy. Only
    // fixed orders may migrate to the embedded, tax-inclusive session.
    const canStartCheckout = fixedPaymentFlow
        ? storedStatus === "checkout_created" && !order.checkoutTransition && ["unpaid", "expired"].includes(paymentStatus)
        : Boolean(checkoutUrl);
    return { id: orderId, customerReference: String(order.customerReference || ""), status: storedStatus, paymentStatus, canPay, canStartCheckout, checkoutUrl, stripeMode: mode, livemode: mode === "live", currency, amountSubtotal: subtotal, amountShipping: shipping, amountTax: storedTax, amountTotal: total, checkoutTax,
        lineItems: lines.map((x: any) => ({ productId: String(x.productId || ""), variationId: String(x.variationId || ""), title: String(x.title || ""), badgeName: String(x.badgeName || ""), quantity: x.quantity, unitAmount: x.unitAmount, ...(isComplimentaryLine(x) ? {
            complimentary: true,
            ...(Number.isSafeInteger(x.catalogUnitAmount) && x.catalogUnitAmount > 0
                ? {catalogUnitAmount: x.catalogUnitAmount} : {}),
        } : {}), currency, imageUrl: publicProductImage(products.get(x.productId)) })) };
}
