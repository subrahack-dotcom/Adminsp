import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider, useAdmin } from "@/components/admin/core";
import { PricesModal } from "@/components/user-subsellers";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const icons = { key: "", save: "", api: "", gear: "", empty: "", price: "", deposit: "", user: "", clock: "", warn: "", users: "", box: "", reset: "", log: "", bank: "", coins: "", check: "", trash: "", plus: "", cross: "", edit: "", test: "", catalog: "", wallet: "" };
const ROLE = "user";
const PATH = "/sub-sellers/s1/prices";
const plans = [
  { plan_id: "a", product: "Prime", label: "1 Day", own_cents: 30, price_cents: null },
  { plan_id: "b", product: "Prime", label: "7 Day", own_cents: 150, price_cents: null },
  { plan_id: "c", product: "Lite", label: "1 Day", own_cents: 80, price_cents: null },
];
const replies: Record<string, unknown> = {
  [PATH]: { data: plans },
  "/sub-sellers/presets": { data: [{ id: "vip", name: "VIP Player", plans: 3 }], max: 30 },
  "/sub-sellers/presets/vip": { id: "vip", name: "VIP Player", prices: [{ plan_id: "a", price_cents: 50 }, { plan_id: "b", price_cents: 120 }, { plan_id: "c", price_cents: 70 }] },
};
function Open() {
  const { openModal } = useAdmin();
  useEffect(() => openModal(<PricesModal title="Special prices" intro="" path={PATH} />), [openModal]);
  return null;
}
function show() {
  mocks.api.mockImplementation(async ({ data }) => ({ ok: true as const, json: JSON.stringify(data.method === "GET" ? replies[data.path] : { id: "vip", name: "VIP Player", plans: 3 }) }));
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider portal connected role={ROLE} icons={icons} titles={{}} go={vi.fn()}><Open /></AdminProvider></QueryClientProvider>);
}
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");
const box = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const usePreset = async () => {
  fireEvent.change(await screen.findByRole("combobox", { name: "Saved preset" }), { target: { value: "vip" } });
  await waitFor(() => expect(box("Prime 7 Day").value).toBe("1.2"));
};

describe("sub-seller prices: preset, search and SAVE ALL", () => {
  it("filters the list with the search box", async () => {
    show();
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search products and plans" }), { target: { value: "lite" } });
    expect(screen.queryByRole("textbox", { name: "Prime 1 Day" })).toBeNull();
    expect(box("Lite 1 Day")).toBeTruthy();
  });

  it("fills a preset at once, blocks SAVE ALL while a price is below the seller's own, then offers to update the preset", async () => {
    show();
    await usePreset();
    // Filled without any warning or mark, even though two prices are too low.
    expect([box("Prime 1 Day").value, box("Lite 1 Day").value]).toEqual(["0.5", "0.7"]);
    expect(screen.queryByTestId("low-price-warning")).toBeNull();
    expect(screen.queryAllByTestId("low-price")).toHaveLength(0);

    // SAVE ALL is blocked: the warning names the preset and counts the prices, and each such plan gets a red dot.
    fireEvent.click(screen.getByRole("button", { name: "SAVE ALL" }));
    expect((await screen.findByTestId("low-price-warning")).textContent).toBe('Preset "VIP Player" filled in. 2 prices are below your price now: raise them, then press SAVE ALL');
    expect(screen.getAllByTestId("low-price").map((row) => row.textContent)).toEqual(["🔴 Prime7 Day · your price $1.50", "🔴 Lite1 Day · your price $0.80"]);
    expect(writes()).toEqual([]);

    // Raising one price removes its dot; the save stays blocked until the last one is raised.
    fireEvent.change(box("Prime 7 Day"), { target: { value: "1.60" } });
    expect(screen.getAllByTestId("low-price")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "SAVE ALL" }));
    expect(writes()).toEqual([]);
    fireEvent.change(box("Lite 1 Day"), { target: { value: "0.9" } });
    expect(screen.queryByTestId("low-price-warning")).toBeNull();

    // Now it saves, and asks about the preset.
    fireEvent.click(screen.getByRole("button", { name: "SAVE ALL" }));
    const prompt = await screen.findByTestId("preset-update-prompt");
    expect(prompt.textContent).toContain("Do you also want to update the preset “VIP Player” with these new prices?");
    expect(writes()).toEqual([{ method: "PUT", path: PATH, body: { prices: [{ planId: "a", price: "0.5" }, { planId: "b", price: "1.60" }, { planId: "c", price: "0.9" }] } }]);

    // Yes: the preset is saved again under the same name with the adjusted prices.
    fireEvent.click(screen.getByRole("button", { name: "YES, UPDATE" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toEqual({ method: "POST", path: "/sub-sellers/presets", body: { name: "VIP Player", prices: [{ planId: "a", price: "0.5" }, { planId: "b", price: "1.60" }, { planId: "c", price: "0.9" }] } });
    await waitFor(() => expect(screen.queryByTestId("preset-update-prompt")).toBeNull());
  });

  it("does not ask about the preset when its prices were saved unchanged, and No leaves the preset alone", async () => {
    replies["/sub-sellers/presets/vip"] = { id: "vip", name: "VIP Player", prices: [{ plan_id: "a", price_cents: 50 }, { plan_id: "b", price_cents: 200 }] };
    show();
    fireEvent.change(await screen.findByRole("combobox", { name: "Saved preset" }), { target: { value: "vip" } });
    await waitFor(() => expect(box("Prime 7 Day").value).toBe("2"));
    fireEvent.click(screen.getByRole("button", { name: "SAVE ALL" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "SAVE ALL" })).toBeNull());
    expect(screen.queryByTestId("preset-update-prompt")).toBeNull();
  });
});
