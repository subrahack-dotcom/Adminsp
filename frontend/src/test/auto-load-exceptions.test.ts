import { describe, expect, it, vi } from "vitest";
import { canExcept, exceptionLabel, exceptionPath, sendLocks } from "@/lib/auto-load-exceptions";

describe("automatic load exception list", () => {
  it("offers the lock only for a supplier's plan when the server sends the switch", () => {
    expect(canExcept("upstream", { auto_load_skip: false })).toBe(true);
    expect(canExcept("bantibhaiya", { auto_load_skip: true })).toBe(true);
    expect(canExcept("stock", { auto_load_skip: false })).toBe(false);   // own stock is never loaded automatically
    expect(canExcept("upstream", {})).toBe(false);                        // manager, or a server without the exception list
  });
  it("names the state and the address of one plan", () => {
    expect(exceptionLabel(true)).toBe("🔒 Price locked");
    expect(exceptionLabel(false)).toBe("🔓 Lock price");
    expect(exceptionPath("abc")).toBe("/products/plans/abc/auto-load");
  });
  // Owner's rule: nothing is sent per lock; SAVE CHANGES sends every lock in one request.
  it("sends every changed lock in one request", async () => {
    const call = vi.fn(async () => ({}));
    await sendLocks(call, [["p1", true], ["p2", true], ["p3", false]]);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("POST", "/products/plan-locks", { body: { plans: [{ id: "p1", skip: true }, { id: "p2", skip: true }, { id: "p3", skip: false }] } });
    await sendLocks(call, []);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("falls back to one lock at a time only on a server without the one-request address", async () => {
    const call = vi.fn(async (_method: "POST", path: string) => { if (path === "/products/plan-locks") throw Object.assign(new Error("Endpoint not found"), { status: 404 }); return {}; });
    await sendLocks(call, [["p1", true], ["p2", false]]);
    expect(call.mock.calls.map(([, path]) => path)).toEqual(["/products/plan-locks", "/products/plans/p1/auto-load", "/products/plans/p2/auto-load"]);
    const refused = vi.fn(async () => { throw Object.assign(new Error("Main admin only"), { status: 403 }); });
    await expect(sendLocks(refused, [["p1", true]])).rejects.toThrow("Main admin only");
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
