// Owner's rule: saving a Parent shop margin also puts it on the prices; there is no separate Apply step to forget.
type Call = <T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, options?: { body?: unknown }) => Promise<T>;

export const APPLY_MARGINS_PATH = "/sources/upstream/apply-margins";

/** Saves a margin setting, then recalculates every Parent shop price from it. Returns how many plan prices were updated. */
export async function saveMarginAndApply(call: Call, path: string, body: unknown): Promise<number> {
  await call("PUT", path, { body });
  let out: { updated?: number };
  try {
    out = await call<{ updated?: number }>("POST", APPLY_MARGINS_PATH);
  } catch {
    throw new Error("Margin saved, but prices were not updated. Press Apply saved margins to try again.");
  }
  return Number(out?.updated ?? 0);
}
