// Exception list of the automatic Load (owner's rule): a plan in exception is not updated by the 30-minute Load and
// nobody is told about it. Mirrors server/src/price-exceptions.js and the route in server/src/routes/products.js; change both together.

/** Suppliers the automatic Load refreshes; only their plans can be put in exception. */
export const AUTO_LOADED_SOURCES = ["upstream", "bantibhaiya"];

/** The lock shows only for a supplier's plan, and only when the server sends the switch (the main admin on a server that knows it). */
export function canExcept(source: string, plan: { auto_load_skip?: boolean | undefined }): plan is { auto_load_skip: boolean } {
  return AUTO_LOADED_SOURCES.includes(source) && typeof plan.auto_load_skip === "boolean";
}

export const exceptionPath = (planId: string) => `/products/plans/${planId}/auto-load`;
export const exceptionLabel = (locked: boolean) => (locked ? "🔒 Price locked" : "🔓 Lock price");

/** Every lock in one request. */
export const LOCKS_PATH = "/products/plan-locks";
type Call = (method: "POST", path: string, options: { body: unknown }) => Promise<unknown>;
const notFound = (error: unknown) => typeof error === "object" && error !== null && "status" in error && error.status === 404;

/**
 * Owner's rule: locks are sent only on SAVE CHANGES, all of them in one request, so the server is asked once.
 * A server that does not know the one-request address yet (404) gets them one after another instead.
 */
export async function sendLocks(call: Call, changes: [string, boolean][]): Promise<void> {
  if (!changes.length) return;
  try {
    await call("POST", LOCKS_PATH, { body: { plans: changes.map(([id, skip]) => ({ id, skip })) } });
  } catch (error) {
    if (!notFound(error)) throw error;
    for (const [id, skip] of changes) await call("POST", exceptionPath(id), { body: { skip } });
  }
}
