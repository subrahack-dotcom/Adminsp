import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: { data: {}, update: vi.fn(), clear: vi.fn() }, run: vi.fn(), closed: vi.fn() }));
vi.mock("@/lib/admin-session.server", () => ({ adminSession: async () => mocks.session, closedForMaintenance: mocks.closed }));
vi.mock("@/lib/assistant.server", () => ({ runAssistant: mocks.run }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => options }));
vi.mock("@/lib/client-device.server", () => ({ clientDevice: () => ({ "X-Client-IP": "203.0.113.9" }) }));
import { backendFetch } from "@/lib/admin-backend.server";
import { isPreviewHost, protect, protectionHeaders } from "@/lib/request-guard";
import { Route } from "@/routes/api/assistant";

type Handler = { server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } } };
const post = (body: unknown, origin = "https://shop.example") => {
  const headers = new Headers({ "Content-Type": "application/json" });
  const request = new Request("https://shop.example/api/assistant", { method: "POST", headers, body: JSON.stringify(body) });
  // A browser sets this one itself; the test has to answer for it.
  const get = request.headers.get.bind(request.headers);
  vi.spyOn(request.headers, "get").mockImplementation((name) => (name.toLowerCase() === "origin" ? origin : get(name)));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (Route as unknown as Handler).server.handlers.POST({ request });
};
const chat = { messages: [{ role: "user", text: "hello" }] };
const server = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "s".repeat(64)); vi.stubEnv("BACKEND_URL", "https://api.example");
  Object.assign(mocks.session, { data: { unlocked: true, token: "t", role: "admin" } }); mocks.closed.mockResolvedValue(false);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("the assistant cannot be used to spend the Groq limit", () => {
  it("answers the main admin whose session the shop server confirms", async () => {
    server(200, { role: "admin" });
    expect((await post(chat)).status).toBe(200);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });
  it.each([["ended on the shop server", 401, {}, 401], ["of a manager", 200, { role: "manager" }, 403], ["that cannot be checked", 500, {}, 503]])("refuses a session %s", async (_what, status, body, expected) => {
    server(status, body);
    expect((await post(chat)).status).toBe(expected);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("refuses another site and an unreadable origin", async () => {
    server(200, { role: "admin" });
    expect((await post(chat, "https://evil.example")).status).toBe(403);
    expect((await post(chat, "null")).status).toBe(403);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("refuses a chat far longer than a person writes", async () => {
    server(200, { role: "admin" });
    expect((await post({ messages: Array.from({ length: 20 }, () => ({ role: "user", text: "x".repeat(12000) })) })).status).toBe(413);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

const sent = async () => {
  const seen = vi.fn<typeof fetch>(async () => Response.json({}));
  vi.stubGlobal("fetch", seen);
  await backendFetch("/api/auth/status", { method: "GET" });
  return new Headers(seen.mock.calls[0]?.[1]?.headers);
};

describe("visitor address for the shop server's limits", () => {
  it("is sent with the shared key, and not at all without one", async () => {
    expect((await sent()).get("x-client-ip")).toBeNull();
    vi.stubEnv("WEBSITE_KEY", "k".repeat(40));
    const headers = await sent();
    expect([headers.get("x-website-key"), headers.get("x-client-ip")]).toEqual(["k".repeat(40), "203.0.113.9"]);
  });
});

describe("protection headers", () => {
  it("the published site cannot be framed; Lovable's preview still can", () => {
    expect(protectionHeaders(new URL("https://shop.example/"))["Content-Security-Policy"]).toBe("frame-ancestors 'self'");
    expect(protectionHeaders(new URL("https://admin-shops.lovable.app/"))["X-Frame-Options"]).toBe("SAMEORIGIN");
    for (const host of ["id-preview--abc.lovable.app", "id-preview-6--abc.lovable.app", "abc.lovableproject.com", "localhost"]) expect(isPreviewHost(host)).toBe(true);
    expect(protectionHeaders(new URL("https://id-preview--abc.lovable.app/"))["X-Frame-Options"]).toBeUndefined();
    expect(isPreviewHost("id-preview--abc.evil.example")).toBe(false);
  });
  it("are added to a redirect too", () => {
    expect(protect(Response.redirect("https://shop.example/x"), new URL("https://shop.example/")).headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
