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

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); mocks.data = {}; });
const base = "/hosting/bots/b1";
const show = (plan: object) => {
  mocks.data = { [`${base}/ctl/products`]: { products: [{ pid: "p1", name: "Drip Client", emoji_id: "", disabled: false, maintenance: false, stock_out: false,
    plans: [{ id: "pl1", duration: "1 Day", price: 80, reseller_price: 70, visible: true, cost: 50, sold: 0, ...plan }] }] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Drip Client"));   // a product is opened first
};

describe("Bot products: Use default reseller price", () => {
  it("sets every default reseller price in one tap after the owner agrees", async () => {
    mocks.call.mockResolvedValue({ ok: true, plans: 1, changed: 1 });
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    show({ default_reseller: 60 });
    expect(screen.getByText(/default reseller ₹\s?60/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Use default reseller price/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/reseller-default`, { body: {} }));
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it("changes nothing when the owner says no", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    show({ default_reseller: 60 });
    fireEvent.click(screen.getByRole("button", { name: /Use default reseller price/ }));
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("offers no button when the shop set no default, or the server does not know it yet", () => {
    show({ default_reseller: 0 });
    expect(screen.queryByTestId("reseller-default")).toBeNull();
    cleanup();
    show({});
    expect(screen.queryByTestId("reseller-default")).toBeNull();
  });
});
