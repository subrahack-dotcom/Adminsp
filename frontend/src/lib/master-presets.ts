// Admin → Products: the key-source filter and the master price presets (User, Reseller, Pro Reseller and default bot prices
// of every plan under one name). The server keeps the rules in server/src/master-presets.js; change both together.

/** The key sources the Products page can be narrowed to. "" shows every product. */
export const SOURCE_FILTERS = [
  { id: "", name: "All sources" },
  { id: "upstream", name: "Parent Shop" },
  { id: "bantibhaiya", name: "Bantibhaiya Shop" },
  { id: "stock", name: "Own Stock" },
] as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[number]["id"];
export const isSourceFilter = (value: string): value is SourceFilter => SOURCE_FILTERS.some((s) => s.id === value);
/** What the products list is asked for: the search, the page and, only when one is chosen, the key source. */
export function productsQuery(search: string, page: number, source: SourceFilter): Record<string, string> {
  return { q: search.trim(), page: String(page), limit: "20", ...(source ? { source } : {}) };
}

export type MasterPreset = { id: string; name: string; plans: number; live: number };
export type MasterPresets = { max: number; active: { id: string; name: string; at: string | null } | null; presets: MasterPreset[] };
export type PresetUsed = { set: number; missing: number; below_cost: number };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** How many of a preset's plans are in the shop now; the rest wait for their product to be loaded again. */
export function presetPlansText(preset: MasterPreset): string {
  const waiting = Math.max(0, preset.plans - preset.live);
  return waiting ? `${count(preset.plans, "plan")} · ${waiting} not in the shop now, kept for when ${waiting === 1 ? "it comes" : "they come"} back` : count(preset.plans, "plan");
}
/** What the admin is told after using a preset. */
export function presetUsedText(name: string, done: PresetUsed): string {
  return [`${count(done.set, "plan")} priced from "${name}"`,
    done.missing ? `${count(done.missing, "plan")} not in the shop now, kept in the preset` : "",
    done.below_cost ? `${count(done.below_cost, "plan")} skipped: the preset price is below the original cost` : ""].filter(Boolean).join(" · ");
}

/** A supplier plan's original cost in US cents for the Load pop-up: what the server sends, or (older server) the supplier's own USD price. */
export function originalCents(row: { cost?: number; values: Record<string, number> }): number | null {
  if (typeof row.cost === "number" && Number.isFinite(row.cost)) return row.cost;
  const usd = row.values["price_usd"];
  return typeof usd === "number" && Number.isFinite(usd) ? Math.round(usd * 100) : null;
}
