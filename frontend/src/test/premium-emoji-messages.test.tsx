import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { NotifyTab } from "@/components/hosting/bot-notify";
import { BroadcastTab } from "@/components/hosting/bot-panel";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const ROLE = "seller";
const BASE = "/hosting/bots/b1";
const EMOJIS = { max: 500, shared: true, bot_username: "shop_bot", admin_tg_id: "1", emojis: [{ n: 100001, id: "1", fallback: "🔥", image: "" }, { n: 100002, id: "2", fallback: "✅", image: "" }] };
const NOTIFY = { allowed: true, broadcast_on: false, group_on: false, text: "Sold {product}", group_chat: "", group_topic: "", buttons: [], fields: ["product"], max_buttons: 2, default_text: "Sold {product}", recent: [] };
const BROADCAST = { state: "idle", total: 0, sent: 0, failed: 0, blocked: 0, max_buttons: 2, can_test: true };
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
function show(tab: "notify" | "broadcast", tokens: boolean) {
  mocks.api.mockImplementation(async ({ data }) => {
    const more = tokens ? { emoji_tokens: true } : {};
    const reply = data.method !== "GET" ? { ok: true } : data.path.endsWith("/ctl/emojis") ? EMOJIS : data.path.endsWith("/ctl/notify") ? { ...NOTIFY, ...more } : data.path.endsWith("/broadcast") ? { ...BROADCAST, ...more } : { users: 12 };
    return { ok: true as const, json: JSON.stringify(reply) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} portal go={vi.fn()}>
    {tab === "notify" ? <NotifyTab base={BASE} shop="My Shop" /> : <BroadcastTab base={BASE} />}</AdminProvider></QueryClientProvider>);
}
async function pick(n: number) {
  fireEvent.click(screen.getByRole("button", { name: /Add premium emoji/ }));
  fireEvent.click(await screen.findByRole("button", { name: `Premium emoji ${n}` }));
}

describe("{e<n>} premium emojis in an owner's messages", () => {
  it("Broadcast: adds the emoji where the cursor is, shows it in the preview and sends its short code", async () => {
    show("broadcast", true);
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Broadcast message");
    await screen.findByRole("button", { name: /Add premium emoji/ });
    expect(screen.getByText(/no Telegram Premium shows the normal emoji instead/)).toBeTruthy();
    fireEvent.change(box, { target: { value: "Sale today" } });
    box.setSelectionRange(5, 5);
    await pick(100001);
    expect(box.value).toBe("Sale {e100001}today");
    await waitFor(() => expect(screen.getByTestId("broadcast-preview").querySelector("[data-emoji='100001']")).toBeTruthy());
    expect(screen.getByTestId("broadcast-preview").textContent).toBe("Sale 🔥today");
    fireEvent.click(screen.getByRole("button", { name: /Send a test to me only/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ method: "POST", path: `${BASE}/broadcast/test`, body: { text: "Sale {e100001}today" } });
  });
  it("Broadcast: an older server gets no premium emoji button and no preview", async () => {
    show("broadcast", false);
    fireEvent.change(await screen.findByLabelText("Broadcast message"), { target: { value: "Sale {e100001}" } });
    await screen.findByRole("button", { name: /Send a test to me only/ });
    expect(screen.queryByRole("button", { name: /Add premium emoji/ })).toBeNull();
    expect(screen.queryByTestId("broadcast-preview")).toBeNull();
  });
  it("Notify: adds the emoji where the cursor is, shows it in the preview and saves its short code", async () => {
    show("notify", true);
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Purchase message");
    expect(screen.getByText(/no Telegram Premium shows the normal emoji instead/)).toBeTruthy();
    box.setSelectionRange(0, 0);
    await pick(100002);
    expect(box.value).toBe("{e100002}Sold {product}");
    await waitFor(() => expect(screen.getByTestId("notify-preview").querySelector("[data-emoji='100002']")).toBeTruthy());
    expect(screen.getByTestId("notify-preview").textContent).toBe("✅Sold Sample Product");
    fireEvent.click(screen.getByRole("button", { name: /Save purchase notifications/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "POST", path: `${BASE}/ctl/notify`, body: { text: "{e100002}Sold {product}" } });
  });
  it("Notify: an older server gets no premium emoji button, and the preview shows the message as typed", async () => {
    show("notify", false);
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Purchase message");
    expect(screen.queryByRole("button", { name: /Add premium emoji/ })).toBeNull();
    fireEvent.change(box, { target: { value: "{e100002} Sold" } });
    expect(screen.getByTestId("notify-preview").textContent).toBe("{e100002} Sold");
  });
});
