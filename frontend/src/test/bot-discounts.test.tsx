import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discountBadge, discountPreview, discountPrice, pickDiscount, readDiscount, salePriceLabel, type Discount } from "@/lib/bot-margins";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as unknown }));
vi.mock("@/components/admin/core", () => ({ useAdmin: () => ({ call: mocks.call, toast: mocks.toast, portal: true }), useAdminQuery: () => ({ data: mocks.data, error: null }) }));
import { EventDiscounts } from "@/components/hosting/bot-discounts";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });
const pct = { kind: "pct", value: 10 } as const, fixed = { kind: "fixed", value: 5 } as const;
const BASE = "/hosting/bots/b1", PATH = `${BASE}/ctl/discounts`;
// Costs ₹50, sells at ₹100; the second product costs ₹190 and sells at ₹200.
const products = [{ pid: "p1", name: "Alpha", plans: [{ price: 100, cost: 50 }] }, { pid: "p2", name: "Beta", plans: [{ price: 200, cost: 190 }] }];
const show = (data: unknown) => { mocks.data = data; mocks.call.mockResolvedValue({}); render(<QueryClientProvider client={new QueryClient()}><EventDiscounts base={BASE} products={products} /></QueryClientProvider>); };
const none = { all: null, products: [], discounted: 0, cut_short: 0 };

// The same sums and answers as server/test/bot-discounts.test.js: the website must show what the bot will charge.
describe("event discount sums (mirror of the server)", () => {
  it("takes a percentage or rupees off, stops at the cost, and never gives a plan away", () => {
    expect(discountPrice(10000, 5000, pct)).toEqual({ paise: 9000, off: 1000 });
    expect(discountPrice(10000, 5000, fixed)).toEqual({ paise: 9500, off: 500 });
    expect(discountPrice(10000, 5000, { kind: "fixed", value: 70 })).toEqual({ paise: 5000, off: 5000 });
    expect(discountPrice(10000, 9800, { kind: "pct", value: 50 })).toEqual({ paise: 9800, off: 200 });
    expect(discountPrice(5000, 5000, pct)).toEqual({ paise: 5000, off: 0 });
    expect(discountPrice(300, 0, fixed)).toEqual({ paise: 100, off: 200 });
    expect(discountPrice(50, 0, fixed)).toEqual({ paise: 50, off: 0 });
    expect(discountPrice(0, 0, pct)).toEqual({ paise: 0, off: 0 });
  });
  it("words the badge as the owner typed it, or as the rupees really taken off when the cost stopped it", () => {
    expect([discountBadge(pct, 10000, 1000), discountBadge(fixed, 10000, 500), discountBadge({ kind: "fixed", value: 2.5 }, 10000, 250)]).toEqual(["10% OFF", "₹5 OFF", "₹2.50 OFF"]);
    expect([discountBadge({ kind: "fixed", value: 70 }, 10000, 5000), discountBadge(pct, 5000, 0)]).toEqual(["₹50 OFF", ""]);
  });
  it("uses a product's own discount instead of the all-products one, only while it is on", () => {
    const all: Discount = { ...pct, label: "all", active: true }, own: Discount = { ...fixed, label: "own", active: true };
    expect([pickDiscount(all, own)?.label, pickDiscount(all, { ...own, active: false })?.label, pickDiscount(all, undefined)?.label, pickDiscount({ ...all, active: false }, undefined), pickDiscount(null, null)]).toEqual(["own", "all", "all", null, null]);
  });
  it("draws the price button like the bot does", () => {
    expect(salePriceLabel(10000, 9000, "10% OFF")).toBe("₹\u03361\u03360\u03360\u0336 ₹90 🔥 10% OFF");
    expect(salePriceLabel(10000, 9550, "₹4.50 OFF")).toBe("₹\u03361\u03360\u03360\u0336 ₹95.50 🔥 ₹4.50 OFF");
    expect(salePriceLabel(10000, 10000, "")).toBe("₹100.00");
  });
  it("refuses what the server refuses", () => {
    expect(readDiscount("pct", " 10 ", " Diwali ")).toEqual({ ok: true, discount: { kind: "pct", value: 10, label: "Diwali" } });
    for (const [kind, value, label] of [["pct", "100", ""], ["pct", "0", ""], ["fixed", "-5", ""], ["fixed", "1.234", ""], ["fixed", "abc", ""], ["pct", "", ""], ["pct", "10", "x".repeat(25)]] as const)
      expect(readDiscount(kind, value, label).ok).toBe(false);
  });
  it("counts the plans the cost stops short", () => {
    expect(discountPreview(products.flatMap((p) => p.plans), { kind: "fixed", value: 20 })).toEqual({ example: { was: 10000, now: 8000, badge: "₹20 OFF", short: false }, plans: 2, short: 1 });
  });
});

describe("Event discount card", () => {
  it("starts an all-products discount, showing the price button and the plans that stop at cost first", async () => {
    show(none);
    const box = within(screen.getByTestId("discount-all"));
    fireEvent.click(box.getByRole("button", { name: "Save All products discount" }));
    expect(mocks.toast).toHaveBeenCalledWith("Enter the percentage to take off, like 10", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(box.getByLabelText("All products discount amount"), { target: { value: "10" } });
    fireEvent.change(box.getByLabelText("All products event name"), { target: { value: "Diwali" } });
    expect(screen.getByTestId("preview-all").textContent).toContain("₹\u03361\u03360\u03360\u0336 ₹90 🔥 10% OFF");
    expect(screen.getByTestId("preview-all").textContent).toContain("1 of 2 plans stops at your cost");
    fireEvent.click(box.getByRole("button", { name: "Save All products discount" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${PATH}/all`, { body: { kind: "pct", value: 10, label: "Diwali", active: true } }));
  });
  it("saves rupees off, switches a saved discount off without losing it, and removes it after a confirm", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    show({ ...none, all: { kind: "pct", value: 10, label: "Diwali", active: true }, discounted: 2, cut_short: 1 });
    expect(screen.getByTestId("discount-now").textContent).toBe("2 plans are on discount now. 1 stops at your cost.");
    const box = within(screen.getByTestId("discount-all"));
    fireEvent.click(box.getByRole("switch", { name: "All products discount" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${PATH}/all`, { body: { kind: "pct", value: 10, label: "Diwali", active: false } }));
    await waitFor(() => expect(box.getByRole<HTMLButtonElement>("button", { name: "Save All products discount" }).disabled).toBe(false));
    fireEvent.click(box.getByRole("button", { name: "₹ off" }));
    fireEvent.change(box.getByLabelText("All products discount amount"), { target: { value: "5" } });
    fireEvent.click(box.getByRole("button", { name: "Save All products discount" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${PATH}/all`, { body: { kind: "fixed", value: 5, label: "Diwali", active: true } }));
    await waitFor(() => expect(box.getByRole<HTMLButtonElement>("button", { name: "Remove All products discount" }).disabled).toBe(false));
    fireEvent.click(box.getByRole("button", { name: "Remove All products discount" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${PATH}/all`));
  });
  it("adds a discount for one product and lists a saved one under the product's name", async () => {
    show({ ...none, products: [{ pid: "p2", name: "Beta", kind: "fixed", value: 5, label: "", active: false }] });
    expect(within(screen.getByTestId("discount-p2")).getByRole("switch", { name: "Beta discount" }).getAttribute("aria-checked")).toBe("false");
    const pick = screen.getByLabelText<HTMLSelectElement>("Product for its own discount");
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Add a discount for one product…", "Alpha"]);   // Beta already has one
    fireEvent.change(pick, { target: { value: "p1" } });
    const box = within(screen.getByTestId("discount-p1"));
    fireEvent.change(box.getByLabelText("Alpha discount amount"), { target: { value: "25" } });
    fireEvent.click(box.getByRole("button", { name: "Save Alpha discount" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${PATH}/p1`, { body: { kind: "pct", value: 25, label: "", active: true } }));
  });
  it("stays away on a server that has no discounts", () => {
    show(undefined);
    expect(screen.queryByTestId("event-discounts")).toBeNull();
  });
});
