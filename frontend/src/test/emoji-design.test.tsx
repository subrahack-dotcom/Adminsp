import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: { normal: string; n: number | null } } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { EmojiDesign } from "@/components/admin/emoji-design";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const CHOICES = "/hosted-bots/default-design/ctl/emojis/choices";
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
function show(role: string, feature = true) {
  let choices: { normal: string; n: number }[] = [];
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "POST" && data.body) { const { normal, n } = data.body; choices = n === null ? [] : [{ normal, n }]; }
    const emojis = { max: 500, shared: true, admin: true, emojis: [{ n: 100001, id: "1", fallback: "🔥", image: "" }, { n: 100002, id: "2", fallback: "✅", image: "" }] };
    return { ok: true as const, json: JSON.stringify(data.path === CHOICES && feature ? { choices, suggested: ["✅", "👤"] } : emojis) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={role} go={vi.fn()}><EmojiDesign /></AdminProvider></QueryClientProvider>);
}

// Owner's rule (2026-12-30): the admin chooses the premium emoji for each normal emoji; nothing is chosen by itself.
it("shows every alert emoji as normal until the main admin chooses its premium one, and Normal takes the choice back", async () => {
  show("admin");
  const card = await screen.findByTestId("emoji-design");
  expect(card.textContent).toMatch(/0 chosen/);
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Choose premium emoji for ✅" }));
  fireEvent.click(await screen.findByRole("button", { name: "Premium emoji 100002" }));
  await waitFor(() => expect(screen.getByTestId("emoji-design").textContent).toMatch(/1 chosen/));
  expect(writes()).toEqual([{ method: "POST", path: CHOICES, body: { normal: "✅", n: 100002 } }]);
  expect(screen.getByRole("button", { name: "Choose premium emoji for 👤" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show ✅ as normal" }));
  await waitFor(() => expect(screen.getByTestId("emoji-design").textContent).toMatch(/0 chosen/));
  expect(writes().at(-1)).toEqual({ method: "POST", path: CHOICES, body: { normal: "✅", n: null } });
});
it("lets a manager see the choices but not change them, and hides the card on a server without the feature", async () => {
  show("manager");
  await screen.findByTestId("emoji-design");
  expect(screen.queryByRole("button", { name: /premium emoji for/ })).toBeNull();
  cleanup();
  show("admin", false);
  await waitFor(() => expect(mocks.api).toHaveBeenCalled());
  expect(screen.queryByTestId("emoji-design")).toBeNull();
});
