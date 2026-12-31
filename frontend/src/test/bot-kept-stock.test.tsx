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
const day = { id: "pl1", duration: "1 Day", price: 30, reseller_price: 0, visible: true, cost: 25, sold: 0, stock: 0, margin: { kind: "fixed", value: 5 }, reseller_margin: null };
const show = (product: object, top: object = { own_plans: true, key_history: true }) => {
  const p = { pid: "p1", name: "XYZ", emoji_id: "", disabled: false, maintenance: false, stock_out: false, plans: [day], ...product };
  mocks.data = { [`${base}/ctl/products`]: { ...top, products: [p] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
  fireEvent.click(screen.getByText("XYZ"));
};

describe("Own stock survives the main shop (owner's rule, 2026-12-30)", () => {
  it("adds the owner's own plan to a shop product at a plain price, and refuses a name the product has", async () => {
    mocks.call.mockResolvedValue({ id: "x" });
    show({});
    fireEvent.change(screen.getByLabelText("Own plan name for XYZ"), { target: { value: "1 DAY" } });
    fireEvent.change(screen.getByLabelText("Own plan user price for XYZ"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Add plan" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("This product already has a plan with this name", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Own plan name for XYZ"), { target: { value: " 3 Days " } });
    fireEvent.click(screen.getByRole("button", { name: "Add plan" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/plans`, { body: { label: "3 Days", price: 50, reseller_price: 0 } }));
  });
  it("a plan that left the shop takes a plain price, and is removed only after a yes", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ own: true, left: true, plans: [{ id: "pl7", duration: "7 Days", price: 70, reseller_price: 60, visible: true, cost: 0, sold: 1, stock: 2, own: true, left: true }] });
    fireEvent.change(screen.getByLabelText("XYZ 7 Days user price"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: /Save prices/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl7`, { body: { price: 90, reseller_price: 60 } }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove plan XYZ 7 Days" }));
    expect(confirm.mock.calls[0]?.[0]).toContain("2 unsold keys will be deleted too");
    expect(mocks.call).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove plan XYZ 7 Days" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Remove plan XYZ 7 Days" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl7`));
  });
  it("an older server gets no form it does not understand", () => {
    show({}, { key_history: true });
    expect(screen.queryByTestId("own-plan-form")).toBeNull();
  });
});
