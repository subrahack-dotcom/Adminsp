// Load pop-up (Admin → Sources): which of a supplier's prices becomes which selling price.
// The server keeps the same targets in server/src/source-prices.js (TARGETS); change both together.
export const TARGETS = [
  { id: "user", name: "User Price", none: "My margin" },
  { id: "reseller", name: "Reseller Price", none: "My margin" },
  { id: "pro", name: "Pro Reseller Price", none: "My margin" },
  { id: "bot", name: "Bot Default User Price", none: "Not set (bot owner's cost)" },
  { id: "bot_reseller", name: "Bot Default Reseller Price", none: "Not set" },
] as const;
export type TargetId = (typeof TARGETS)[number]["id"];
export type PriceField = { id: string; unit: "usd" | "inr" | "credit" };
export type PricePick = Partial<Record<TargetId, string>>;
/** One plan of a supplier product with every price the supplier sent for it, in each price's own unit. */
export type PlanPrices = { label: string; values: Record<string, number> };

const NAMES: Record<string, string> = {
  price_usd: "Price (USD)", price: "Price (INR)", default_user_price: "Default user price", default_reseller_price: "Default reseller price",
  price_pro_credit: "Pro price (credits)", price_pro_inr: "Pro price (INR)", price_reseller: "Reseller price", price_user: "User price",
};
/** A supplier price's name for the admin; an unknown one shows its own name. */
export const fieldName = (field: PriceField) => NAMES[field.id] ?? field.id.replaceAll("_", " ");
/** A supplier price in its own unit: $2.00, ₹180 or 2 credits. */
export function priceText(field: PriceField, value: number): string {
  if (field.unit === "usd") return `$${value.toFixed(2)}`;
  const neat = String(Number(value.toFixed(2)));
  return field.unit === "inr" ? `₹${neat}` : `${neat} credit${value === 1 ? "" : "s"}`;
}
/** Only the choices that name a role and a price this supplier really sends. */
export function cleanPick(pick: unknown, fields: PriceField[]): PricePick {
  const out: PricePick = {};
  if (!pick || typeof pick !== "object") return out;
  const given = pick as Record<string, unknown>;
  for (const target of TARGETS) {
    const value = given[target.id];
    if (typeof value === "string" && fields.some((f) => f.id === value)) out[target.id] = value;
  }
  return out;
}
/** The choice with one role changed; an empty field goes back to "no price chosen". */
export function withPick(pick: PricePick, target: TargetId, field: string): PricePick {
  const next: PricePick = { ...pick };
  if (field) next[target] = field; else delete next[target];
  return next;
}
export const samePick = (a: PricePick, b: PricePick) => TARGETS.every((t) => (a[t.id] ?? "") === (b[t.id] ?? ""));
/** What a Load sends: the ticked products, plus the price choice only when the admin changed it (the server then prices the whole supplier again with it). */
export function loadBody(names: string[], pick: PricePick, saved: PricePick): { names: string[]; pick?: PricePick } {
  return samePick(pick, saved) ? { names } : { names, pick };
}
