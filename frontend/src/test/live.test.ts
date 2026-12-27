import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveAction, mayReload, RELOAD_GAP_MS } from "@/lib/live";

const mocks = vi.hoisted(() => ({ session: vi.fn(), fetch: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = { inputValidator: () => builder, handler: (fn: unknown) => fn };
    return builder;
  },
}));
vi.mock("@tanstack/react-router", () => ({ redirect: (to: unknown) => to }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: vi.fn(), useSession: mocks.session }));
vi.mock("@/lib/admin-backend.server", () => ({ backendUrl: () => "https://server.example", backendFetch: mocks.fetch }));

type Answer = { ok: true; status: number; json: string } | { ok: false; status: number; error: string };
const fine: Answer = { ok: true, status: 200, json: "{}" };
// The cookie session as the website holds it; update and clear change it the way the real one does.
function signedIn(data: Record<string, unknown>, server: { maintenance?: boolean; session?: Answer; api?: Answer }) {
  const session = {
    data: { unlocked: true, token: "t".repeat(64), ...data } as Record<string, unknown>,
    update: vi.fn(async (next: Record<string, unknown>) => { session.data = next; }),
    clear: vi.fn(async () => { session.data = {}; }),
  };
  mocks.session.mockResolvedValue(session);
  mocks.fetch.mockImplementation(async (path: string): Promise<Answer> => {
    if (path === "/api/auth/status") return { ok: true, status: 200, json: JSON.stringify({ maintenance: Boolean(server.maintenance), message: "Back soon" }) };
    if (path === "/api/auth/session") return server.session ?? fine;
    return server.api ?? fine;
  });
  return session;
}
// A fresh copy each time: the maintenance notice is remembered for a few seconds inside the module.
const live = async () => (await import("@/lib/admin-session.server")).readLive();
const portal = async () => (await import("@/lib/admin-auth.functions")).portalApi({ data: { method: "GET", path: "/overview" } });

beforeEach(() => { vi.resetModules(); vi.stubEnv("SESSION_SECRET", "test-only-session-secret-with-at-least-32-characters"); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("an open page is signed out when its sign-in ended", () => {
  it("a changed password (the server no longer knows the session) signs the open page out", async () => {
    const session = signedIn({ role: "user" }, { session: { ok: false, status: 401, error: "Sign in required" } });
    expect((await live()).signedIn).toBe(false);
    expect(session.clear).toHaveBeenCalled();
  });
  it("maintenance signs out shop users and managers, never the main admin", async () => {
    for (const role of ["user", "manager"]) {
      vi.resetModules();
      const session = signedIn({ role }, { maintenance: true });
      expect((await live()).signedIn).toBe(false);
      expect(session.clear).toHaveBeenCalled();
    }
    vi.resetModules();
    const admin = signedIn({ role: "admin" }, { maintenance: true });
    expect((await live()).signedIn).toBe(true);
    expect(admin.clear).not.toHaveBeenCalled();
  });
  it("a server that cannot be reached signs nobody out", async () => {
    const session = signedIn({ role: "user" }, { session: { ok: false, status: 0, error: "The server could not be reached. Try again." } });
    expect((await live()).signedIn).toBe(true);
    expect(session.clear).not.toHaveBeenCalled();
  });
  it("a Secure Access view that ends gives the admin their own session back", async () => {
    const session = signedIn({ role: "user", admin: { token: "a".repeat(64), username: "admin" } }, { maintenance: true });
    expect((await live()).signedIn).toBe(false);
    expect(session.clear).not.toHaveBeenCalled();
    expect(session.data).toMatchObject({ role: "admin", username: "admin", admin: null });
  });
  it("a shop user's request during maintenance ends the sign-in and sends the dashboard to the sign-in page (401)", async () => {
    const session = signedIn({ role: "user" }, { maintenance: true });
    expect(await portal()).toMatchObject({ ok: false, status: 401 });
    expect(session.clear).toHaveBeenCalled();
  });
  it("a request refused for maintenance that began seconds ago is checked at once, not from the remembered notice", async () => {
    const session = signedIn({ role: "user" }, { maintenance: false });
    expect(await portal()).toMatchObject({ ok: true });
    // Same module, so the notice is still remembered as "open"; the server now refuses.
    mocks.fetch.mockImplementation(async (path: string): Promise<Answer> =>
      path === "/api/auth/status" ? { ok: true, status: 200, json: JSON.stringify({ maintenance: true, message: "Back soon" }) } : { ok: false, status: 503, error: "Back soon" });
    const result = await portal();
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(session.clear).toHaveBeenCalled();
  });
});

describe("what an open page does with the answer", () => {
  it("an open dashboard goes to the sign-in page once it is signed out; the sign-in page itself stays", () => {
    expect(liveAction({ build: "a", signedIn: false }, "a", true)).toBe("signin");
    expect(liveAction({ build: "a", signedIn: false }, "a", false)).toBe("stay");
  });
  it("a page opened before a new release updates itself; the first answer is only remembered", () => {
    expect(liveAction({ build: "a", signedIn: true }, null, true)).toBe("stay");
    expect(liveAction({ build: "a", signedIn: true }, "a", true)).toBe("stay");
    expect(liveAction({ build: "b", signedIn: true }, "a", true)).toBe("update");
    expect(liveAction({ build: "b", signedIn: false }, "a", false)).toBe("update");
  });
  it("never reloads twice within five minutes", () => {
    expect(mayReload(null, 1000)).toBe(true);
    expect(mayReload(1000, 1000 + RELOAD_GAP_MS - 1)).toBe(false);
    expect(mayReload(1000, 1000 + RELOAD_GAP_MS)).toBe(true);
  });
});
