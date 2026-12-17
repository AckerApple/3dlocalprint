export const FIXED_TEST_PRODUCT_ID = "checkout-test-1usd";
export const FIXED_TEST_PRODUCT_SLUG = "checkout-test-1usd";
// This flag is written only by the admin custom-order resolver. Zero by itself
// is never accepted as a valid seller-agreed checkout price.
export function isComplimentaryLine(line: any): boolean {
  return line?.complimentary === true && line.unitAmount === 0;
}
export function hasValidCheckoutUnitAmount(line: any): boolean {
  return Number.isSafeInteger(line?.unitAmount)
    && (line.complimentary === true ? isComplimentaryLine(line) : line.unitAmount > 0);
}
export function fixedCheckoutLine(line: any): boolean {
  return Boolean(line.badgeName) || (line.productId === FIXED_TEST_PRODUCT_ID && line.unitAmount === 100 && line.currency === "usd");
}
