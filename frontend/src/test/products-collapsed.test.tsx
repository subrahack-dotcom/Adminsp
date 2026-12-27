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
