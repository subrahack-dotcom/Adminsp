import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; query?: Record<string, string>; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { PricingPage } from "@/components/admin/pricing";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const ROLE = "admin";
const pct = (value: number) => ({ kind: "pct", value });
const plan = (id: string, label: string, cost: number, user = Math.round(cost * 1.1)) => ({ id, label, cost_cents: cost, margins: null, prices: { user, reseller: Math.round(cost * 1.1), pro: Math.round(cost * 1.1), bot: null, bot_reseller: null } });
const product = (id: string, name: string, plans: ReturnType<typeof plan>[]) => ({ id, name, source: "upstream", active: true, disabled: false, awaiting_margin: false, margins: null, plans });
// Alpha VPN 7 Days costs $2.00; $1 = ₹25. `saved` is the shop after the bulk update: Alpha VPN 7 Days sells to a user at $3.00.
const shop = (saved: boolean) => [product("p1", "Alpha VPN", [plan("a7", "7 Days", 200, saved ? 300 : 220), plan("a30", "1 Month", 600)]), product("p2", "CapCut Pro", [plan("c7", "7 Days", 100)]), product("p3", "CapCut Team", [plan("t7", "7 Days", 5000)])];
const info = { default: { user: pct(10), reseller: pct(10), pro: pct(10), bot: pct(10), bot_reseller: pct(10) }, suggested: null, inrPerUsd: 25, plans: 4, products: 3, productMargins: 0, planMargins: 0, awaiting: 0, autoLoad: { on: false, lastRun: null, note: "" } };

const sent = (method: string, path?: string) => mocks.api.mock.calls.map(([s]) => s.data).filter((d) => d.method === method && (!path || d.path === path));
const picker = () => within(screen.getByTestId("bulk-product"));
const line = (n: number) => within(screen.getByTestId(`bulk-line-${n}`));

it("Bulk update: example, a role switched off, check with good, wrong and unclear lines, a pick, and saving only on Apply", async () => {
  let saved = false;
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "PUT") { saved = true; return { ok: true, json: JSON.stringify({ plans: 1, changed: 1, up: 1, down: 0, dry: false }) }; }
    if (data.path === "/margins") return { ok: true, json: JSON.stringify(info) };
    const q = (data.query?.["q"] ?? "").toLowerCase();
    const rows = shop(saved).filter((p) => p.name.toLowerCase().includes(q));
    return { ok: true, json: JSON.stringify({ data: rows, total: rows.length, page: 1, limit: Number(data.query?.["limit"] ?? 20) }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><PricingPage /></AdminProvider></QueryClientProvider>);
  await screen.findByTestId("price-Alpha VPN");
  const box = screen.getByLabelText<HTMLTextAreaElement>("Bulk price lines");

  // Lines that name their product are the second way; the example is written with a product and a plan of this shop.
  fireEvent.click(screen.getByRole("button", { name: "Many products" }));
  fireEvent.click(screen.getByRole("button", { name: "Format help" }));
  fireEvent.click(screen.getByRole("button", { name: "Put the example in the box" }));
  expect(box.value).toContain("Alpha VPN | 7 Days | user=250₹ | reseller=230₹ | pro=210₹");
  expect(box.value).toContain("default | user=+20%");

  fireEvent.change(box, { target: { value: "alpha | 7 | user=75₹ | bot=+40₹\nalpha | 7 | reseller=3\ncap | 7 | user=+5%" } });
  const chip = screen.getByRole("button", { name: "Bot user price" });
  fireEvent.click(chip);
  expect(chip.getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(screen.getByRole("button", { name: /Check prices/ }));
  await screen.findByTestId("bulk-line-1");
  // Line 1 is good: ₹75 for a plan that costs ₹50. Line 2 has no money sign. Line 3 fits two products.
  expect(line(1).getByText("Alpha VPN · 7 Days")).toBeTruthy();
  expect(line(1).getByText("$3.00 (₹75.00)")).toBeTruthy();
  expect(screen.getByTestId("bulk-line-1").textContent).not.toContain("Bot user price");
  expect(screen.getByTestId("bulk-line-2").textContent).toContain("$ or ₹");
  expect(line(3).getByRole("button", { name: "CapCut Pro" })).toBeTruthy();
  // A line that found its product has no search of its own.
  expect(line(1).queryByRole("button", { name: /Search|Change/ })).toBeNull();
  expect(screen.getByText(/1 change ready, 2 lines need a fix/)).toBeTruthy();
  expect(sent("PUT")).toEqual([]);

  // The search inside the line finds any product of the shop, also one the typed words do not fit.
  fireEvent.click(line(3).getByRole("button", { name: "Search products" }));
  fireEvent.change(line(3).getByLabelText("Search products for line 3"), { target: { value: "alpha" } });
  expect(line(3).getByRole("button", { name: "Alpha VPN" })).toBeTruthy();
  fireEvent.change(line(3).getByLabelText("Search products for line 3"), { target: { value: "team" } });
  // Offered twice now: among the first matches and as the search result. The search result is the last one.
  const found = line(3).getAllByRole("button", { name: "CapCut Team" });
  expect(found).toHaveLength(2);
  fireEvent.click(found[1]!);
  expect(line(3).getByText("CapCut Team · 7 Days")).toBeTruthy();
  expect(sent("PUT")).toEqual([]);

  const listAsks = () => sent("GET", "/margins/products").filter((d) => d.query?.["limit"] === "20").length;
  const before = listAsks();
  fireEvent.click(screen.getByRole("button", { name: /Apply 2 changes/ }));
  await screen.findByText("2 changes saved.");
  expect(sent("PUT").map((d) => [d.path, d.body])).toEqual([
    ["/margins/plans/a7", { margins: { user: { kind: "fixed", value: 1 } } }],
    ["/margins/plans/t7", { margins: { user: { kind: "pct", value: 5 } } }],
  ]);
  // The Pricing screen under it reads the products again, so the new price is there without a reload.
  expect(listAsks()).toBeGreaterThan(before);
  expect(await within(screen.getByTestId("price-Alpha VPN")).findByText("$3.00")).toBeTruthy();
  // Clear box empties the typed lines and the checked list.
  fireEvent.change(box, { target: { value: "alpha | 7 | user=75₹" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear box" }));
  expect(box.value).toBe("");
  expect(screen.queryByTestId("bulk-line-1")).toBeNull();
});

it("Bulk update for one product: the product is picked once, lines start with the plan, and only that product is read", async () => {
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "PUT") return { ok: true, json: JSON.stringify({ plans: 1, changed: 1, up: 1, down: 0, dry: false }) };
    if (data.path === "/margins") return { ok: true, json: JSON.stringify(info) };
    const q = (data.query?.["q"] ?? "").toLowerCase();
    const rows = shop(false).filter((p) => p.name.toLowerCase().includes(q));
    return { ok: true, json: JSON.stringify({ data: rows, total: rows.length, page: 1, limit: Number(data.query?.["limit"] ?? 20) }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><PricingPage /></AdminProvider></QueryClientProvider>);
  await screen.findByTestId("price-Alpha VPN");
  const box = screen.getByLabelText<HTMLTextAreaElement>("Bulk price lines");
  // One product is the way the section opens in.
  expect(screen.getByRole("button", { name: "One product" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(picker().getByLabelText("Product for all lines"), { target: { value: "cap" } });
  fireEvent.click(await picker().findByRole("button", { name: "CapCut Team" }));
  expect(picker().getByText("Plans: 7 Days")).toBeTruthy();

  // Typing after a check takes the checked list away instead of working it out again on every key.
  fireEvent.change(box, { target: { value: "7 | user=+5%" } });
  fireEvent.click(screen.getByRole("button", { name: /Check prices/ }));
  await screen.findByTestId("bulk-line-1");
  expect(line(1).getByText("CapCut Team · 7 Days")).toBeTruthy();
  fireEvent.change(box, { target: { value: "7 | user=+5%\nreseller=+2%" } });
  expect(screen.queryByTestId("bulk-line-1")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /Check prices/ }));
  await screen.findByTestId("bulk-line-2");
  expect(line(2).getByText("CapCut Team · all plans")).toBeTruthy();
  // No line has a product search, and the whole shop was never read: only this product, by its name.
  expect(screen.queryByRole("button", { name: "Search products" })).toBeNull();
  expect(sent("GET", "/margins/products").filter((d) => d.query?.["limit"] === "100").map((d) => d.query?.["q"])).toEqual(["CapCut Team", "CapCut Team"]);
  expect(sent("PUT")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /Apply 2 changes/ }));
  await screen.findByText("2 changes saved.");
  expect(sent("PUT").map((d) => [d.path, d.body])).toEqual([
    ["/margins/plans/t7", { margins: { user: { kind: "pct", value: 5 } } }],
    ["/margins/products/p3", { margins: { reseller: { kind: "pct", value: 2 } } }],
  ]);
});

it("Bulk update: a checked line can be removed; it leaves the box too and is not saved", async () => {
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "PUT") return { ok: true, json: JSON.stringify({ plans: 1, changed: 1, up: 1, down: 0, dry: false }) };
    if (data.path === "/margins") return { ok: true, json: JSON.stringify(info) };
    const q = (data.query?.["q"] ?? "").toLowerCase();
    const rows = shop(false).filter((p) => p.name.toLowerCase().includes(q));
    return { ok: true, json: JSON.stringify({ data: rows, total: rows.length, page: 1, limit: Number(data.query?.["limit"] ?? 20) }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><PricingPage /></AdminProvider></QueryClientProvider>);
  await screen.findByTestId("price-Alpha VPN");
  const box = screen.getByLabelText<HTMLTextAreaElement>("Bulk price lines");
  fireEvent.change(picker().getByLabelText("Product for all lines"), { target: { value: "alpha" } });
  fireEvent.click(await picker().findByRole("button", { name: "Alpha VPN" }));
  fireEvent.change(box, { target: { value: "7 | user=+5%\n# a note\n1m | user=+6%\nreseller=+2%" } });
  fireEvent.click(screen.getByRole("button", { name: /Check prices/ }));
  await screen.findByTestId("bulk-line-4");

  fireEvent.click(screen.getByRole("button", { name: "Remove line 3" }));
  // The line is gone from the list and from the box; the line after it moved up to its number.
  expect(box.value).toBe("7 | user=+5%\n# a note\nreseller=+2%");
  expect(screen.queryByTestId("bulk-line-4")).toBeNull();
  expect(line(3).getByText("Alpha VPN · all plans")).toBeTruthy();
  expect(line(1).getByText("Alpha VPN · 7 Days")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /Apply 2 changes/ }));
  await screen.findByText("2 changes saved.");
  expect(sent("PUT").map((d) => d.path)).toEqual(["/margins/plans/a7", "/margins/products/p1"]);
});
