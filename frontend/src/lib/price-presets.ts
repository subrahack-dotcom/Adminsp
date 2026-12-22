/** Saved sub-seller price lists ("presets"). The name and price rules mirror `presetSchema` in server/src/routes/subsellers.js. */
export const PRESET_NAME_MAX = 40;
export type PresetRow = { plan_id: string; product: string; label: string; own_cents: number };
export type SavedPrice = { plan_id: string; price_cents: number | null };
/** `share_code` is the preset's own code: pasted elsewhere, it adds a copy of the preset. An older server sends none. */
export type Preset = { id: string; name: string; plans: number; share_code?: string | null };

/**
 * A typed share code, ready to send; an error text when it cannot be one. Mirrors `readShareCode` in server/src/preset-share.js:
 * a sub-seller preset's code starts with SP, a bot preset's with BP, and one kind is never added as the other.
 */
export function shareCode(text: string, kind: "sub" | "bot"): { ok: true; code: string } | { ok: false; error: string } {
  const code = text.trim().toUpperCase().replace(/\s+/g, "");
  if (!code) return { ok: false, error: "Paste a preset code first" };
  if (kind === "sub" && code.startsWith("BP-")) return { ok: false, error: "This code is for a bot price preset. Add it in your bot: Products → Price presets." };
  if (kind === "bot" && code.startsWith("SP-")) return { ok: false, error: "This code is for a sub-seller price preset. Add it in Sub-sellers → prices." };
  if (!new RegExp(`^${kind === "sub" ? "SP" : "BP"}-[A-HJ-NP-Z2-9]{10}$`).test(code)) return { ok: false, error: "This code is not right. Check it and try again." };
  return { ok: true, code };
}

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

/** Plans whose typed price is a real price below the seller's own price: SAVE ALL is blocked until each is raised. */
export function lowPlans(rows: PresetRow[], typed: Record<string, string>): string[] {
  return rows.filter((row) => {
    const text = (typed[row.plan_id] ?? "").trim().replace(",", ".");
    return PRICE.test(text) && Math.round(Number(text) * 100) < row.own_cents;
  }).map((row) => row.plan_id);
}

/** The warning shown when SAVE ALL is blocked; it names the preset the prices came from, if any. */
export function lowWarning(count: number, preset?: string | null): string {
  const what = count === 1 ? "1 price is below your price now: raise it" : `${count} prices are below your price now: raise them`;
  return `${preset ? `Preset "${preset}" filled in. ` : ""}${what}, then press SAVE ALL`;
}

/** Quick search over the price list: every typed word must be in the product or plan name. */
export function matchesPlan(row: Pick<PresetRow, "product" | "label">, search: string): boolean {
  const text = `${row.product} ${row.label}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

const typedCents = (text: string | undefined) => { const t = (text ?? "").trim().replace(",", "."); return t === "" ? null : Math.round(Number(t) * 100); };
/** True when the price boxes no longer hold exactly what the preset filled in, so saving may be worth offering for the preset too. */
export function changedFromPreset(filled: Record<string, string>, typed: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(filled), ...Object.keys(typed)]);
  return [...keys].some((key) => typedCents(filled[key]) !== typedCents(typed[key]));
}
