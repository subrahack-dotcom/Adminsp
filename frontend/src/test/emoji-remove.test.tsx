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

const ROLE = "admin";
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

// Owner's rule (2026-12-30): select every emoji at once, then take the ones a bot is using out again, so only the unused ones are removed.
it("selects all, says which are in use, and Unselect used leaves only the unused ones to remove", async () => {
  mocks.api.mockImplementation(async ({ data }) => ({ ok: true as const, json: JSON.stringify(data.method === "GET"
    ? { max: 500, shared: true, admin: true, counts_use: true, bot_username: "", admin_tg_id: "", emojis: [100001, 100002, 100003, 100004].map((n) => ({ n, id: String(n), fallback: "🔥", image: "", mine: true, ...(n === 100002 ? { used: 2 } : {}) })) }
    : { ok: true }) }));
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><PremiumEmojis /></AdminProvider></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Show saved emojis" }));
  await screen.findByTestId("emoji-library");
  expect(screen.getByTestId("emoji-use").textContent).toMatch(/1 emoji is in use/);
  expect(screen.queryByRole("alert")).toBeNull();
  tap("Select all (4)");
  expect(screen.getByRole("alert").textContent).toMatch(/1 selected emoji is in use in a bot/);
  expect(screen.getByRole("button", { name: "Save changes (4)" })).toBeTruthy();
  tap("Unselect used (1)");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Remove premium emoji 100002 (in use)" })).toBeTruthy();
  expect(writes()).toEqual([]);
  tap("Save changes (3)");
  await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: "/hosted-bots/default-design/ctl/emojis/remove", body: { numbers: [100001, 100003, 100004] } }]));
});
it("Unselect all keeps every emoji, and an older server that names no use gets no Unselect used button", async () => {
  await show("admin");
  expect(screen.queryByRole("button", { name: /Unselect used/ })).toBeNull();
  expect(screen.queryByTestId("emoji-use")).toBeNull();
  tap("Select all (3)"); tap("Unselect all");
  expect(screen.queryByTestId("save-switches")).toBeNull();
  expect(writes()).toEqual([]);
});
