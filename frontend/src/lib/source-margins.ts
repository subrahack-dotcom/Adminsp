import { isRecord } from "./json";
// Owner's rule: saving a Parent shop margin also puts it on the prices; there is no separate Apply step to forget.
type Call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, options?: { body?: unknown }) => Promise<unknown>;

export const APPLY_MARGINS_PATH = "/sources/upstream/apply-margins";

/** Saves a margin setting, then recalculates every price of that supplier from it (the Parent shop unless applyPath names another). Returns how many plan prices were updated. */
export async function saveMarginAndApply(call: Call, path: string, body: unknown, applyPath: string = APPLY_MARGINS_PATH): Promise<number> {
  await call("PUT", path, { body });
  let out: unknown;
  try {
    out = await call("POST", applyPath);
  } catch {
    throw new Error("Margin saved, but prices were not updated. Press Apply saved margins to try again.");
  }
  return isRecord(out) ? Number(out["updated"] ?? 0) : 0;
}

// Three prices per plan: one margin for each role. The server keeps the same shape (`marginSchema` in server/src/source-margins.js).
export type TierMargin = { pct: number; fixed: number };
export type Margin = TierMargin & { reseller?: TierMargin; pro?: TierMargin };
export const ROLES = [
  { id: "user", name: "User", mark: "" },
  { id: "reseller", name: "Reseller", mark: "👑" },
  { id: "pro", name: "Pro Reseller", mark: "⭐" },
] as const;
export type RoleId = (typeof ROLES)[number]["id"];
export type MarginDraft = Record<RoleId, { pct: string; fixed: string }>;

const typed = (m: TierMargin) => ({ pct: String(m.pct), fixed: String(m.fixed) });
/** What the three margin boxes start with. A role with no margin saved yet starts with the user's margin. */
export function marginDraft(margin: Margin): MarginDraft {
  return { user: typed(margin), reseller: typed(margin.reseller ?? margin), pro: typed(margin.pro ?? margin) };
}
function readTier(row: { pct: string; fixed: string }): TierMargin | null {
  if (!row.pct.trim() || !row.fixed.trim()) return null;
  const pct = Number(row.pct), fixed = Number(row.fixed);
  if (!Number.isFinite(pct) || !Number.isFinite(fixed) || pct < 0 || pct > 1000 || fixed < 0 || fixed > 1000000) return null;
  return { pct, fixed };
}
/** The typed boxes as a margin for all three roles, or null when any box is empty or out of range (0–1000%, $0–1000000). */
export function readMarginDraft(draft: MarginDraft): (TierMargin & { reseller: TierMargin; pro: TierMargin }) | null {
  const user = readTier(draft.user), reseller = readTier(draft.reseller), pro = readTier(draft.pro);
  if (!user || !reseller || !pro) return null;
  return { ...user, reseller, pro };
}
const tierText = (m: TierMargin) => `${m.pct}% + $${m.fixed.toFixed(2)}`;
/** One line for a margin: the user's, then the reseller's and pro reseller's when they are saved. */
export function marginText(margin: Margin): string {
  return [tierText(margin), margin.reseller ? `👑 ${tierText(margin.reseller)}` : "", margin.pro ? `⭐ ${tierText(margin.pro)}` : ""].filter(Boolean).join(" · ");
}

export const CLEAR_MARGINS_PATH = "/sources/upstream/plan-margins/clear";
/** What to send to remove individual margins: the ticked plans, or nothing at all to remove every one. */
export const clearMarginsBody = (ids: string[] | "all"): { ids?: string[] } => (ids === "all" ? {} : { ids });

/** What to send to delete products in one go: the ticked ones, or everything the search (and the key-source filter, when one is chosen) shows. */
export function bulkDeleteBody(picked: string[] | "all", search: string, source = ""): { ids: string[] } | { all: true; q: string; source?: string } {
  return picked === "all" ? { all: true, q: search.trim(), ...(source ? { source } : {}) } : { ids: picked };
}
