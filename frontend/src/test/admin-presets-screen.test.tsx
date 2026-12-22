import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string } | { ok: false; status: number; error: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { AdminPresetsPage } from "@/components/admin/presets";
import { PricePresets } from "@/components/hosting/bot-price-presets";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });
const icons = { key: "", save: "", api: "", gear: "", empty: "", price: "", deposit: "", user: "", clock: "", warn: "", users: "", box: "", reset: "", log: "", bank: "", coins: "", check: "", trash: "", plus: "", cross: "", edit: "", test: "", catalog: "", wallet: "" };
const plan = { product: "Alpha", label: "1 Day", cost_cents: 200, price_cents: 500, reseller_price_cents: 400, pro_price_cents: null, bot_price_paise: 45000, bot_reseller_price_paise: null };
const presets = [
  { id: "b1", kind: "bot", name: "Bot rates", official: false, share_code: "BP-ABCDE23456", plans: 1, live: 1 },
  { id: "s1", kind: "sub", name: "VIP", official: false, share_code: "SP-ABCDE23456", plans: 2, live: 1 },
  { id: "u1", kind: "user", name: "Sale", official: false, share_code: null, plans: 1, live: 1 },
];
const answers: Record<string, unknown> = {
  "/presets": { max: 30, presets }, "/presets/plans": { plans: [plan] },
  "/presets/u1/apply": { ok: true, set: 1, missing: 0, below_cost: 0 },
};
function show(ui = <AdminPresetsPage />, role = "admin") {
  mocks.api.mockImplementation(async ({ data }) => ({ ok: true as const, json: JSON.stringify(answers[data.path] ?? { plans: 1, set: 1, missing: 1, raised: 1 }) }));
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={role} icons={icons} titles={{}} go={vi.fn()}>{ui}</AdminProvider></QueryClientProvider>);
}
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
const tab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

describe("Admin → Presets", () => {
  it("has the five preset types, and Public / Official is sent only on Save", async () => {
    show();
    const official = await screen.findByRole("switch", { name: "Public / Official for Bot rates" });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Bot1", "Sub-seller1", "User1", "Reseller0", "Pro Reseller0"]);
    fireEvent.click(official);
    expect(official.getAttribute("aria-checked")).toBe("true");
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "SAVE CHANGES (1)" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PATCH", path: "/presets/b1", body: { official: true } }]));
  });
  it("shows a sub-seller preset's SP- code, and only a shop preset has Use", async () => {
    show();
    await screen.findByRole("switch", { name: "Public / Official for Bot rates" });
    tab(/^Sub-seller/);
    expect(screen.getByTestId("code-s1").textContent).toBe("Code: SP-ABCDE23456");
    expect(screen.getByRole("button", { name: "Copy code of VIP" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use preset VIP" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    tab(/^User/);
    fireEvent.click(screen.getByRole("button", { name: "Use preset Sale" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use preset" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: "/presets/u1/apply", body: {} }]));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe('1 plan priced from "Sale"'));
  });
  it("a new preset starts from the shop's prices and saves the typed ones in the smallest unit", async () => {
    show();
    await screen.findByRole("switch", { name: "Public / Official for Bot rates" });
    tab(/^Reseller/);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: /NEW RESELLER PRESET/ }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /NEW RESELLER PRESET/ }));
    const price = await screen.findByLabelText<HTMLInputElement>("Price of Alpha 1 Day");
    expect(price.value).toBe("4");
    fireEvent.click(screen.getByRole("button", { name: "SAVE PRESET" }));
    expect(writes()).toEqual([]);                         // no name yet
    fireEvent.change(screen.getByLabelText("PRESET NAME"), { target: { value: " Festival " } });
    fireEvent.change(price, { target: { value: "1.5" } });
    expect(screen.getByText(/1 price is below the original cost/)).toBeTruthy();
    fireEvent.change(price, { target: { value: "3.75" } });
    fireEvent.click(screen.getByRole("button", { name: "SAVE PRESET" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: "/presets", body: { kind: "reseller", name: "Festival", prices: [{ product: "Alpha", label: "1 Day", price: 375, reseller: 0 }] } }]));
  });
  it("says a redeploy is needed on an older server, and a manager gets no presets", async () => {
    mocks.api.mockResolvedValue({ ok: false, status: 404, error: "Endpoint not found" });
    const admin = "admin";
    render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={admin} icons={icons} titles={{}} go={vi.fn()}><AdminPresetsPage /></AdminProvider></QueryClientProvider>);
    expect(await screen.findByTestId("presets-old-server")).toBeTruthy();
    cleanup(); vi.clearAllMocks();
    show(<AdminPresetsPage />, "manager");
    expect(screen.getByText("Only the main admin can use presets.")).toBeTruthy();
    expect(mocks.api).not.toHaveBeenCalled();
  });
});

describe("Manage My Shop → Price presets: official presets", () => {
  const base = "/hosting/bots/b1";
  it("shows the admin's official preset and Use sets it after a confirm", async () => {
    answers[`${base}/ctl/presets`] = { max: 20, presets: [], official: [{ id: "o1", name: "Official rates", plans: 3 }, { id: "o2", name: "Other", plans: 0 }] };
    const used = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    show(<PricePresets base={base} unsaved={false} onUsed={used} />);
    const use = await screen.findByRole("button", { name: "Use official preset Official rates" });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use official preset Other" }).disabled).toBe(true);
    fireEvent.click(use);
    expect(writes()).toEqual([]);                         // nothing without a yes
    confirm.mockReturnValue(true);
    fireEvent.click(use);
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: `${base}/ctl/presets/official/o1/apply`, body: {} }]));
    await waitFor(() => expect(used).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status").textContent).toBe('1 plan priced from "Official rates" · 1 price raised to your cost · 1 plan not in your bot, skipped');
  });
  it("shows no official part on a server that sends none", async () => {
    answers[`${base}/ctl/presets`] = { max: 20, presets: [{ id: "ps1", name: "Mine", plans: 1 }] };
    show(<PricePresets base={base} unsaved={false} onUsed={vi.fn()} />);
    await screen.findByRole("button", { name: "Use preset Mine" });
    expect(screen.queryByTestId("official-presets")).toBeNull();
  });
});
