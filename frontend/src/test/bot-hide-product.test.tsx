import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: vi.fn(), closeModal: vi.fn(), portal: false }),
  useAdminQuery: (path: string) => ({ data: mocks.data[path], error: null }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
import { ProductsTab } from "@/components/hosting/bot-catalog";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.data = {}; });
const base = "/hosting/bots/b1";
const product = (extra: object) => ({ pid: "p1", name: "Drip Client", emoji_id: "", disabled: false, maintenance: false, stock_out: false,
  plans: [{ id: "pl1", duration: "1 Day", price: 80, reseller_price: 60, visible: true, cost: 50, sold: 0 }], ...extra });
const show = (extra: object) => {
  mocks.data = { [`${base}/ctl/products`]: { products: [product(extra)] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Drip Client"));   // a product is opened first
};

describe("Bot products: Hide", () => {
  it("hides a product with one tap and sends no price", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ hidden: false });
    fireEvent.click(screen.getByRole("button", { name: /Hide/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/flags`, { body: { hidden: true } }));
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("a hidden product says so and the same button shows it again", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ hidden: true });
    expect(screen.getByText(/hidden from bot/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Hidden/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/flags`, { body: { hidden: false } }));
  });
  it("offers no Hide button when the server does not know it yet", () => {
    show({});
    expect(screen.queryByRole("button", { name: /Hid/ })).toBeNull();
    expect(screen.getByRole("button", { name: /In stock/ })).toBeTruthy();
  });
});

const withStock = (plan: object, top: object) => {
  mocks.data = { [`${base}/ctl/products`]: { ...top, products: [{ ...product({}), plans: [{ id: "pl1", duration: "1 Day", price: 80, reseller_price: 60, visible: true, cost: 50, sold: 0, ...plan }] }] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Drip Client"));   // a product is opened first
};
describe("Bot products: Your stock (owner's rule, 2026-12-21)", () => {
  it("every plan that delivers a key has a Your stock button with its count", () => {
    withStock({ stock: 3 }, { key_history: true });
    expect(screen.getByRole("button", { name: "Your stock for Drip Client 1 Day" }).textContent).toContain("Your stock · 3");
  });
  it("a plan with no key (Guild Glory) and an older server show no button", () => {
    withStock({}, { key_history: true });
    expect(screen.queryByRole("button", { name: /Your stock/ })).toBeNull();
    cleanup();
    withStock({ stock: 3 }, {});
    expect(screen.queryByRole("button", { name: /Your stock/ })).toBeNull();
  });
});


// Owner's rule (2026-12-27): products stay closed until tapped, and a search opens nothing.
describe("Bot products: closed until tapped", () => {
  it("a search narrows the list without opening a product; a tap opens and closes it", () => {
    mocks.data = { [`${base}/ctl/products`]: { products: [product({ hidden: false }), product({ pid: "p2", name: "Alpha VPN", plans: [{ id: "pl2", duration: "7 Days", price: 80, reseller_price: 60, visible: true, cost: 50, sold: 0 }] })] } };
    render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: /In stock/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search product or plan"), { target: { value: "drip" } });
    expect(screen.queryByText("Alpha VPN")).toBeNull();
    expect(screen.getByText("Drip Client")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /In stock/ })).toBeNull();
    fireEvent.click(screen.getByText("Drip Client"));
    expect(screen.getByRole("button", { name: /In stock/ })).toBeTruthy();
    fireEvent.click(screen.getByText("Drip Client"));
    expect(screen.queryByRole("button", { name: /In stock/ })).toBeNull();
  });
});
