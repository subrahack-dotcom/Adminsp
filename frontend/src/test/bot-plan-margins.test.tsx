import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boxForPrice, boxForTypedPrice, marginBox, planPrice, readBox } from "@/lib/bot-margins";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: vi.fn(), closeModal: vi.fn(), portal: false }),
  useAdminQuery: (path: string) => ({ data: mocks.data[path], error: null }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
import { ProductsTab } from "@/components/hosting/bot-catalog";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.data = {}; });
const base = "/hosting/bots/b1";
const show = (plan: object, product: object = {}) => {
  mocks.data = { [`${base}/ctl/products`]: { products: [{ pid: "p1", name: "Drip Client", emoji_id: "", disabled: false, maintenance: false, stock_out: false, ...product,
    plans: [{ id: "pl1", duration: "1 Day", price: 60, reseller_price: 55, visible: true, cost: 50, sold: 0, ...plan }] }] } };
  render(<QueryClientProvider client={new QueryClient()}><ProductsTab base={base} /></QueryClientProvider>);
};
const open = () => fireEvent.click(screen.getByText("Drip Client"));
const sells = () => screen.getAllByTestId("margin-price").map((e) => e.textContent?.replace(/\s/g, ""));

describe("Bot prices by margin", () => {
  it("a price is the cost + the margin in rupees", () => {
    expect(planPrice(50, { kind: "fixed", value: "5" })).toBe(55);
    expect(planPrice(50, { kind: "fixed", value: "0" })).toBe(50);
    expect(planPrice(50, { kind: "fixed", value: "" })).toBeNull();
  });
  it("a margin is never negative, and a price or a percentage margin is shown as the rupees above the cost", () => {
    expect(readBox({ kind: "fixed", value: "-1" })).toBe("bad");
    expect(readBox({ kind: "fixed", value: "" })).toBeNull();
    expect(marginBox({ kind: "fixed", value: 7 }, 57, 50).value).toBe("7");
    expect(marginBox({ kind: "pct", value: 20 }, 60, 50).value).toBe("10");
    expect(marginBox(undefined, 60, 50).value).toBe("10");
    expect(marginBox(null, 0, 50).value).toBe("");
    expect(boxForPrice(40, 50)).toEqual({ kind: "fixed", value: "0" });
  });
  it("an open product shows a rupee margin for User and Reseller with the price each gives, and saves the margins", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ margin: { kind: "fixed", value: 10 }, reseller_margin: { kind: "fixed", value: 5 } });
    // A closed product draws no boxes; opening it shows them.
    expect(screen.queryByLabelText("Drip Client 1 Day user margin")).toBeNull();
    open();
    expect(screen.queryByLabelText("Drip Client 1 Day user price")).toBeNull();
    expect(screen.queryByRole("button", { name: /margin type/ })).toBeNull();   // rupees only, no percentage
    const user = screen.getByLabelText("Drip Client 1 Day user margin");
    expect(user.getAttribute("value")).toBe("10");
    expect(screen.getByTestId("original-price").textContent).toBe("₹50");
    expect(sells()).toEqual(["Sellsat₹60", "Sellsat₹55"]);
    fireEvent.change(user, { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day reseller margin"), { target: { value: "4" } });
    expect(sells()).toEqual(["Sellsat₹70", "Sellsat₹54"]);
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { margin: { kind: "fixed", value: 20 }, reseller_margin: { kind: "fixed", value: 4 } } }));
  });
  it("after the cost fell the screen shows the real price and today's margin, and an unchanged box goes back as shown so the saved margin stays", async () => {
    // Saved at cost 40: price 60, margin 20 (reseller 50, margin 10). The cost is 30 now and the prices stayed.
    expect(marginBox({ kind: "fixed", value: 20 }, 60, 30).value).toBe("30");
    expect(marginBox({ kind: "pct", value: 50 }, 60, 30).value).toBe("30");
    expect(marginBox({ kind: "fixed", value: 20 }, 70, 50).value).toBe("20");   // cost 50: cost + the saved margin
    mocks.call.mockResolvedValue({ ok: true });
    show({ cost: 30, price: 60, reseller_price: 50, margin: { kind: "fixed", value: 20 }, reseller_margin: { kind: "fixed", value: 10 } });
    open();
    expect(screen.getByLabelText("Drip Client 1 Day user margin").getAttribute("value")).toBe("30");
    expect(screen.getByLabelText("Drip Client 1 Day reseller margin").getAttribute("value")).toBe("20");
    expect(sells()).toEqual(["Sellsat₹60", "Sellsat₹50"]);
    // Save without a change sends nothing at all.
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("No changes to save", "ok"));
    expect(mocks.call).not.toHaveBeenCalled();
    // Only the reseller box changed: the user box goes back as shown (30), which the server reads as "unchanged" (ownerSave).
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day reseller margin"), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { margin: { kind: "fixed", value: 30 }, reseller_margin: { kind: "fixed", value: 15 } } }));
  });
  it("a typed selling price becomes the margin: price - cost, and only the margin is saved", async () => {
    expect(boxForTypedPrice("65", 50)).toEqual({ kind: "fixed", value: "15" });
    expect(boxForTypedPrice("62.5", 50).value).toBe("12.5");
    expect(boxForTypedPrice("", 50).value).toBe("");
    expect(readBox(boxForTypedPrice("40", 50))).toBe("bad");   // below cost
    mocks.call.mockResolvedValue({ ok: true });
    show({ margin: { kind: "fixed", value: 10 }, reseller_margin: { kind: "fixed", value: 5 } });
    open();
    const price = screen.getByLabelText("Drip Client 1 Day user selling price"), margin = screen.getByLabelText("Drip Client 1 Day user margin");
    expect(price.getAttribute("value")).toBe("60");
    fireEvent.change(price, { target: { value: "75" } });
    expect(margin.getAttribute("value")).toBe("25");
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day reseller selling price"), { target: { value: "58" } });
    expect(screen.getByLabelText("Drip Client 1 Day reseller margin").getAttribute("value")).toBe("8");
    expect(sells()).toEqual(["Sellsat₹75", "Sellsat₹58"]);
    // Typing the margin fills the selling price in again.
    fireEvent.change(margin, { target: { value: "30" } });
    expect(price.getAttribute("value")).toBe("80");
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { margin: { kind: "fixed", value: 30 }, reseller_margin: { kind: "fixed", value: 8 } } }));
  });
  it("a selling price below the cost is not saved", () => {
    show({ margin: { kind: "fixed", value: 10 }, reseller_margin: { kind: "fixed", value: 5 } });
    open();
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day user selling price"), { target: { value: "45" } });
    expect(sells()[0]).toBe("Belowyourcost₹50");
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("an empty reseller margin is saved as none, and a wrong margin is not sent", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ margin: { kind: "fixed", value: 10 }, reseller_margin: { kind: "fixed", value: 5 } });
    open();
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day user margin"), { target: { value: "-3" } });
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day user margin"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day reseller margin"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { margin: { kind: "fixed", value: 20 }, reseller_margin: null } }));
  });
  it("a server that only knows prices still shows the margins, and a changed margin is saved as cost + margin", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({});
    open();
    const user = screen.getByLabelText("Drip Client 1 Day user margin");
    expect(user.getAttribute("value")).toBe("10");
    expect(screen.getByLabelText("Drip Client 1 Day reseller margin").getAttribute("value")).toBe("5");
    fireEvent.change(user, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: /Save margins/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { price: 70, reseller_price: 55 } }));
  });
  it("the owner's own product has no cost and takes a plain price", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ cost: 0, stock: 3 }, { own: true });
    open();
    fireEvent.change(screen.getByLabelText("Drip Client 1 Day user price"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: /Save prices/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/plans/pl1`, { body: { price: 90, reseller_price: 55 } }));
  });
  it("a product new from the shop carries a New tag and is counted as waiting", () => {
    show({ price: 0, reseller_price: 0, visible: false, margin: null, reseller_margin: null }, { hidden: true, fresh: true });
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByTestId("new-products").textContent).toContain("1 new product");
    open();
    expect(sells()).toEqual(["Notonsale", "Sameasuserprice"]);
  });
});
