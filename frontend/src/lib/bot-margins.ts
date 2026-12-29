// A bot's prices by margin: on each plan the bot owner sets a User margin and a Reseller margin in rupees and the selling price is
// their cost + that margin. Mirrors `marginPrice` and the limits in server/src/bot/plan-margins.js; change both together.
// The owner may type the selling price instead: the margin box then becomes price - cost (`boxForTypedPrice`), and only the margin is saved.
// The owner's own uploaded products have no cost, so they keep a plain typed price ("price").
import { readMargin, withMargin, type Margin } from "./margins";

export type PlanBox = { kind: "fixed" | "price"; value: string };
const text = (n: number) => String(+n.toFixed(4));
/**
 * The margin box of a plan, always in rupees: the saved +₹ margin, or else what the price is above the cost now
 * (a margin saved as a percentage, or a server that only knows plain prices). Empty when the plan has no price.
 */
export function marginBox(m: Margin | null | undefined, priceRupees: number, costRupees: number): PlanBox {
  if (m?.kind === "fixed") return { kind: "fixed", value: text(m.value) };
  return { kind: "fixed", value: priceRupees > 0 ? text(Math.max(0, priceRupees - costRupees)) : "" };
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
