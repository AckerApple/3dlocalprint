export type DeliveryAddress = {
  line1: string; line2: string; city: string; state: string; postal_code: string; country: "US";
};
const states = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
export const deliveryAddressFields = [
  ["line1", "Street address", "address-line1"], ["line2", "Unit or suite (optional)", "address-line2"],
  ["city", "City", "address-level2"], ["state", "State (2 letters)", "address-level1"],
  ["postal_code", "ZIP code", "postal-code"],
] as const;

export function normalizeDeliveryAddress(input: unknown): DeliveryAddress | null {
  if (input == null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw Error("Invalid delivery address.");
  const raw = input as Record<string, unknown>;
  if (raw.country && raw.country !== "US") throw Error("Only US delivery addresses are supported.");
  const address = {} as DeliveryAddress;
  address.country = "US";
  for (const [key] of deliveryAddressFields) {
    const value = raw[key] ?? "";
    if (typeof value !== "string" || value.length > 160 || /[\r\n\u0000-\u001f]/.test(value)) throw Error("Invalid delivery address.");
    address[key] = value.trim();
  }
  if (deliveryAddressFields.every(([key]) => !address[key])) return null;
  address.state = address.state.toUpperCase();
  if (!address.line1 || !address.city || !states.has(address.state) || !/^\d{5}(-\d{4})?$/.test(address.postal_code))
    throw Error("Enter a complete US delivery address: street, city, two-letter state and ZIP.");
  return address;
}
export function safeDeliveryAddress(input: unknown) {
  try { return normalizeDeliveryAddress(input); } catch { return null; }
}
