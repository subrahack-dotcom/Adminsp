import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), closeModal: vi.fn() }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, closeModal: mocks.closeModal }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
import { ParentLoadBox } from "@/components/admin/parent-load";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const products = [
  { name: "Drip Client", plans: 3, loaded: true, off: false },
  { name: "Drip Lite", plans: 1, loaded: false, off: false },
  { name: "Windows Key", plans: 2, loaded: false, off: false },
];
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

describe("Admin: load products from the parent shop", () => {
  it("ticks nothing by itself and loads only the chosen products", async () => {
    const done = vi.fn();
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products } : { created: 2, updated: 0, total: 2 }));
    render(<ParentLoadBox onDone={done} />);
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.getByText("0 of 3 selected")).toBeTruthy();
    expect(screen.getByText(/already in your shop/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /LOAD/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box("Windows Key"));
    fireEvent.click(screen.getByRole("button", { name: "LOAD 1 PRODUCT" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/upstream/sync", { body: { names: ["Windows Key"] } });
    expect(mocks.toast).toHaveBeenCalledWith("1 product loaded · 2 new plans, 0 updated", "ok");
    expect(done).toHaveBeenCalled();
  });
  it("Select all takes the products the search shows", async () => {
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products } : { created: 0, updated: 4, total: 4 }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Search products to load"), { target: { value: "drip" } });
    fireEvent.click(box("Select all"));
    fireEvent.click(screen.getByRole("button", { name: "LOAD 2 PRODUCTS" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/upstream/sync", { body: { names: ["Drip Client", "Drip Lite"] } });
  });
  it("shows which loaded products cost more now and selects them in one press", async () => {
    const list = [
      { name: "Alpha", plans: 2, loaded: true, off: false, up: 0, down: 0, changes: [] },
      { name: "Zeta", plans: 1, loaded: true, off: false, up: 1, down: 0, changes: [{ label: "7 Days", from: 120, to: 150, what: "price" }] },
    ];
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products: list } : { created: 0, updated: 1, total: 1 }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Zeta")).toBeTruthy());
    // A line the server marks as a price says so: the shop's price now → the price after Load.
    expect(screen.getByText(/7 Days: price \$1\.20 → \$1\.50/)).toBeTruthy();
    // The product that costs more is listed first.
    expect(screen.getAllByRole("checkbox").map((b) => b.getAttribute("aria-label"))).toEqual(["Select all", "Zeta", "Alpha"]);
    fireEvent.click(screen.getByRole("button", { name: "SELECT PRICE INCREASED (1)" }));
    expect(box("Zeta").checked).toBe(true);
    expect(box("Alpha").checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "LOAD 1 PRODUCT" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/upstream/sync", { body: { names: ["Zeta"] } });
  });
  it("shows every supplier price of a product and sends the chosen price for each role with the Load", async () => {
    const fields = [{ id: "price_usd", unit: "usd" }, { id: "default_user_price", unit: "inr" }, { id: "default_reseller_price", unit: "inr" }];
    const prices = { "Windows Key": [{ label: "1 Day", values: { price_usd: 2, default_user_price: 180, default_reseller_price: 150.5 } }, { label: "7 Days", values: { price_usd: 9 } }] };
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products, fields, pick: { user: "default_user_price", pro: "gone_field" }, prices } : { created: 2, updated: 0, total: 2 }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Windows Key")).toBeTruthy());
    // Prices: hidden until asked for, then one line per plan in each price's own unit. Opening them does not tick the product.
    fireEvent.click(screen.getByRole("button", { name: "Show prices: Windows Key" }));
    expect(screen.getByText(/Price \(USD\) \$2\.00 · Default user price ₹180 · Default reseller price ₹150\.5/)).toBeTruthy();
    expect(screen.getByText(/Price \(USD\) \$9\.00/)).toBeTruthy();
    expect(box("Windows Key").checked).toBe(false);
    expect(screen.queryByRole("button", { name: "Show prices: Drip Lite" })).toBeNull();
    // The five roles start with the saved choice; a saved price the supplier no longer sends is dropped.
    fireEvent.click(screen.getByRole("button", { name: /Supplier prices \(1 chosen\)/ }));
    const role = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;
    expect(["User Price", "Reseller Price", "Pro Reseller Price", "Bot Default User Price", "Bot Default Reseller Price"].map((n) => role(n).value)).toEqual(["default_user_price", "", "", "", ""]);
    expect(screen.queryByTestId("price-pick-changed")).toBeNull();
    fireEvent.change(role("Reseller Price"), { target: { value: "default_reseller_price" } });
    fireEvent.change(role("Bot Default User Price"), { target: { value: "default_user_price" } });
    fireEvent.change(role("User Price"), { target: { value: "" } });
    expect(screen.getByTestId("price-pick-changed")).toBeTruthy();
    fireEvent.click(box("Windows Key"));
    fireEvent.click(screen.getByRole("button", { name: "LOAD 1 PRODUCT" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/upstream/sync", { body: { names: ["Windows Key"], pick: { reseller: "default_reseller_price", bot: "default_user_price" } } });
  });
  it("sends no price choice when the admin left it as saved, and hides the picker for a server without it", async () => {
    const fields = [{ id: "price_user", unit: "inr" }, { id: "price_pro_credit", unit: "credit" }];
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products, fields, pick: { user: "price_user" }, prices: {} } : { created: 0, updated: 1, total: 1 }));
    render(<ParentLoadBox base="/sources/banti" shop="Bantibhaiya Shop" onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Drip Lite")).toBeTruthy());
    fireEvent.click(box("Drip Lite"));
    fireEvent.click(screen.getByRole("button", { name: "LOAD 1 PRODUCT" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/banti/sync", { body: { names: ["Drip Lite"] } });
    cleanup();
    mocks.call.mockImplementation(async () => ({ products }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.queryByTestId("price-pick")).toBeNull();
  });
  it("names the supplier's original, not the shop price, in a change line", async () => {
    mocks.call.mockImplementation(async () => ({ products: [{ name: "Zeta", plans: 1, loaded: true, off: false, up: 1, down: 0, changes: [{ label: "7 Days", from: 120, to: 150, what: "original" }] }] }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText(/7 Days: original \$1\.20 → \$1\.50/)).toBeTruthy());
    expect(screen.getByTestId("price-risen").textContent).toMatch(/original at your last Load → the original now/);
  });
  it("shows which loaded products cost less now and selects them in one press", async () => {
    const list = [
      { name: "Alpha", plans: 2, loaded: true, off: false, up: 0, down: 0, changes: [] },
      { name: "Mid", plans: 1, loaded: true, off: false, up: 0, down: 1, changes: [{ label: "1 Day", from: 200, to: 150 }] },
      { name: "Zeta", plans: 1, loaded: true, off: false, up: 1, down: 0, changes: [{ label: "7 Days", from: 120, to: 150 }] },
    ];
    mocks.call.mockImplementation(async () => ({ products: list }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Mid")).toBeTruthy());
    expect(screen.getByText(/1 Day: cost \$2\.00 → \$1\.50/)).toBeTruthy();
    // An older server sends no "what": the line is a cost.
    expect(screen.getByText(/7 Days: cost \$1\.20 → \$1\.50/)).toBeTruthy();
    // Dearer first, then cheaper, then the unchanged ones.
    expect(screen.getAllByRole("checkbox").map((b) => b.getAttribute("aria-label"))).toEqual(["Select all", "Zeta", "Mid", "Alpha"]);
    // A red dot marks only the products whose supplier price changed.
    expect(screen.getAllByTestId("price-dot").map((d) => d.parentElement?.textContent)).toEqual(["🔴Zeta", "🔴Mid"]);
    fireEvent.click(screen.getByRole("button", { name: "SELECT PRICE DECREASED (1)" }));
    expect(box("Mid").checked).toBe(true);
    expect(box("Zeta").checked).toBe(false);
  });
  it("shows no price notice when the server sends no cost changes", async () => {
    mocks.call.mockImplementation(async () => ({ products }));
    render(<ParentLoadBox onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.queryByTestId("price-risen")).toBeNull();
    expect(screen.queryByTestId("price-fallen")).toBeNull();
  });
});
