import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; query?: Record<string, string> } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { ProductsPage } from "@/components/admin/products";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const product = (id: string, name: string) => ({ id, name, badge: "", source: "upstream", source_ref: "", active: true, reset_enabled: false,
  plans: [{ id: `${id}-7`, label: "7 Days", cost_cents: "200", price_cents: "220", reseller_price_cents: "210", pro_price_cents: "205", source_plan_id: "", stock: "0" }] });
const ROLE = "admin";
const capcut = () => within(screen.getByTestId("product-CapCut Pro"));
const shop = [product("p1", "Alpha VPN"), product("p2", "CapCut Pro")];

// Owner's rule (2026-12-27): products stay closed until tapped, and a search opens nothing.
it("Products: every product is closed, a tap opens only that one, and a search opens none", async () => {
  mocks.api.mockImplementation(async ({ data }) => {
    const q = (data.query?.["q"] ?? data.query?.["search"] ?? "").toLowerCase();
    const rows = shop.filter((p) => p.name.toLowerCase().includes(q));
    return { ok: true, json: JSON.stringify({ data: rows, total: rows.length, page: 1, limit: 20 }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><ProductsPage /></AdminProvider></QueryClientProvider>);
  const alpha = within(await screen.findByTestId("product-Alpha VPN"));
  expect(screen.queryByText("7 Days")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();

  fireEvent.click(alpha.getByRole("button", { name: /Alpha VPN/ }));
  expect(alpha.getByText("7 Days")).toBeTruthy();
  expect(alpha.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(capcut().queryByText("7 Days")).toBeNull();

  fireEvent.click(alpha.getByRole("button", { name: /Alpha VPN/ }));
  expect(screen.queryByText("7 Days")).toBeNull();

  fireEvent.change(screen.getByLabelText("Search products"), { target: { value: "cap" } });
  await waitFor(() => expect(screen.queryByTestId("product-Alpha VPN")).toBeNull());
  await screen.findByTestId("product-CapCut Pro");
  expect(capcut().getByRole("button", { name: /CapCut Pro/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("7 Days")).toBeNull();
});

// Owner's rule (2026-12-29): the main admin keeps keys of their own on a supplier product too ("Your stock"); they are sold before the API is asked.
it("Products: a supplier plan has a Your stock button that opens the keys box; a Guild ID plan has none", async () => {
  const withStock = { ...product("p3", "Drip Client"), plans: [
    { id: "p3-1", label: "1 Day", cost_cents: "200", price_cents: "220", reseller_price_cents: "210", pro_price_cents: "205", source_plan_id: "62", stock: "3" },
    { id: "p3-g", label: "Guild Launch", cost_cents: "200", price_cents: "220", reseller_price_cents: "210", pro_price_cents: "205", source_plan_id: "63", stock: "0", needs_guild_id: true }] };
  const sent: Sent["data"][] = [];
  mocks.api.mockImplementation(async ({ data }) => {
    sent.push(data);
    if (data.path === "/stock") return { ok: true, json: JSON.stringify({ data: [{ id: "k1", key_text: "LOCAL-KEY-1" }], total: 3, page: 1, limit: 20 }) };
    return { ok: true, json: JSON.stringify({ data: [withStock], total: 1, page: 1, limit: 20 }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><ProductsPage /></AdminProvider></QueryClientProvider>);
  const card = within(await screen.findByTestId("product-Drip Client"));
  fireEvent.click(card.getByRole("button", { name: /Drip Client/ }));
  expect(card.getByRole("button", { name: "Your stock for 1 Day" }).textContent).toBe("Your stock · 3");
  expect(card.queryByRole("button", { name: "Your stock for Guild Launch" })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Your stock for 1 Day" }));
  expect(await screen.findByText("LOCAL-KEY-1")).toBeTruthy();
  expect(screen.getByText(/sold first\. When none is left, the key comes from the supplier's API/)).toBeTruthy();
  expect(sent.some((d) => d.path === "/stock" && d.query?.["planId"] === "p3-1")).toBe(true);
});
