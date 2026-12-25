// Admin → Products: the source filter and what a bulk delete sends.

/** The key sources the Products page can be narrowed to. "" shows every product. */
export const SOURCE_FILTERS = [
  { id: "", name: "All" },
  { id: "upstream", name: "Parent shop" },
  { id: "bantibhaiya", name: "Bantibhaiya" },
  { id: "stock", name: "Own stock" },
] as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[number]["id"];
export const isSourceFilter = (value: string): value is SourceFilter => SOURCE_FILTERS.some((s) => s.id === value);
/** What the products list is asked for: the search, the page and, only when one is chosen, the key source. */
export function productsQuery(search: string, page: number, source: SourceFilter): Record<string, string> {
  return { q: search.trim(), page: String(page), limit: "20", ...(source ? { source } : {}) };
}

/** What to send to delete products in one go: the ticked ones, or everything the search (and the key-source filter, when one is chosen) shows. */
export function bulkDeleteBody(picked: string[] | "all", search: string, source = ""): { ids: string[] } | { all: true; q: string; source?: string } {
  return picked === "all" ? { all: true, q: search.trim(), ...(source ? { source } : {}) } : { ids: picked };
}
