import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { PremiumEmojis } from "@/components/admin/premium-emojis";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
async function show(role: string) {
  let list = [100001, 100002, 100003];
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "POST") list = [100002];
    return { ok: true as const, json: JSON.stringify(data.method === "GET" ? { max: 500, shared: true, admin: true, bot_username: "", admin_tg_id: "", emojis: list.map((n) => ({ n, id: String(n), fallback: "🔥", image: "", mine: true })) } : { ok: true }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={role} go={vi.fn()}><PremiumEmojis /></AdminProvider></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Show saved emojis" }));
  await screen.findByTestId("emoji-library");
}
const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

// Owner's rule: first remove, then Save changes.
it("only marks an emoji on remove, and removes every marked one together on Save changes", async () => {
  await show("admin");
  tap("Remove premium emoji 100001"); tap("Remove premium emoji 100002"); tap("Remove premium emoji 100003");
  tap("Keep premium emoji 100002");
  expect(writes()).toEqual([]);
  tap("Save changes (2)");
  await waitFor(() => expect(screen.queryByTestId("save-switches")).toBeNull());
  expect(writes()).toEqual([{ method: "POST", path: "/hosted-bots/default-design/ctl/emojis/remove", body: { numbers: [100001, 100003] } }]);
  expect(screen.getByTestId("emoji-library").textContent).toMatch(/1 \/ 500/);
});
it("Cancel keeps every emoji", async () => {
  await show("admin");
  tap("Remove premium emoji 100001"); tap("Cancel");
  expect(screen.getByRole("button", { name: "Remove premium emoji 100001" })).toBeTruthy();
  expect(screen.queryByTestId("save-switches")).toBeNull();
  expect(writes()).toEqual([]);
});
it("gives a manager no remove button, as the server refuses it", async () => {
  await show("manager");
  expect(screen.queryByRole("button", { name: /Remove premium emoji/ })).toBeNull();
});
