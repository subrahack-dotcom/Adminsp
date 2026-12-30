import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OWN_LIMITS, addPlanProblem, buyerText, keysProblem, parsePlanLines, planProblem, productProblem, rawKeys, repeatCount, tidyKeys, typedPrice, withoutDuplicates } from "@/lib/own-stock";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), closeModal: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: mocks.openModal, closeModal: mocks.closeModal }),
  useAdminQuery: (path: string) => ({ data: mocks.data[path], error: null }),
  Pager: ({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (page: number) => void }) => (total > limit ? <button onClick={() => onPage(page + 1)}>Next page</button> : null),
  Toggle: ({ on, onChange, label }: { on: boolean; onChange: (next: boolean) => void; label: string }) => <button role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />,
}));
import { AddKeysBox, BulkPlansBox, KeysBox, MoveKeysBox, OwnStock, StockKeys, YourStockBox } from "@/components/hosting/bot-own-stock";
import { PricePresets } from "@/components/hosting/bot-price-presets";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); mocks.data = {}; });
const base = "/hosting/bots/b1";
const plan = { id: "pl1", label: "1 Month", price: 199, stock: 2, sold: 3 };
const product = { id: "p1", name: "Netflix", plans: [plan] };
const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const many = (n: number) => Array.from({ length: n }, (_, i) => `K${i}`);
describe("own stock rules (same as the server's)", () => {
  it("takes one key per line, trimmed, without empty lines or repeats", () => {
    expect(tidyKeys(" KEY-1 \r\n\nKEY-2\nKEY-1\n  \n")).toEqual(["KEY-1", "KEY-2"]);
  });
  it("accepts up to 500 keys at once and refuses none, 501, or a key longer than 500 characters", () => {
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
    expect(screen.getByText("2 in stock")).toBeTruthy();
    expect(screen.getByText("Out of stock")).toBeTruthy();
    expect(screen.getByText("2 plans · 2 keys in stock")).toBeTruthy();
    expect(screen.getByText(/sold 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add product/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Write a product name, like Drop Client", "bad");
    fireEvent.change(screen.getByLabelText("Own product name"), { target: { value: " Prime Video " } });
    fireEvent.change(screen.getByLabelText("First plan name"), { target: { value: "1 Month" } });
    fireEvent.click(screen.getByRole("button", { name: /Add product/ }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Enter the selling price (₹), above 0", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("First plan user price"), { target: { value: "149" } });
    fireEvent.click(screen.getByRole("button", { name: /Add product/ }));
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
  it("shows saved keys whose plan left the bot, and moves them to the plan with the same names or the one picked", async () => {
    const stray = { id: "old1", product: "Drip Client", label: "7 Days", stock: 3 };
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [], stray: [stray] };
    mocks.data[`${base}/ctl/products`] = { products: [{ pid: "p1", name: "My Drip", shop_name: "Drip Client", plans: [{ id: "a", duration: "1 Day", stock: 0 }, { id: "b", duration: "7 days", stock: 0 }] }, { pid: "g", name: "Glory", plans: [{ id: "c", duration: "1 Day" }] }] };
    mocks.call.mockResolvedValue({ moved: 3 });
    show(<OwnStock base={base} />);
    expect(screen.getByText("3 saved")).toBeTruthy();
    cleanup();
    show(<MoveKeysBox base={base} from={stray} />);
    expect(screen.queryByRole("option", { name: /Glory/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenLastCalledWith("POST", `${base}/ctl/own/plans/old1/move`, { body: { to: "b" } }));
    cleanup();
    show(<MoveKeysBox base={base} from={{ ...stray, label: "" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Move keys" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Choose the plan these keys are for", "bad");
    fireEvent.change(screen.getByLabelText("Move keys to"), { target: { value: "a" } });
    fireEvent.click(screen.getByRole("button", { name: "Move keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenLastCalledWith("POST", `${base}/ctl/own/plans/old1/move`, { body: { to: "a" } }));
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

describe("Duplicate alert, many plans at once and price presets (owner's rules, 2026-12-20)", () => {
  it("keeps repeats for the alert, counts them, and removes only what the server named", () => {
    expect(rawKeys(" A \n\na\nB\nA")).toEqual(["A", "a", "B", "A"]);
    expect(repeatCount(["A", "a", "B", "A"])).toBe(2);
    expect(withoutDuplicates("A\na\nB\nC\nc", [{ key: "A", kind: "list", where: "" }, { key: "b", kind: "stock", where: "" }])).toBe("A\nC");
  });
  it("with the alert on, duplicates stop the upload, are listed where they are, and one tap takes them out of the list", async () => {
    mocks.call.mockResolvedValueOnce({ added: 0, skipped: 0, stock: 2, duplicates: [{ key: "KEY-A", kind: "stock", where: "Already in Netflix — 1 Month (sold)" }, { key: "KEY-B", kind: "list", where: "Typed 2 times in this list" }] });
    show(<AddKeysBox base={base} product={product} plan={plan} limits={OWN_LIMITS} dupAlert={true} />);
    const box = screen.getByLabelText<HTMLTextAreaElement>("Keys, one per line");
    fireEvent.change(box, { target: { value: "KEY-A\nKEY-B\nkey-b\nKEY-C" } });
    expect(screen.getByTestId("repeat-note").textContent).toContain("1 line in this list repeats another line");
    fireEvent.click(screen.getByRole("button", { name: "Add keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/plans/pl1/keys`, { body: { keys: ["KEY-A", "KEY-B", "key-b", "KEY-C"], dup_alert: true } }));
    await waitFor(() => expect(screen.getByTestId("duplicates").textContent).toContain("2 duplicate keys · nothing was added"));
    expect(screen.getByText("Already in Netflix — 1 Month (sold)")).toBeTruthy();
    expect(mocks.toast).toHaveBeenLastCalledWith("2 duplicate keys found. Nothing was added. Remove them and add again.", "bad");
    expect(mocks.closeModal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove duplicates from my list" }));
    expect(box.value).toBe("KEY-B\nKEY-C");
    expect(screen.queryByTestId("duplicates")).toBeNull();
  });
  it("with the alert switched off, every typed line is sent as it is; an older server gets no switch", async () => {
    mocks.call.mockResolvedValue({ added: 3, skipped: 0, stock: 5 });
    show(<AddKeysBox base={base} product={product} plan={plan} limits={OWN_LIMITS} dupAlert={true} />);
    fireEvent.click(screen.getByRole("switch", { name: "Duplicate alert" }));
    fireEvent.change(screen.getByLabelText("Keys, one per line"), { target: { value: "K1\nK1\nK2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/plans/pl1/keys`, { body: { keys: ["K1", "K1", "K2"], dup_alert: false } }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    cleanup();
    show(<AddKeysBox base={base} product={product} plan={plan} limits={OWN_LIMITS} />);
    expect(screen.queryByRole("switch", { name: "Duplicate alert" })).toBeNull();
  });
  it("reads many plans, one per line, and says which line is wrong", () => {
    expect(parsePlanLines("1 Day - 100 | 80\n\n7 Days - 500\nPro-Max: 99.5 | 90", product)).toEqual({ problem: null, plans: [
      { label: "1 Day", price: 100, reseller_price: 80 }, { label: "7 Days", price: 500, reseller_price: 0 }, { label: "Pro-Max", price: 99.5, reseller_price: 90 }] });
    expect(parsePlanLines("", product).problem).toBe("Write at least one plan, like 7 Days - 500 | 400");
    expect(parsePlanLines("1 Day - 100\n7 Days", product).problem).toBe("Line 2: write it like 7 Days - 500 | 400 (name - user price | reseller price)");
    expect(parsePlanLines("1 Day - 0", product).problem).toBe("Line 1: Enter the selling price (₹), above 0");
    expect(parsePlanLines("1 Day - 10\n1 day - 20", product).problem).toBe('Line 2: "1 day" is in your list twice');
    expect(parsePlanLines("1 month - 10", product).problem).toBe('Line 1: this product already has a plan named "1 month"');
    expect(parsePlanLines(Array.from({ length: 20 }, (_, i) => `P${i} - 5`).join("\n"), product).problem).toBe("A product can have at most 20 plans (it has 1 now)");
  });
  it("adds many plans in one request, and offers the button only when the server knows it", async () => {
    mocks.call.mockResolvedValue({ added: 2 });
    show(<BulkPlansBox base={base} product={product} limits={OWN_LIMITS} />);
    fireEvent.click(screen.getByRole("button", { name: "Add plans" }));
    expect(mocks.toast).toHaveBeenCalledWith("Write at least one plan, like 7 Days - 500 | 400", "bad");
    fireEvent.change(screen.getByLabelText("Plans, one per line"), { target: { value: "7 Days - 500 | 400\n30 Days - 1500" } });
    expect(screen.getByTestId("bulk-preview").textContent).toContain("7 Days");
    fireEvent.click(screen.getByRole("button", { name: "Add plans" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/p1/plans/bulk`, { body: { plans: [{ label: "7 Days", price: 500, reseller_price: 400 }, { label: "30 Days", price: 1500, reseller_price: 0 }] } }));
    cleanup();
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [product] };
    show(<OwnStock base={base} />);
    expect(screen.queryByRole("button", { name: "Add many plans to Netflix" })).toBeNull();
    cleanup();
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, bulk: true, dup_alert: true, products: [product] };
    show(<OwnStock base={base} />);
    expect(screen.getByRole("button", { name: "Add many plans to Netflix" })).toBeTruthy();
  });
  it("saves the bot's prices as a preset only when nothing is unsaved, uses one after a confirm, and stays away on an older server", async () => {
    const used = vi.fn();
    show(<PricePresets base={base} unsaved={false} onUsed={used} />);
    expect(screen.queryByTestId("price-presets")).toBeNull();
    cleanup();
    mocks.data[`${base}/ctl/presets`] = { max: 20, presets: [{ id: "ps1", name: "Normal rates", plans: 4 }] };
    mocks.call.mockResolvedValue({ plans: 4, set: 3, missing: 1 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    show(<PricePresets base={base} unsaved={true} onUsed={used} />);
    fireEvent.click(screen.getByRole("button", { name: "Save current prices" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Give the preset a name, like VIP Rates", "bad");
    fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: " Sale " } });
    fireEvent.click(screen.getByRole("button", { name: "Save current prices" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("You typed prices that are not saved yet. Press Save prices first, then save the preset.", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    cleanup();
    show(<PricePresets base={base} unsaved={false} onUsed={used} />);
    fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: " Sale " } });
    fireEvent.click(screen.getByRole("button", { name: "Save current prices" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/presets`, { body: { name: "Sale" } }));
    fireEvent.click(screen.getByRole("button", { name: "Use preset Normal rates" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/presets/ps1/apply`, { body: {} }));
    await waitFor(() => expect(used).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenLastCalledWith('3 prices set from "Normal rates" · 1 plan no longer in your shop, skipped', "ok");
    confirm.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Use preset Normal rates" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete preset Normal rates" }));
    expect(mocks.call).toHaveBeenCalledTimes(2);   // nothing without a yes
  });
});

describe("Your stock: add keys and view keys on any plan (owner's rule, 2026-12-21)", () => {
  const history = `${base}/ctl/own/plans/pl1/history`;
  const page = { available: 2, sold: 1, total: 3, page: 1, limit: 20, keys: [
    { id: "21", key: "MINE-3", sold: false, added_at: "2026-12-21T05:00:00.000Z" }, { id: "22", key: "MINE-4", sold: false, added_at: "2026-12-21T05:00:00.000Z" },
    { id: "20", key: "MINE-1", sold: true, added_at: "2026-12-20T05:00:00.000Z", sold_at: "2026-12-21T06:12:00.000Z", user_id: "555000111", name: "Asha", username: "asha_k", price: 120, paid_by: "wallet" }] };
  it("names the buyer by what is known", () => {
    expect(buyerText({ name: "Asha", username: "asha_k", user_id: "555000111" })).toBe("Asha · @asha_k · ID 555000111");
    expect(buyerText({ name: "", username: "", user_id: "555000111" })).toBe("ID 555000111");
    expect(buyerText({})).toBe("Unknown buyer");
  });
  it("shows available keys on top and sold keys under them with when and who; only an available key can be deleted", async () => {
    mocks.data[history] = page;
    mocks.call.mockResolvedValue({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    show(<StockKeys base={base} plan={plan} />);
    expect(screen.getByTestId("stock-available").textContent).toBe("2 available");
    expect(screen.getByTestId("stock-sold").textContent).toBe("1 sold");
    expect(screen.getAllByTestId("stock-key").map((row) => row.querySelector("code")?.textContent)).toEqual(["MINE-3", "MINE-4", "MINE-1"]);
    const soldRow = screen.getAllByTestId("stock-key")[2];
    expect(soldRow?.textContent).toContain("Sold 21 Dec 2026, 11:42 am · ₹120");   // Indian time
    expect(soldRow?.textContent).toContain("Buyer: Asha · @asha_k · ID 555000111");
    expect(screen.queryByRole("button", { name: "Delete key MINE-1" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete key MINE-4" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/keys/22`));
    fireEvent.click(screen.getByRole("button", { name: "Delete all available keys" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/keys`, { query: { all: "yes" } }));
    // An older server cannot clear sold keys, so the buttons stay away.
    expect(screen.queryByRole("button", { name: "Clear sold key MINE-1" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear all sold keys" })).toBeNull();
  });
  it("clears one sold key, or all sold keys after a yes, and never without it", async () => {
    mocks.data[history] = { ...page, clear_sold: true };
    mocks.call.mockReset();
    mocks.call.mockResolvedValue({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    confirm.mockClear();
    show(<StockKeys base={base} plan={plan} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear all sold keys" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mocks.call).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Clear all sold keys" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/sold`, { query: { all: "yes" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Clear sold key MINE-1" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Clear sold key MINE-1" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/sold/20`));
    expect(mocks.call).not.toHaveBeenCalledWith("DELETE", `${base}/ctl/own/plans/pl1/keys/20`);
  });
  it("opens on Add keys for a shop plan, says the keys are sold first, and moves to View keys after an upload", async () => {
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, dup_alert: true, key_history: true, products: [] };
    mocks.data[history] = page;
    mocks.call.mockResolvedValue({ added: 1, skipped: 0, stock: 3 });
    show(<YourStockBox base={base} product={{ id: "p9", name: "Windows Key", plans: [] }} plan={plan} own={false} />);
    expect(screen.getByText(/The bot gives these first and nothing is taken from your shop wallet\. When none is left, the key comes from the shop as usual/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Keys, one per line"), { target: { value: "MINE-5" } });
    // The tab above is also named "Add keys"; the sending button is the one that is not a tab.
    const send = screen.getAllByRole("button", { name: "Add keys" }).find((x) => !x.hasAttribute("aria-pressed"));
    if (!send) throw new Error("no Add keys button");
    fireEvent.click(send);
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/own/plans/pl1/keys`, { body: { keys: ["MINE-5"], dup_alert: true } }));
    await waitFor(() => expect(screen.getByTestId("stock-available")).toBeTruthy());
    expect(mocks.closeModal).not.toHaveBeenCalled();
  });
  it("own products open the same View keys when the server knows it, and the old unsold list on an older server", () => {
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, key_history: true, products: [product] };
    show(<OwnStock base={base} />);
    fireEvent.click(screen.getByRole("button", { name: "View keys of Netflix — 1 Month" }));
    expect(mocks.openModal.mock.calls[0]?.[0]?.type).toBe(YourStockBox);
    cleanup(); mocks.openModal.mockClear();
    mocks.data[`${base}/ctl/own`] = { limits: OWN_LIMITS, products: [product] };
    show(<OwnStock base={base} />);
    fireEvent.click(screen.getByRole("button", { name: "View keys of Netflix — 1 Month" }));
    expect(mocks.openModal.mock.calls[0]?.[0]?.type).toBe(KeysBox);
  });
  it("shows each preset's code to copy, and adds a preset from a pasted code", async () => {
    mocks.data[`${base}/ctl/presets`] = { max: 20, presets: [{ id: "ps2", name: "Sale", plans: 2, share_code: "BP-ABCDE23456" }] };
    mocks.call.mockResolvedValue({ name: "VIP", plans: 3 });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    show(<PricePresets base={base} unsaved={false} onUsed={vi.fn()} />);
    expect(screen.getByTestId("code-ps2").textContent).toContain("BP-ABCDE23456");
    fireEvent.click(screen.getByRole("button", { name: "Copy code of Sale" }));
    expect(write).toHaveBeenCalledWith("BP-ABCDE23456");
    // There is no sharing to switch on or off.
    expect(screen.queryByRole("button", { name: /share/i })).toBeNull();
    // A sub-seller preset's code is refused before anything is sent.
    fireEvent.change(screen.getByLabelText("Preset code"), { target: { value: "SP-ABCDE23456" } });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("This code is for a sub-seller price preset. Add it in Sub-sellers → prices.", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Preset code"), { target: { value: " bp-zzzzz99999 " } });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", `${base}/ctl/presets/import`, { body: { code: "BP-ZZZZZ99999" } }));
    await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith('Preset "VIP" added with 3 plan prices. Press Use to set them.', "ok"));
  });
});
