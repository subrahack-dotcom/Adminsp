/** Saved sub-seller price lists ("presets"). The name and price rules mirror `presetSchema` in server/src/routes/subsellers.js. */
export const PRESET_NAME_MAX = 40;
export type PresetRow = { plan_id: string; product: string; label: string; own_cents: number };
export type SavedPrice = { plan_id: string; price_cents: number | null };
export type Preset = { id: string; name: string; plans: number };

const short = (cents: number) => String(cents / 100);
const PRICE = /^(0|[1-9]\d{0,7})(\.\d{1,2})?$/;

/** The typed name, trimmed; an error text when it is empty or too long. */
export function presetName(text: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = text.trim();
  if (!name) return { ok: false, error: "Give the preset a name, like VIP Rates" };
  if (name.length > PRESET_NAME_MAX) return { ok: false, error: `The name can have up to ${PRESET_NAME_MAX} characters` };
  return { ok: true, name };
}

/** Every filled price box, as the server stores a preset; an error text when one is invalid, below the seller's price, or all are empty. */
export function presetPrices(rows: PresetRow[], typed: Record<string, string>): { planId: string; price: string }[] | string {
  const out: { planId: string; price: string }[] = [];
  for (const row of rows) {
    const text = (typed[row.plan_id] ?? "").trim().replace(",", ".");
    if (!text) continue;
    if (!PRICE.test(text)) return `${row.product} ${row.label}: enter a price like 1.50`;
    if (Math.round(Number(text) * 100) < row.own_cents) return `${row.product} ${row.label}: not lower than your price $${(row.own_cents / 100).toFixed(2)}`;
    out.push({ planId: row.plan_id, price: text });
  }
  return out.length ? out : "Type at least one price first";
}

/** The price boxes after using a preset or copying a sub-seller: listed plans get the saved price, every other box is emptied.
 *  `low` counts prices now below the seller's own price (their own price went up since); those must be raised before saving. */
export function fillPrices(rows: PresetRow[], saved: SavedPrice[]): { typed: Record<string, string>; filled: number; low: number } {
  const prices = new Map(saved.filter((item) => item.price_cents !== null).map((item) => [item.plan_id, Number(item.price_cents)]));
  const typed: Record<string, string> = {};
  let filled = 0; let low = 0;
  for (const row of rows) {
    const cents = prices.get(row.plan_id);
    typed[row.plan_id] = cents === undefined ? "" : short(cents);
    if (cents !== undefined) { filled += 1; if (cents < row.own_cents) low += 1; }
  }
  return { typed, filled, low };
}
