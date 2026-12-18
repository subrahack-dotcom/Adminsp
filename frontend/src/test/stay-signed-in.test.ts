import { afterEach, describe, expect, it, vi } from "vitest";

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
import { getSignInPage, SESSION_DAYS } from "@/lib/admin-auth.functions";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const page = getSignInPage as unknown as () => Promise<{ signedIn: boolean; maintenance: boolean }>;
const open = (data: object, maintenance = false) => {
  vi.stubEnv("SESSION_SECRET", "test-only-session-secret-with-at-least-32-characters");
  mocks.session.mockResolvedValue({ data });
  mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: JSON.stringify({ maintenance, message: "" }) });
};

describe("a sign-in lasts 7 days", () => {
  it("keeps the session cookie for 7 days", async () => {
    open({});
    await page();
    expect(SESSION_DAYS).toBe(7);
    expect(mocks.session).toHaveBeenCalledWith(expect.objectContaining({ maxAge: 7 * 24 * 60 * 60 }));
  });
  it("someone still signed in is sent to the dashboard, not asked to sign in again", async () => {
    open({ unlocked: true, role: "user" });
    expect((await page()).signedIn).toBe(true);
    open({ unlocked: true, role: "admin" });
    expect((await page()).signedIn).toBe(true);
  });
  it("a visitor who never signed in, or pressed Logout, sees the sign-in form", async () => {
    open({});
    expect((await page()).signedIn).toBe(false);
  });
});
