import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Change = { normal: string; n: number | null };
type Sent = { data: { method: string; path: string; body?: Change | { changes: Change[] } } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { EmojiDesign } from "@/components/admin/emoji-design";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const CHOICES = "/hosted-bots/default-design/ctl/emojis/choices";
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
function show(role: string, feature = true, batch = true) {
  let choices: { normal: string; n: number }[] = [];
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "POST" && data.body) for (const { normal, n } of "changes" in data.body ? data.body.changes : [data.body]) {
      choices = choices.filter((c) => c.normal !== normal);
      if (n !== null) choices.push({ normal, n });
    }
    const emojis = { max: 500, shared: true, admin: true, emojis: [{ n: 100001, id: "1", fallback: "🔥", image: "" }, { n: 100002, id: "2", fallback: "✅", image: "" }] };
    return { ok: true as const, json: JSON.stringify(data.path === CHOICES && feature ? { choices, suggested: ["✅", "👤"], ...(batch ? { batch: true } : {}) } : emojis) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={role} go={vi.fn()}><EmojiDesign /></AdminProvider></QueryClientProvider>);
}
const text = () => screen.getByTestId("emoji-design").textContent;
async function pick(normal: string, n: number) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^(Choose|Change) premium emoji for ${normal}$`) }));
  fireEvent.click(await screen.findByRole("button", { name: `Premium emoji ${n}` }));
}

// Owner's rule (2026-12-30): the admin chooses the premium emoji for each normal emoji; nothing is chosen by itself.
// Owner's rule (2026-12-30): choosing only changes the screen; "Save changes" sends every choice together, in one request.
it("keeps the choices on the screen and sends nothing until Save changes, which sends all of them in one request", async () => {
  show("admin");
  await screen.findByTestId("emoji-design");
  expect(text()).toMatch(/0 chosen/);
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  await pick("✅", 100002);
  await waitFor(() => expect(text()).toMatch(/1 chosen/));
  await pick("👤", 100001);
  await waitFor(() => expect(text()).toMatch(/2 chosen/));
  expect(text()).toMatch(/2 changes are not saved yet/);
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull());
  expect(writes()).toEqual([{ method: "POST", path: CHOICES, body: { changes: [{ normal: "✅", n: 100002 }, { normal: "👤", n: 100001 }] } }]);
  expect(text()).toMatch(/2 chosen/);
  expect(text()).not.toMatch(/Not saved yet/);
  // Normal takes a saved choice back, again only after Save changes.
  fireEvent.click(screen.getByRole("button", { name: "Show ✅ as normal" }));
  await waitFor(() => expect(text()).toMatch(/1 chosen/));
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes().at(-1)).toEqual({ method: "POST", path: CHOICES, body: { changes: [{ normal: "✅", n: null }] } });
});
it("forgets unsaved choices on Discard changes, and a choice put back to what is saved is not a change", async () => {
  show("admin");
  await screen.findByTestId("emoji-design");
  await pick("✅", 100002);
  await waitFor(() => expect(text()).toMatch(/1 change is not saved yet/));
  fireEvent.click(screen.getByRole("button", { name: "Show ✅ as normal" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull());
  await pick("👤", 100001);
  await waitFor(() => expect(text()).toMatch(/1 chosen/));
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(text()).toMatch(/0 chosen/));
  expect(writes()).toEqual([]);
});
it("saves the choices one after another on a server that cannot take them together", async () => {
  show("admin", true, false);
  await screen.findByTestId("emoji-design");
  await pick("✅", 100002);
  await waitFor(() => expect(text()).toMatch(/1 chosen/));
  await pick("👤", 100001);
  await waitFor(() => expect(text()).toMatch(/2 chosen/));
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull());
  expect(writes().map((w) => w.body)).toEqual([{ normal: "✅", n: 100002 }, { normal: "👤", n: 100001 }]);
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
