// Admin → Products: the filter tabs and what an action on many products sends.

/** What the Products page can be narrowed to: a key source, or "hidden" for every product that is not in the shop. "" shows all. */
export const SOURCE_FILTERS = [
  { id: "", name: "All" },
  { id: "hidden", name: "Hidden" },
  { id: "upstream", name: "Parent shop" },
  { id: "bantibhaiya", name: "Bantibhaiya" },
  { id: "stock", name: "Own stock" },
] as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[number]["id"];
export const isSourceFilter = (value: string): value is SourceFilter => SOURCE_FILTERS.some((s) => s.id === value);
const narrow = <Yes>(source: SourceFilter, yes: Yes): { hidden?: Yes; source?: string } => (source === "hidden" ? { hidden: yes } : source ? { source } : {});
/** What the products list is asked for: the search, the page and, only when one is chosen, the key source. */
export function productsQuery(search: string, page: number, source: SourceFilter): Record<string, string> {
  return { q: search.trim(), page: String(page), limit: "20", ...narrow(source, "yes") };
}

/** Which products an action on many of them means: the ticked ones, or everything the search and the chosen tab show. */
export function pickedBody(picked: string[] | "all", search: string, source: SourceFilter = ""): { ids: string[] } | { all: true; q: string; source?: string; hidden?: true } {
  return picked === "all" ? { all: true, q: search.trim(), ...narrow(source, true as const) } : { ids: picked };
}
