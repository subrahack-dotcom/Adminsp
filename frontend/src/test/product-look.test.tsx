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
const LOOK = { max_name: 40, colors: ["none", "red", "green", "blue", "yellow"] };
const show = (product: object, top: object = { product_look: LOOK }) => {
  const p = { pid: "p1", name: "DRIP ALL", emoji_id: "", disabled: false, maintenance: false, stock_out: false,
    plans: [{ id: "pl1", duration: "1 Day", price: 80, reseller_price: 60, visible: true, cost: 50, sold: 0 }], ...product };
  mocks.data = { [`${base}/ctl/products`]: { ...top, products: [p] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
  fireEvent.click(screen.getByText(p.name));   // a product is opened first
};

describe("Bot products: the owner's own name and button color", () => {
  it("saves the typed name for this bot only, in one request that carries no price", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ shop_name: "DRIP ALL", color: "blue" });
    fireEvent.change(screen.getByLabelText("Name of DRIP ALL in your bot"), { target: { value: " Drip Nonroot " } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/look`, { body: { name: "Drip Nonroot" } }));
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("a renamed product shows the new name, still tells the shop's name, and an empty name puts the shop's name back", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ name: "Drip Nonroot", shop_name: "DRIP ALL", color: "blue" });
    expect(screen.getByText(/shop name DRIP ALL/)).toBeTruthy();
    const box = screen.getByLabelText<HTMLInputElement>("Name of DRIP ALL in your bot");
    expect(box.value).toBe("Drip Nonroot");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/look`, { body: { name: "" } }));
  });
  it("the button color is saved with one tap; the color already chosen sends nothing", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ shop_name: "DRIP ALL", color: "blue" });
    const colors = screen.getByRole("group", { name: "Button color of DRIP ALL" });
    expect(colors.querySelectorAll("button").length).toBe(5);
    expect(screen.getByRole("button", { name: /Blue/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Blue/ }));
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Green/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/look`, { body: { color: "green" } }));
  });
  it("an older server that does not know it shows neither box", () => {
    show({}, {});
    expect(screen.queryByTestId("product-look")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
  });
  it("one color for all products is saved from the top of the list, offers no red, and replaces the per-product choice", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ shop_name: "DRIP ALL", color: "blue" }, { product_look: { ...LOOK, all_colors: ["none", "blue", "green"], all_color: "" } });
    const colors = screen.getByRole("group", { name: "Color of all product buttons" });
    expect([...colors.querySelectorAll("button")].map((b) => b.textContent?.replace("✓", "").trim())).toEqual(["Default", "Green", "Blue"]);
    expect(screen.queryByRole("group", { name: "Button color of DRIP ALL" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Green/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/color`, { body: { color: "green" } }));
  });
});
