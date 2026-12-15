import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), fetch: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = {
      inputValidator: () => builder,
      handler: (fn: unknown) => fn,
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: vi.fn(), useSession: mocks.session }));
vi.mock("@/lib/admin-backend.server", () => ({ backendUrl: () => null, backendFetch: mocks.fetch }));
import { unlockAdmin } from "@/lib/admin-auth.functions";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("Railway is the authentication authority", () => {
  it("does not open a fallback session when Railway is disconnected", async () => {
    vi.stubEnv("SESSION_SECRET", "test-only-session-secret-with-at-least-32-characters");
    vi.stubEnv("ADMIN_LOGIN_PASSWORD", "test-only-fallback-password");
    const result = await unlockAdmin({ data: { username: "admin", password: "test-only-fallback-password" } });
    expect(result).toEqual({ ok: false, error: "Your Railway server is not connected yet." });
    expect(mocks.session).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});