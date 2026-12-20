import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OWN_LIMITS, addPlanProblem, keysProblem, planProblem, productProblem, tidyKeys, typedPrice } from "@/lib/own-stock";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), closeModal: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: mocks.openModal, closeModal: mocks.closeModal }),
  useAdminQuery: (path: string) => ({ data: mocks.data[path], error: null }),
}));
import { AddKeysBox, KeysBox, OwnStock } from "@/components/hosting/bot-own-stock";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); mocks.data = {}; });
const base = "/hosting/bots/b1";
const plan = { id: "pl1", label: "1 Month", price: 199, stock: 2, sold: 3 };
const product = { id: "p1", name: "Netflix", plans: [plan] };
const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe("own stock rules (same as the server's)", () => {
  it("takes one key per line, trimmed, without empty lines or repeats", () => {
    expect(tidyKeys(" KEY-1 \r\n\nKEY-2\nKEY-1\n  \n")).toEqual(["KEY-1", "KEY-2"]);
  });
  it("accepts up to 500 keys at once and refuses none, 501, or a key longer than 500 characters", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `K${i}`);
    expect(keysProblem([])).toBe("Paste at least one key, one per line");
    expect(keysProblem(many(500))).toBeNull();
    expect(keysProblem(many(501))).toBe("Add at most 500 keys at a time");
    expect(keysProblem(["x".repeat(500)])).toBeNull();
    expect(keysProblem(["x".repeat(501)])).toBe("A key can be at most 500 characters long");
    expect(OWN_LIMITS).toEqual({ products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 });
  });
  it("needs a plan name and a selling price above 0; the reseller price is optional", () => {
    expect(typedPrice("")).toBe(0);
    expect(typedPrice(" 79.5 ")).toBe(79.5);
    expect(planProblem("", "10", "")).toBe("Write a plan name, like 1 Day");
    expect(planProblem("1 Day", "", "")).toBe("Enter the selling price (₹), above 0");
    expect(planProblem("1 Day", "0", "")).toBe("Enter the selling price (₹), above 0");
    expect(planProblem("1 Day", "10000000", "")).toBe("A price can be at most ₹9999999");
    expect(planProblem("1 Day", "10", "-1")).toBe("The reseller price must be between 0 and ₹9999999");
    expect(planProblem("x".repeat(61), "10", "")).toBe("A plan name can be at most 60 characters long");
    expect(planProblem("1 Day", "10", "")).toBeNull();
    expect(planProblem("1 Day", "10", "8")).toBeNull();
  });
  it("refuses a second product or plan with the same name, and more than the allowed number", () => {
    expect(productProblem(" netflix ", "1 Day", "10", "", [product])).toBe("You already have a product with this name");
    expect(productProblem("Prime", "1 Day", "10", "", [product])).toBeNull();
    expect(productProblem("Prime", "1 Day", "10", "", Array.from({ length: 50 }, (_, i) => ({ id: `${i}`, name: `P${i}`, plans: [] })))).toBe("You can have at most 50 products of your own");
    expect(addPlanProblem(product, "1 MONTH", "10", "")).toBe("This product already has a plan with this name");
    expect(addPlanProblem({ ...product, plans: Array.from({ length: 20 }, (_, i) => ({ ...plan, id: `${i}`, label: `L${i}` })) }, "New", "10", "")).toBe("A product can have at most 20 plans");
    expect(addPlanProblem(product, "7 Days", "49", "40")).toBeNull();
  });
});

describe("Manage My Shop → Products → My own products", () => {
  it("shows each plan's stock and sold count, and adds a product with its first plan and price", async () => {
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [{ ...product, plans: [plan, { id: "pl2", label: "1 Year", price: 999, stock: 0, sold: 0 }] }] };
    mocks.call.mockResolvedValue({ id: "p2" });
    show(<OwnStock base={base} />);
    expect(screen.getByText("2 IN STOCK")).toBeTruthy();
    expect(screen.getByText("OUT OF STOCK")).toBeTruthy();
    expect(screen.getByText("2 plans · 2 keys in stock")).toBeTruthy();
    expect(screen.getByText(/sold 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /ADD PRODUCT/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Write a product name, like Drop Client", "bad");
    fireEvent.change(screen.getByLabelText("Own product name"), { target: { value: " Prime Video " } });
    fireEvent.change(screen.getByLabelText("First plan name"), { target: { value: "1 Month" } });
    fireEvent.click(screen.getByRole("button", { name: /ADD PRODUCT/ }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Enter the selling price (₹), above 0", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("First plan user price"), { target: { value: "149" } });
    fireEvent.click(screen.getByRole("button", { name: /ADD PRODUCT/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own`, { body: { name: "Prime Video", label: "1 Month", price: 149, reseller_price: 0 } });
  });
  it("adds a plan with its own prices, and deletes a plan or the whole product only after a confirm", async () => {
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [product] };
    mocks.call.mockResolvedValue({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    show(<OwnStock base={base} />);
    fireEvent.change(screen.getByLabelText("New plan name for Netflix"), { target: { value: "7 Days" } });
    fireEvent.change(screen.getByLabelText("New plan user price for Netflix"), { target: { value: "59" } });
    fireEvent.change(screen.getByLabelText("New plan reseller price for Netflix"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Add plan" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/p1/plans`, { body: { label: "7 Days", price: 59, reseller_price: 50 } }));
    fireEvent.click(screen.getByRole("button", { name: "Delete plan Netflix — 1 Month" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete product" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(mocks.call).toHaveBeenCalledTimes(1);   // nothing deleted without a yes
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete plan Netflix — 1 Month" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1`));
    fireEvent.click(screen.getByRole("button", { name: "Delete product" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/p1`));
  });
  it("hides an own product with one tap, shows it again with the same button, and offers no button on an older server", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [{ ...product, hidden: false }] };
    show(<OwnStock base={base} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide Netflix" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/flags`, { body: { hidden: true } }));
    cleanup();
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [{ ...product, hidden: true }] };
    show(<OwnStock base={base} />);
    expect(screen.getByText(/hidden from bot/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show Netflix" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/products/p1/flags`, { body: { hidden: false } }));
    cleanup();
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [product] };
    show(<OwnStock base={base} />);
    expect(screen.queryByRole("button", { name: /Hide Netflix|Show Netflix/ })).toBeNull();
  });
  it("uploads pasted keys one per line, refusing an empty box and more than 500 at once", async () => {
    mocks.call.mockResolvedValue({ added: 2, skipped: 1, stock: 4 });
    show(<AddKeysBox base={base} product={product} plan={plan} limits={OWN_LIMITS} />);
    fireEvent.click(screen.getByRole("button", { name: "Add keys" }));
    expect(mocks.toast).toHaveBeenCalledWith("Paste at least one key, one per line", "bad");
    const box = screen.getByLabelText("Keys, one per line");
    fireEvent.change(box, { target: { value: Array.from({ length: 501 }, (_, i) => `K${i}`).join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "Add keys" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Add at most 500 keys at a time", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "KEY-A\n\n KEY-B \nKEY-A\nKEY-C" } });
    expect(screen.getByText(/^3 keys/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/plans/pl1/keys`, { body: { keys: ["KEY-A", "KEY-B", "KEY-C"] } }));
    await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith("2 keys added · 1 already in stock, skipped · 4 in stock now", "ok"));
    expect(mocks.closeModal).toHaveBeenCalled();
  });
  it("lists the unsold keys and deletes one, or all of them after a confirm", async () => {
    mocks.data[`${base}/ctl/own/plans/pl1/keys`] = { keys: [{ id: "11", key: "KEY-A" }, { id: "12", key: "KEY-B" }] };
    mocks.call.mockResolvedValue({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    show(<KeysBox base={base} product={product} plan={plan} />);
    expect(screen.getByText("KEY-A")).toBeTruthy();
    expect(screen.getByText("KEY-B")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete key KEY-B" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/keys/12`));
    fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/keys`, { query: { all: "yes" } }));
  });
});
