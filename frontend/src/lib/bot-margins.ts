// A bot's prices by margin: on each plan the bot owner sets a User margin and a Reseller margin in rupees and the selling price is
// their cost + that margin. Mirrors `marginPrice` and the limits in server/src/bot/plan-margins.js; change both together.
// The owner may type the selling price instead: the margin box then becomes price - cost (`boxForTypedPrice`), and only the margin is saved.
// The owner's own uploaded products have no cost, so they keep a plain typed price ("price").
import { readMargin, withMargin, type Margin } from "./margins";

export type PlanBox = { kind: "fixed" | "price"; value: string };
const text = (n: number) => String(+n.toFixed(4));
/**
 * The margin box of a plan, always in rupees: today's margin, which is what the real selling price is above the cost now.
 * A bot's price never falls when the cost falls (`heldPrice` in server/src/bot/plan-margins.js), so after a cost drop this is more
 * than the saved margin; sent back unchanged, the server keeps the saved one (`ownerSave`). Without a price yet: the saved +₹ margin, else empty.
 */
export function marginBox(m: Margin | null | undefined, priceRupees: number, costRupees: number): PlanBox {
  if (priceRupees > 0) return { kind: "fixed", value: text(Math.max(0, priceRupees - costRupees)) };
  return { kind: "fixed", value: m?.kind === "fixed" ? text(m.value) : "" };
}
/** The box for a plain price in rupees; empty for 0. */
export const priceBox = (rupees: number | null | undefined): PlanBox => ({ kind: "price", value: rupees ? text(rupees) : "" });
/** A margin box as a margin in rupees: null when empty (not on sale / no reseller price), "bad" when it is not a number from 0. */
export function readBox(box: PlanBox): Margin | null | "bad" {
  if (box.kind === "price") return "bad";
  const m = readMargin({ kind: "fixed", value: box.value });
  return m !== "bad" && m && m.value > 9999999 ? "bad" : m;
}
/** What a customer pays in rupees for a cost (rupees) and a typed margin box; null while the box is empty or wrong. */
export function planPrice(costRupees: number, box: PlanBox): number | null {
  const m = readBox(box), cost = Math.round(costRupees * 100);
  return m === "bad" || !m || !(cost > 0) ? null : withMargin(cost, m) / 100;
}
/** A price in rupees as the +₹ margin box that gives it at this cost. */
export const boxForPrice = (rupees: number, costRupees: number): PlanBox => ({ kind: "fixed", value: text(Math.max(0, rupees - costRupees)) });
/** A typed selling price (rupees) as the margin box that gives it: price - cost. An emptied price empties the margin. A price below
 *  the cost gives a negative margin and a non-number stays as typed; `readBox` refuses both, so nothing sells below cost. */
export function boxForTypedPrice(priceText: string, costRupees: number): PlanBox {
  const typed = priceText.trim(), n = Number(typed);
  return { kind: "fixed", value: !typed ? "" : Number.isFinite(n) ? text(n - costRupees) : typed };
}
/** A price in rupees as the number shown in the selling price box. */
export const priceBoxValue = (rupees: number) => String(+rupees.toFixed(2));

/* ---- Event discount ----
 * A bot owner takes a percentage or a fixed rupee amount off the bot's prices, for all products or for one product.
 * Mirrors `pickDiscount`, `discountCut`, `discountPrice`, `discountBadge` and the limits of `discountInput` in
 * server/src/bot/plan-margins.js; change both together. Money here is in paise, as on the server. */
export type Discount = { kind: "pct" | "fixed"; value: number; label: string; active: boolean };
export const MAX_DISCOUNT_LABEL = 24, MAX_DISCOUNT_PCT = 99;
/** The discount that counts for a product: its own while it is on, else the all-products one while that is on, else none. */
export const pickDiscount = (all: Discount | null | undefined, own: Discount | null | undefined): Discount | null => (own?.active ? own : all?.active ? all : null);
/** What a discount takes off a price, in paise, before the cost is looked at. */
export const discountCut = (pricePaise: number, d: Pick<Discount, "kind" | "value"> | null): number => (!d ? 0 : d.kind === "pct" ? Math.round(pricePaise * d.value / 100) : Math.round(d.value * 100));
/** A price after a discount: never below the owner's cost (`floorPaise`), never below ₹1, never above the price itself. */
export function discountPrice(pricePaise: number, floorPaise: number, d: Pick<Discount, "kind" | "value"> | null): { paise: number; off: number } {
  if (!d || !(pricePaise > 0)) return { paise: pricePaise, off: 0 };
  const least = Math.min(pricePaise, Math.max(floorPaise, 100));
  const paise = Math.max(pricePaise - discountCut(pricePaise, d), least);
  return { paise, off: pricePaise - paise };
}
const plainMoney = (paise: number) => (paise % 100 === 0 ? `₹${paise / 100}` : `₹${(paise / 100).toFixed(2)}`);
/** The words of the badge: "10% OFF" or "₹5 OFF". When the cost stopped the discount short, the rupees really taken off; "" when nothing is. */
export function discountBadge(d: Pick<Discount, "kind" | "value"> | null, pricePaise: number, offPaise: number): string {
  if (!d || !(offPaise > 0)) return "";
  if (offPaise !== discountCut(pricePaise, d)) return `${plainMoney(offPaise)} OFF`;
  return d.kind === "pct" ? `${+d.value}% OFF` : `${plainMoney(Math.round(d.value * 100))} OFF`;
}
/** What the owner typed as a discount the server takes, or why not. */
export function readDiscount(kind: Discount["kind"], valueText: string, label: string): { ok: true; discount: Omit<Discount, "active"> } | { ok: false; error: string } {
  const typed = valueText.trim(), value = Number(typed), name = label.trim();
  if (!typed || !Number.isFinite(value) || value <= 0) return { ok: false, error: kind === "pct" ? "Enter the percentage to take off, like 10" : "Enter the rupees to take off, like 5" };
  if (Math.abs(Math.round(value * 100) - value * 100) > 1e-6) return { ok: false, error: "Use at most 2 decimal places" };
  if (kind === "pct" && value > MAX_DISCOUNT_PCT) return { ok: false, error: `A percentage discount can be at most ${MAX_DISCOUNT_PCT}%` };
  if (value > 9999999) return { ok: false, error: "That amount is too large" };
  if (name.length > MAX_DISCOUNT_LABEL) return { ok: false, error: `The event name can be at most ${MAX_DISCOUNT_LABEL} letters` };
  return { ok: true, discount: { kind, value, label: name } };
}
/** One plan as the discount sums need it, from the Products list (rupees). An own-stock plan has no cost. */
export type DiscountPlan = { price: number; cost: number; own?: boolean | undefined };
/** What a discount does to a list of plans on sale: the first one as an example, and how many the cost stops short. */
export function discountPreview(plans: DiscountPlan[], d: Pick<Discount, "kind" | "value"> | null) {
  const rows = plans.filter((pl) => pl.price > 0).map((pl) => {
    const price = Math.round(pl.price * 100), cut = discountPrice(price, pl.own ? 0 : Math.round(pl.cost * 100), d);
    return { was: price, now: cut.paise, badge: discountBadge(d, price, cut.off), short: cut.off < discountCut(price, d) };
  });
  return { example: rows[0] ?? null, plans: rows.length, short: rows.filter((r) => r.short).length };
}
/** The name on a plan's price button in the bot: old price struck through, new price, badge. Mirrors `salePriceLabel` in server/src/bot/screens.js. */
export const salePriceLabel = (was: number, now: number, badge: string) => (badge ? `${[...plainMoney(was)].map((ch) => `${ch}\u0336`).join("")} ${plainMoney(now)} 🔥 ${badge}` : `₹${(now / 100).toFixed(2)}`);
