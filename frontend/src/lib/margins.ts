// Pricing by margin only: selling price = supplier price + margin. Mirrors the roles, the limits and the sum in server/src/margins.js; change both together.
export type Margin = { kind: "pct" | "fixed"; value: number };
export const MARGIN_ROLES = [
  { id: "user", name: "User", money: "$" },
  { id: "reseller", name: "Reseller", money: "$" },
  { id: "pro", name: "Pro Reseller", money: "$" },
  { id: "bot", name: "Bot user price", money: "₹" },
  { id: "bot_reseller", name: "Bot reseller price", money: "₹" },
] as const;
export type MarginRole = (typeof MARGIN_ROLES)[number]["id"];
export type Margins = Partial<Record<MarginRole, Margin>>;
export type Prices = Record<MarginRole, number | null>;
/** One box while it is being filled in. "inr" is a shop margin typed in rupees; it exists only here and is saved as a fixed amount in dollars. */
export type MarginBox = { kind: Margin["kind"] | "inr"; value: string };
export type MarginDraft = Record<MarginRole, MarginBox>;

/** Cost + margin in the smallest unit (cents or paise), rounded up and never below cost. */
export function withMargin(cost: number, m: Margin): number {
  const price = m.kind === "pct" ? Math.ceil(cost * (1 + m.value / 100) - 1e-6) : cost + Math.round(m.value * 100);
  return Math.max(cost, price);
}
/** What one role pays for a plan, in its own money: cents for the shop, paise for a bot. Null when nothing prices it. */
export function rolePrice(costCents: number, role: MarginRole, m: Margin | null | undefined, inrPerUsd: number): number | null {
  if (!m) return null;
  const cost = role.startsWith("bot") ? Math.round(costCents * inrPerUsd) : costCents;
  return cost > 0 ? withMargin(cost, m) : null;
}
export const roleMoney = (role: MarginRole, amount: number | null) => (amount === null ? "—" : `${role.startsWith("bot") ? "₹" : "$"}${(amount / 100).toFixed(2)}`);
/** Cents as rupees at the shop's own rate, only to show beside the dollars. Empty when there is no rate or no amount. */
export const inrText = (cents: number | null, inrPerUsd: number) => (cents === null || !(inrPerUsd > 0) ? "" : `₹${((cents * inrPerUsd) / 100).toFixed(2)}`);
/** A margin in words. With a rate, a shop's dollar amount also says what it is in rupees. */
export function marginText(role: MarginRole, m: Margin, inrPerUsd = 0): string {
  if (m.kind === "pct") return `${m.value}%`;
  if (role.startsWith("bot")) return `+₹${m.value}`;
  return `+$${m.value}${inrPerUsd > 0 ? ` (${inrText(m.value * 100, inrPerUsd)})` : ""}`;
}

/** The boxes for a set of margins. A role without its own margin starts empty: an empty box means "use the margin above". */
export function marginDraft(margins: Margins | null | undefined, fallback?: Margins | null): MarginDraft {
  const box = (role: MarginRole) => { const m = margins?.[role]; return { kind: m?.kind ?? fallback?.[role]?.kind ?? ("pct" as const), value: m ? String(m.value) : "" }; };
  return { user: box("user"), reseller: box("reseller"), pro: box("pro"), bot: box("bot"), bot_reseller: box("bot_reseller") };
}
/** One box as a margin: null when it is empty, "bad" when it is not a number from 0 (to 1000 for a percentage).
 *  Rupees become dollars at the shop's rate, rounded up to a whole cent so the margin is never less than what was typed. */
export function readMargin(box: MarginBox, inrPerUsd = 0): Margin | null | "bad" {
  const text = box.value.trim();
  if (!text) return null;
  const typed = Number(text), rupees = box.kind === "inr";
  if (rupees && !(inrPerUsd > 0)) return "bad";
  const value = rupees ? Math.max(0, Math.ceil((typed / inrPerUsd) * 100 - 1e-6) / 100) : typed;
  return Number.isFinite(value) && typed >= 0 && value <= (box.kind === "pct" ? 1000 : 1000000) ? { kind: box.kind === "pct" ? "pct" : "fixed", value } : "bad";
}
/** The other way round: the margin box that makes a typed selling price, as a fixed amount (price - cost). The price is in the
 *  row's own money: dollars for a shop role (rupees while its box is in rupees), rupees for a bot. An emptied price empties the
 *  margin. A price below cost gives a negative margin, which readMargin refuses: nothing sells below cost. */
export function marginForPrice(priceText: string, costCents: number, role: MarginRole, kind: MarginBox["kind"], inrPerUsd: number): MarginBox {
  const bot = role.startsWith("bot"), rupees = !bot && kind === "inr";
  const next = bot || !rupees ? ("fixed" as const) : ("inr" as const);
  const text = priceText.trim();
  if (!text) return { kind: next, value: "" };
  const cost = bot ? Math.round(costCents * inrPerUsd) / 100 : rupees ? (costCents * inrPerUsd) / 100 : costCents / 100;
  const typed = Number(text);
  return { kind: next, value: Number.isFinite(typed) ? String(Number((typed - cost).toFixed(2))) : text };
}
/** A role's price (cents or paise) as the number shown in its selling price box. */
export const priceBoxText = (price: number, role: MarginRole, kind: MarginBox["kind"], inrPerUsd: number) =>
  (!role.startsWith("bot") && kind === "inr" ? (price * inrPerUsd) / 100 : price / 100).toFixed(2);
/** All boxes read together, or the message to show. `required` roles may not be left empty. */
export function readMargins(draft: MarginDraft, required: readonly MarginRole[] = [], inrPerUsd = 0): { ok: true; margins: Margins } | { ok: false; error: string } {
  const margins: Margins = {};
  for (const role of MARGIN_ROLES) {
    const m = readMargin(draft[role.id], inrPerUsd);
    if (m === "bad") return { ok: false, error: `${role.name}: enter 0 or more${draft[role.id].kind === "pct" ? ", at most 1000%" : ""}. A margin cannot be negative.` };
    if (m) margins[role.id] = m;
    else if (required.includes(role.id)) return { ok: false, error: `Enter the ${role.name} margin` };
  }
  return { ok: true, margins };
}

export type PricingInfo = {
  default: Margins | null; suggested: Margin | null; inrPerUsd: number; plans: number; products: number; productMargins: number; planMargins: number; awaiting: number;
  autoLoad: { on: boolean; lastRun: string | null; note: string };
};
export type PricedPlan = { id: string; label: string; cost_cents: number; margins: Margins | null; prices: Prices };
export type PricedProduct = { id: string; name: string; source: string; active: boolean; disabled: boolean; awaiting_margin: boolean; margins: Margins | null; plans: PricedPlan[] };
export type MarginChange = { plans: number; changed: number; up: number; down: number; opened?: number; dry: boolean };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** What saving will do, in one sentence. */
export function changeText(c: MarginChange): string {
  const parts = [c.changed ? `${count(c.changed, "plan")} will get a new price (${c.up} up, ${c.down} down).` : "No price changes."];
  if (c.opened) parts.push(`${count(c.opened, "loaded product")} will go on sale.`);
  return parts.join(" ");
}
