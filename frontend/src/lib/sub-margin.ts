// A seller's one default margin for all their sub-sellers: a percentage or a fixed amount in dollars, added to the seller's own
// price on every product. Mirrors the limits and the sum in server/src/margins.js and server/src/pricing.js; change both together.
import { withMargin, type Margin } from "./margins";

export type SubMarginKind = Margin["kind"];

/** The typed box as a margin: null when it is empty (= no margin), or the message to show. */
export function readSubMargin(kind: SubMarginKind, text: string): { ok: true; margin: Margin | null } | { ok: false; error: string } {
  const typed = text.trim();
  if (!typed) return { ok: true, margin: null };
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(typed)) return { ok: false, error: kind === "pct" ? "Enter a percentage like 10 or 12.5" : "Enter an amount like 0.50 or 2" };
  const value = Number(typed);
  if (kind === "pct" && value > 1000) return { ok: false, error: "A percentage margin can be at most 1000%" };
  return { ok: true, margin: { kind, value } };
}
/** What a sub-seller pays for a plan the seller buys at `ownCents`, when nothing more specific prices it. */
export const subPriceCents = (ownCents: number, margin: Margin | null) => (margin ? withMargin(ownCents, margin) : ownCents);
/** The margin in words: "10%" or "+$0.50". */
export const subMarginText = (margin: Margin) => (margin.kind === "pct" ? `${margin.value}%` : `+$${margin.value.toFixed(2)}`);
