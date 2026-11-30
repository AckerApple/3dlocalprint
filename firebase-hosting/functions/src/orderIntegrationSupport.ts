import {createHash, randomBytes, timingSafeEqual} from "node:crypto";
export const INTEGRATION_SCOPES = ["catalog:read", "orders:create", "orders:read-own", "orders:edit"] as const;
export type IntegrationScope = typeof INTEGRATION_SCOPES[number];
export type IntegrationGrant = {
  ownerEmail: string; label: string; tokenHash: string; scopes: IntegrationScope[];
  expiresAt: string; createdAt: string; revokedAt: string;
  productScope?: "selected" | "all_active";
  allowedProductIds: string[]; allowedModes: ("sandbox" | "live")[];
  currency: "usd"; maxOrderAmount: number; maxTotalAmount: number; maxOrders: number;
  quantityScope?: "request_limit"; maxQuantity?: number;
  orderCount: number; reservedAmount: number;
  editOrderId?: string; editOrderVersion?: string;
};
export class IntegrationError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
const fail = (status: number, code: string): never => {throw new IntegrationError(status,code);};
const integer = (x: unknown, min: number, max: number) => typeof x === "number" && Number.isSafeInteger(x) && x >= min && x <= max;
export const validEditOrderId = (id: unknown): id is string =>
  typeof id === "string" && /^custom_[a-f0-9]{32}$/.test(id);
const hash = (x: string) => createHash("sha256").update(x).digest("hex");
// Missing scope means the historical selected-products policy, never all products.
function validProductScope(grant: any): boolean {
  if (!Array.isArray(grant?.allowedProductIds)) return false;
  if (grant.productScope === "all_active") return grant.allowedProductIds.length === 0;
  return (grant.productScope === undefined || grant.productScope === "selected")
    && grant.allowedProductIds.length > 0 && grant.allowedProductIds.length <= 20
    && grant.allowedProductIds.every((id: unknown) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(id));
}
export function integrationAllowsProduct(grant: Pick<IntegrationGrant, "productScope" | "allowedProductIds">, productId: string): boolean {
  return validProductScope(grant) && (grant.productScope === "all_active" || grant.allowedProductIds.includes(productId));
}
function validQuantityScope(grant: any): boolean {
  return grant?.quantityScope === "request_limit" ? grant.maxQuantity === undefined
    : grant?.quantityScope === undefined && integer(grant?.maxQuantity,1,100);
}
export function parseIntegrationToken(header: string): {id: string; tokenHash: string} {
  const match = /^Bearer (3dlp_([a-f0-9]{32})_[A-Za-z0-9_-]{43})$/.exec(header);
  if (!match) return fail(401,"integration_token_invalid");
  return {id:match[2],tokenHash:hash(match[1])};
}
export function verifyIntegrationGrant(raw: any, presentedHash: string, scope: IntegrationScope, now = Date.now()): asserts raw is IntegrationGrant {
  if (!raw || !/^[a-f0-9]{64}$/.test(raw.tokenHash || "") || !/^[a-f0-9]{64}$/.test(presentedHash)
    || !timingSafeEqual(Buffer.from(raw.tokenHash,"hex"),Buffer.from(presentedHash,"hex"))
    || raw.revokedAt || !Number.isFinite(Date.parse(raw.expiresAt)) || Date.parse(raw.expiresAt) <= now) return fail(401,"integration_token_invalid");
  if (scope === "orders:edit" && (!validEditOrderId(raw.editOrderId)
    || !/^[a-f0-9]{64}$/.test(raw.editOrderVersion || "") || raw.maxOrders !== 1
    || raw.maxTotalAmount !== raw.maxOrderAmount || !integer(raw.maxOrderAmount,1,1000000)
    || !Array.isArray(raw.allowedModes) || raw.allowedModes.length !== 1 || !["live","sandbox"].includes(raw.allowedModes[0])
    || raw.currency !== "usd" || !integer(raw.orderCount,0,1)
    || !integer(raw.reservedAmount,0,raw.maxTotalAmount)
    || !Array.isArray(raw.scopes) || raw.scopes.some((x: unknown)=>x !== "orders:edit" && x !== "catalog:read"))) return fail(403,"integration_edit_policy_invalid");
  if (!validQuantityScope(raw)) return fail(403,"integration_quantity_scope_invalid");
  if (!validProductScope(raw)) return fail(403,"integration_product_scope_invalid");
  if (!Array.isArray(raw.scopes) || !raw.scopes.includes(scope)) return fail(403,"integration_scope_denied");
}
export function buildIntegrationGrant(body: any, ownerEmail: string, id: string, now = Date.now()): {token: string; grant: IntegrationGrant} {
  const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : [];
  const products = Array.isArray(body.allowedProductIds) ? [...new Set(body.allowedProductIds)] : [];
  const modes = Array.isArray(body.allowedModes) ? [...new Set(body.allowedModes)] : [];
  if (!scopes.length || !scopes.every(x=>INTEGRATION_SCOPES.includes(x as IntegrationScope))
    || !Array.isArray(body.allowedProductIds) || !validProductScope({productScope:body.productScope,allowedProductIds:products})
    || !modes.length || !modes.every(x=>x === "live" || x === "sandbox")
    || !integer(body.expiresInMinutes,5,43200) || !integer(body.maxOrderAmount,1,1000000)
    || !integer(body.maxTotalAmount,body.maxOrderAmount,1000000) || !integer(body.maxOrders,1,1000)
    || !validQuantityScope(body) || body.currency !== "usd"
    || typeof body.label !== "string" || !body.label.trim() || body.label.length > 80) return fail(400,"integration_policy_invalid");
  const edit = scopes.includes("orders:edit");
  if (edit ? !validEditOrderId(body.editOrderId) || scopes.some(x=>x !== "orders:edit" && x !== "catalog:read")
      || modes.length !== 1 || body.maxOrders !== 1 || body.maxTotalAmount !== body.maxOrderAmount
      : body.editOrderId !== undefined) return fail(400,"integration_edit_policy_invalid");
  const token = `3dlp_${id}_${randomBytes(32).toString("base64url")}`;
  return {token,grant:{ownerEmail,label:body.label.trim(),tokenHash:hash(token),scopes:scopes as IntegrationScope[],
    productScope:body.productScope || "selected", allowedProductIds:products as string[],allowedModes:modes as ("sandbox"|"live")[],currency:"usd",
    maxOrderAmount:body.maxOrderAmount,maxTotalAmount:body.maxTotalAmount,maxOrders:body.maxOrders,...(body.quantityScope === "request_limit" ? {quantityScope:"request_limit" as const} : {maxQuantity:body.maxQuantity}),
    ...(edit ? {editOrderId:body.editOrderId} : {}), expiresAt:new Date(now+body.expiresInMinutes*60000).toISOString(),createdAt:new Date(now).toISOString(),revokedAt:"",orderCount:0,reservedAmount:0}};
}
export function assertIntegrationOrder(grant: IntegrationGrant, body: any, lines: {productId:string;quantity:number;unitAmount:number;currency:string}[], shipping: number, mode: string) {
  const allowedKeys = ["customerName","customerEmail","cartItems","amountShipping","stripeMode","expectedAmountTotal"];
  if (!body || Object.keys(body).some(x=>!allowedKeys.includes(x)) || !["live","sandbox"].includes(body.stripeMode)
    || !Array.isArray(body.cartItems) || !body.cartItems.length || body.cartItems.length > 100
    || body.cartItems.some((x:any)=>!x || Object.keys(x).some(k=>!["productId","variationId","badgeName","quantity"].includes(k)) || !integer(x.quantity,1,100))
    || (body.amountShipping !== undefined && !integer(body.amountShipping,0,1000000))) return fail(400,"integration_order_invalid");
  const total = lines.reduce((sum,x)=>sum+x.unitAmount*x.quantity,0)+shipping;
  if (body.expectedAmountTotal !== undefined && (!integer(body.expectedAmountTotal,1,1000000) || body.expectedAmountTotal !== total)) return fail(409,"integration_quote_changed");
  if (!grant.allowedModes.includes(mode as "live"|"sandbox") || lines.some(x=>!integrationAllowsProduct(grant,x.productId) || x.currency!==grant.currency)
    || !validQuantityScope(grant) || lines.reduce((sum,x)=>sum+x.quantity,0)>(grant.quantityScope === "request_limit" ? 10000 : grant.maxQuantity!) || total>grant.maxOrderAmount) return fail(403,"integration_limit_denied");
}
export function reserveIntegrationOrder(grant: IntegrationGrant, amount: number) {
  if (!integer(grant.orderCount,0,1000) || !integer(grant.reservedAmount,0,1000000)
    || grant.orderCount >= grant.maxOrders || grant.reservedAmount + amount > grant.maxTotalAmount) return fail(403,"integration_budget_exhausted");
  return {orderCount:grant.orderCount+1,reservedAmount:grant.reservedAmount+amount};
}
export function integrationSummary(id:string, grant:IntegrationGrant) {
  const {tokenHash, editOrderVersion, ...metadata}=grant;
  return {id,...metadata};
}
