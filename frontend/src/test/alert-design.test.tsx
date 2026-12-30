import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: { kind: string; text: string | null } } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AlertDesign } from "@/components/admin/alert-design";
import { AdminProvider } from "@/components/admin/core";
import { alertPreview } from "@/lib/admin-alerts";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const PATH = "/hosted-bots/default-design/ctl/alerts/design";
const IDS = ["deposit", "topup", "new_user", "payment", "purchase", "refund", "pending", "deposit_expired", "pay_error"];
const STANDARD = "NEW USER\n👤 {name}\n🛡 Guild: {guild_id}";
const FIELDS = [{ key: "name", help: "the customer's name", sample: "Sample Buyer" }, { key: "guild_id", help: "the Guild ID of a guild order", sample: "" }];
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
function show(role: string, feature = true) {
  const design: Record<string, string> = {};
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "POST" && data.body) { if (data.body.text === null) delete design[data.body.kind]; else design[data.body.kind] = data.body.text; }
    const view = { max_text: 1500, emoji_tokens: true, kinds: IDS.map((id) => ({ id, label: `Alert ${id}`, text: design[id] ?? STANDARD, custom: id in design, default_text: STANDARD, fields: FIELDS })) };
    const emojis = { max: 500, shared: true, admin: true, emojis: [{ n: 100001, id: "1", fallback: "🔥", image: "" }, { n: 100002, id: "2", fallback: "✅", image: "" }] };
    return { ok: true as const, json: JSON.stringify(data.path === PATH ? (feature ? view : { ok: true }) : emojis) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={role} go={vi.fn()}><AlertDesign /></AdminProvider></QueryClientProvider>);
}

// Owner's rule (2026-12-30): the main admin writes each alert himself, with {e<n>} for the premium emoji he wants at a place.
it("lists the 9 alerts, and lets the main admin edit one, add a word and a premium emoji at the cursor, see it, save it and go back to standard", async () => {
  show("admin");
  const card = await screen.findByTestId("alert-design");
  expect(card.querySelectorAll("li")).toHaveLength(9);
  expect(card.textContent).not.toMatch(/Your design/);
  fireEvent.click(screen.getByRole("button", { name: "Edit alert: Alert new_user" }));
  const box = screen.getByLabelText<HTMLTextAreaElement>("Alert message: Alert new_user");
  expect(box.value).toBe(STANDARD);
  expect(box.maxLength).toBe(1500);
  // The sample values are in the preview, and the line whose value is missing is left out, as in a real alert.
  expect(screen.getByTestId("alert-preview").textContent).toBe("NEW USER\n👤 Sample Buyer");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back to standard" }).disabled).toBe(true);
  // A word goes in where the cursor is.
  box.setSelectionRange(0, 0);
  fireEvent.click(screen.getByRole("button", { name: "{name}" }));
  expect(box.value).toBe(`{name}${STANDARD}`);
  // So does a premium emoji, as its short code.
  box.setSelectionRange(0, 0);
  fireEvent.click(screen.getByRole("button", { name: /Add premium emoji/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Premium emoji 100002" }));
  expect(box.value).toBe(`{e100002}{name}${STANDARD}`);
  await waitFor(() => expect(screen.getByTestId("alert-preview").querySelector("[data-emoji='100002']")).toBeTruthy());
  expect(screen.getByTestId("alert-preview").textContent).toBe("✅Sample BuyerNEW USER\n👤 Sample Buyer");
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save alert" }));
  await waitFor(() => expect(screen.getByTestId("alert-design").textContent).toMatch(/Your design/));
  expect(writes()).toEqual([{ method: "POST", path: PATH, body: { kind: "new_user", text: `{e100002}{name}${STANDARD}` } }]);
  fireEvent.click(screen.getByRole("button", { name: "Back to standard" }));
  await waitFor(() => expect(screen.getByTestId("alert-design").textContent).not.toMatch(/Your design/));
  expect(writes().at(-1)).toEqual({ method: "POST", path: PATH, body: { kind: "new_user", text: null } });
  expect(screen.getByLabelText<HTMLTextAreaElement>("Alert message: Alert new_user").value).toBe(STANDARD);
});
it("lets a manager see the alerts but not change them, and hides the card on a server without the feature", async () => {
  show("manager");
  const card = await screen.findByTestId("alert-design");
  expect(card.querySelectorAll("li")).toHaveLength(9);
  expect(screen.queryByRole("button", { name: /alert:/ })).toBeNull();
  expect(card.textContent).toMatch(/Only the main admin can change these/);
  cleanup();
  show("admin", false);
  await waitFor(() => expect(mocks.api).toHaveBeenCalled());
  expect(screen.queryByTestId("alert-design")).toBeNull();
});
it("fills the preview the way the server fills a real alert", () => {
  expect(alertPreview("Hi {name}\nGuild {guild_id}\n{shop} {e7}", FIELDS)).toBe("Hi Sample Buyer\n{shop} {e7}");
});
