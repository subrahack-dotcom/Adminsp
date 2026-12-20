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
