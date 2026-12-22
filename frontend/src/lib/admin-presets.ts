// Admin → Presets: five kinds of saved price lists the main admin builds by hand. The server keeps the rules in
// server/src/admin-presets.js; change both together.
// - bot: user and reseller price (₹) per plan. With "Public / Official" on, every bot owner sees it under Price presets and can Use it.
// - sub: a sub-seller price ($) per plan; handed to sellers by its SP- code.
// - user / reseller / pro: the admin's own shop price ($) of that account type per plan, put on the shop in one tap.
// A preset remembers a plan by product name + plan name, never by id, like a master preset.
export const ADMIN_PRESET_KINDS = ["bot", "sub", "user", "reseller", "pro"] as const;
export type AdminPresetKind = (typeof ADMIN_PRESET_KINDS)[number];
export type ShopTier = "user" | "reseller" | "pro";
export const isShopTier = (kind: AdminPresetKind): kind is ShopTier => kind === "user" || kind === "reseller" || kind === "pro";

export const KIND_INFO: Record<AdminPresetKind, { tab: string; title: string; note: string; sign: string }> = {
  bot: { tab: "Bot", title: "Bot presets", sign: "₹", note: "User and Reseller prices for bots, in ₹. Switch Public / Official on and every bot owner sees the preset in their bot under Price presets and can use it. A price never goes below what that bot owner pays." },
  sub: { tab: "Sub-seller", title: "Sub-seller presets", sign: "$", note: "Plan rates for sub-sellers. Copy the preset's SP- code and give it to a seller: pasted under Sub-sellers → prices, it adds a copy of the preset there." },
  user: { tab: "User", title: "User presets", sign: "$", note: "Your shop's price for normal users, per plan. Use puts the preset's prices on your shop's plans in one tap." },
  reseller: { tab: "Reseller", title: "Reseller presets", sign: "$", note: "Your shop's price for resellers, per plan. Use puts the preset's prices on your shop's plans in one tap." },
  pro: { tab: "Pro Reseller", title: "Pro Reseller presets", sign: "$", note: "Your shop's price for pro resellers, per plan. Use puts the preset's prices on your shop's plans in one tap." },
};

export type AdminPreset = { id: string; kind: AdminPresetKind; name: string; official: boolean; share_code: string | null; plans: number; live: number };
export type AdminPresets = { max: number; presets: AdminPreset[] };
/** A plan in the shop now, with the prices it has (cents, and paise for the two default bot prices; null = not set). */
export type ShopPlan = { product: string; label: string; cost_cents: number | null; price_cents: number; reseller_price_cents: number | null; pro_price_cents: number | null; bot_price_paise: number | null; bot_reseller_price_paise: number | null };
/** A saved price, in the smallest unit of its kind (cents or paise). `reseller` is used by bot presets only. */
export type SavedRow = { product: string; label: string; price: number; reseller: number };
export type Typed = Record<string, { price: string; reseller: string }>;
export type EditorRow = { key: string; product: string; label: string; cost_cents: number | null; inShop: boolean };

export const planKey = (product: string, label: string) => `${product.trim().toLowerCase()}\n${label.trim().toLowerCase()}`;
const AMOUNT = /^(0|[1-9]\d{0,7})(\.\d{1,2})?$/;
const clean = (text: string | undefined) => (text ?? "").trim().replace(",", ".");
const shown = (units: number | null | undefined) => (units ? String(units / 100) : "");

/** The typed amount in cents/paise; 0 for an empty box; null when it is not a price. */
export function typedUnits(text: string | undefined): number | null {
  const value = clean(text);
  if (!value) return 0;
  return AMOUNT.test(value) ? Math.round(Number(value) * 100) : null;
}

/** The editor's rows: every plan in the shop, then the preset's plans that are not in the shop now (kept by name). */
export function editorRows(plans: ShopPlan[], saved: SavedRow[]): EditorRow[] {
  const rows = plans.map((p) => ({ key: planKey(p.product, p.label), product: p.product, label: p.label, cost_cents: p.cost_cents, inShop: true }));
  const have = new Set(rows.map((r) => r.key));
  for (const s of saved) {
    const key = planKey(s.product, s.label);
    if (!have.has(key)) { have.add(key); rows.push({ key, product: s.product, label: s.label, cost_cents: null, inShop: false }); }
  }
  return rows;
}

/** The price boxes of a saved preset. */
export function fillFromSaved(saved: SavedRow[]): Typed {
  return Object.fromEntries(saved.map((s) => [planKey(s.product, s.label), { price: shown(s.price), reseller: shown(s.reseller) }]));
}
/** The price boxes filled with what the shop has now for this kind. A sub-seller preset has no shop price to start from. */
export function fillFromShop(plans: ShopPlan[], kind: AdminPresetKind): Typed {
  const pick = (p: ShopPlan): [number | null, number | null] =>
    kind === "bot" ? [p.bot_price_paise, p.bot_reseller_price_paise] : kind === "user" ? [p.price_cents, null] : kind === "reseller" ? [p.reseller_price_cents, null] : kind === "pro" ? [p.pro_price_cents, null] : [null, null];
  const out: Typed = {};
  for (const p of plans) {
    const [price, reseller] = pick(p);
    if (price || reseller) out[planKey(p.product, p.label)] = { price: shown(price), reseller: shown(reseller) };
  }
  return out;
}

/** Every filled price box as the server stores it; an error text when a box is not a price or all are empty. */
export function presetRows(rows: EditorRow[], typed: Typed, kind: AdminPresetKind): SavedRow[] | string {
  const out: SavedRow[] = [];
  for (const row of rows) {
    const price = typedUnits(typed[row.key]?.price);
    const reseller = kind === "bot" ? typedUnits(typed[row.key]?.reseller) : 0;
    if (price === null || reseller === null) return `${row.product} ${row.label}: enter a price like 1.50`;
    if (price || reseller) out.push({ product: row.product, label: row.label, price, reseller });
  }
  return out.length ? out : "Type at least one price first";
}

/** Shop presets only: plans whose typed price is below the plan's original cost. Use skips them (the shop never sells below cost). */
export function belowCost(rows: EditorRow[], typed: Typed): number {
  return rows.filter((row) => { const price = typedUnits(typed[row.key]?.price); return row.cost_cents !== null && price !== null && price > 0 && price < row.cost_cents; }).length;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** How many of a preset's plans are in the shop now. */
export function presetPlansText(preset: Pick<AdminPreset, "plans" | "live">): string {
  const waiting = Math.max(0, preset.plans - preset.live);
  return waiting ? `${count(preset.plans, "plan")} · ${waiting} not in the shop now` : count(preset.plans, "plan");
}
export type TierUsed = { set: number; missing: number; below_cost: number };
/** What the admin is told after putting a shop preset on the shop. */
export function tierUsedText(name: string, done: TierUsed): string {
  return [`${count(done.set, "plan")} priced from "${name}"`,
    done.missing ? `${count(done.missing, "plan")} not in the shop now, kept in the preset` : "",
    done.below_cost ? `${count(done.below_cost, "plan")} skipped: the preset price is below the original cost` : ""].filter(Boolean).join(" · ");
}
export type OfficialPreset = { id: string; name: string; plans: number };
export type OfficialUsed = { set: number; missing: number; raised: number };
/** What a bot owner is told after using an official preset. */
export function officialUsedText(name: string, done: OfficialUsed): string {
  return [`${count(done.set, "plan")} priced from "${name}"`,
    done.raised ? `${count(done.raised, "price")} raised to your cost` : "",
    done.missing ? `${count(done.missing, "plan")} not in your bot, skipped` : ""].filter(Boolean).join(" · ");
}
