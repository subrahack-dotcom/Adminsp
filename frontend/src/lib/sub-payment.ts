// Owner's sub-seller money rules (2026-12-17). The server decides (server/src/sub-funds.js); this mirrors it so the
// website never offers what the server refuses. Change both together.
export type SubGateway = "panelpay" | "famgateway";

/** A seller's sub-sellers pay through PanelPay; FamGateway replaces it when the admin switches it on for that seller. */
export const subGateway = (seller: { gateway?: string }): SubGateway => (seller.gateway === "famgateway" ? "famgateway" : "panelpay");
export const SUB_GATEWAY_NAME: Record<SubGateway, string> = { panelpay: "PanelPay", famgateway: "FamGateway" };

/** The most a seller may take back, in cents: everything above the sub-seller's first balance. */
export const takeBackLimit = (balanceCents: string | number, lockedCents: string | number | null | undefined) =>
  Math.max(0, (Number(balanceCents) || 0) - (Number(lockedCents) || 0));

export const MAX_SUB_RATE = 100000;
/** Why a typed "rupees for $1" cannot be saved, or null when it can. Empty is allowed and means "not set". */
export function rateProblem(text: string): string | null {
  const value = text.trim();
  if (value === "") return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(value) || !(Number(value) > 0)) return "Enter the rupees for $1 as a number, like 90";
  if (Number(value) > MAX_SUB_RATE) return `That rate is too big (most ${MAX_SUB_RATE})`;
  return null;
}
/**
 * Rupees charged for $1. Owner's rule (2026-12-18): the admin's own rate, unless the admin gave this seller the
 * own-rate access and the seller typed a valid rate. 0 = no rate anywhere.
 */
export function rateInUse(ownAllowed: boolean, ownRate: string, adminRate: number): number {
  const typed = ownRate.trim();
  return ownAllowed && typed !== "" && !rateProblem(typed) ? Number(typed) : adminRate > 0 ? adminRate : 0;
}
/**
 * Owner's rule (2026-12-18): a sub-seller's Add Funds is exactly the shop's own. Paying $1 always costs 100 rupees,
 * and `rate` (rupees that buy $1 of balance) decides what it adds: at 25, pay $1 and get $4. Returns cents.
 */
export const SUB_PAY_INR_PER_USD = 100;
export const subCreditCents = (payDollars: number, rate: number) => (rate > 0 ? Math.round((payDollars * 100 * SUB_PAY_INR_PER_USD) / rate) : 0);
