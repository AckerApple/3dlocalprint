// Pure presentation helper shared with the receipt. Never changes financial data.
export function taxPresentation(order: { taxBehavior?: string; amountSubtotal?: number; amountTax?: number; amountShipping?: number; amountTotal?: number }) {
  const subtotal = Number(order.amountSubtotal) || 0, tax = Number(order.amountTax) || 0;
  const shipping = Number(order.amountShipping) || 0, total = Number(order.amountTotal) || 0;
  const inclusive = order.taxBehavior === "inclusive";
  const reconciled = inclusive ? subtotal + shipping === total : subtotal + tax + shipping === total;
  return {
    subtotalLabel: inclusive ? "Subtotal (tax included)" : reconciled ? "Subtotal" : "Subtotal (recorded)",
    taxLabel: inclusive ? "Tax included" : reconciled ? "Tax" : "Tax (recorded; treatment unavailable)",
    note: reconciled ? "" : "The recorded breakdown does not reconcile; the order total is authoritative.",
  };
}
export function stripeTaxBehavior(lines: any[]): "inclusive" | "exclusive" | "unknown" {
  const behaviors = lines.map(line => typeof line.price === "object" ? line.price?.tax_behavior : "unknown");
  return behaviors.length && behaviors.every(value => value === "inclusive") ? "inclusive"
    : behaviors.length && behaviors.every(value => value === "exclusive") ? "exclusive" : "unknown";
}

export type CheckoutTaxBreakdown = {
  status: "calculated" | "recorded" | "estimated" | "pending" | "unavailable";
  amountItems: number;
  amountShipping: number;
  amountTotal: number;
  amountTaxAdded: number;
  amountTaxIncluded: number;
  fixedTotal: boolean;
  exempt: boolean;
};

// Display-only estimate for a fully taxable Broward handoff. Never use
// this to set a checkout charge, infer a destination, or override Stripe.
export function browardInclusiveEstimate(total: number, localSaleDate: string) {
  if (!Number.isSafeInteger(total) || total < 0 || total > 100_000_000) throw new Error("Invalid gross amount.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localSaleDate) || localSaleDate < "2026-12-01") throw new Error("Rate date not supported.");
  // Florida DOR TIP 26A01-14, effective 2027-01-01.
  const rateBasisPoints = localSaleDate >= "2027-01-01" ? 725 : 700;
  const amountTaxIncluded = Math.round(total * rateBasisPoints / (10_000 + rateBasisPoints));
  return {rateBasisPoints, amountTaxIncluded, amountBeforeTax:total - amountTaxIncluded, amountTotal:total};
}

export function effectiveTaxPercent(gross: number, included: number, added: number): string {
  const taxableBase = gross - included - added;
  const totalTax = included + added;
  return taxableBase > 0 && totalTax > 0 ? (100 * totalTax / taxableBase).toFixed(2) + "%" : "";
}

const cents = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Reconcile a quote from this Checkout Session, never an estimated rate or a
 * client-supplied tax. Keep the seller's agreed merchandise/shipping intact.
 */
export function stripeCheckoutTaxBreakdown(session: any, amountItems: number, amountShipping: number,
  currency: string, fixedTotal: boolean): CheckoutTaxBreakdown | null {
  const details = session.total_details;
  const amountTotal = session.amount_total;
  const amountSubtotal = session.amount_subtotal;
  const amountTax = details?.amount_tax;
  if (session.automatic_tax?.enabled !== true || session.automatic_tax.status !== "complete"
    || session.currency !== currency || !cents(amountItems) || !cents(amountShipping)
    || !cents(amountTotal) || !cents(amountSubtotal) || !cents(amountTax)
    || details.amount_discount !== 0 || details.amount_shipping !== amountShipping) return null;
  const amountTaxAdded = amountTotal - amountItems - amountShipping;
  if (!cents(amountTaxAdded) || amountTaxAdded > amountTax || (fixedTotal && amountTaxAdded !== 0)) return null;
  const amountTaxIncluded = amountTax - amountTaxAdded;
  if (amountSubtotal !== amountItems && amountSubtotal !== amountItems - amountTaxIncluded) return null;
  return {status:"calculated", amountItems, amountShipping, amountTotal, amountTaxAdded, amountTaxIncluded,
    fixedTotal, exempt: amountTax === 0 && session.customer_details?.tax_exempt === "exempt"};
}
