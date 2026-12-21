import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), role: "user" }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ role: mocks.role, openModal: vi.fn(), closeModal: vi.fn(), call: vi.fn(), toast: vi.fn() }),
  useAction: () => ({ run: vi.fn(), busy: false }),
  useAdminQuery: (path: string, query: Record<string, string>) => mocks.query(path, query),
  ListState: () => null,
  Modal: () => null,
  Pager: ({ total, limit }: { total: number; limit: number }) => <div data-testid="pager">{total}/{limit}</div>,
  money: (cents: string | number) => `$${(Number(cents) / 100).toFixed(2)}`,
}));
import { ORDERS_PER_PAGE, OrderHistory, orderSource } from "@/components/order-history";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.role = "user"; });
const order = { id: "o-1", username: "seller_one", product_name: "Real product", plan_label: "1 Day", status: "pending", price_cents: 750 };

describe("Your orders on Key History", () => {
  it("starts closed with the pending count, opens and closes on a tap, and asks for 5 orders per page", () => {
    mocks.query.mockReturnValue({ data: { data: [order], total: 12, page: 1, limit: 5, pending: 3 }, refetch: vi.fn() });
    render(<OrderHistory collapsible />);
    expect(ORDERS_PER_PAGE).toBe(5);
    expect(mocks.query).toHaveBeenCalledWith("/orders", { page: "1", limit: "5" });
    const toggle = screen.getByRole("button", { name: /Your orders/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("PENDING (3)");
    expect(screen.queryByText(/Real product/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Real product/)).toBeTruthy();
    expect(screen.getByTestId("pager").textContent).toBe("12/5");
    fireEvent.click(toggle);
    expect(screen.queryByText(/Real product/)).toBeNull();
  });
});

describe("Admin: pending order details", () => {
  it("names where an order came from", () => {
    expect(orderSource({ source: "bot", bot_username: "demo_shop_bot" })).toBe("🤖 Bot (@demo_shop_bot)");
    expect(orderSource({ source: "dashboard" })).toBe("🌐 Web Dashboard");
    expect(orderSource({ source: "api" })).toBe("🔌 Reseller API");
    expect(orderSource({ via: "dashboard" })).toBe("🌐 Web Dashboard");   // an older server sends only `via`
  });
  it("shows the source, the buyer, their seller and the reason on each card, open from the start", () => {
    mocks.role = "admin";
    mocks.query.mockReturnValue({ data: { data: [
      { ...order, buyer_username: "seller_one", buyer_name: "Seller One", parent_reseller_username: "big_reseller", source: "bot", bot_username: "demo_shop_bot", bot_customer_id: "777000111", pending_reason: "Supplier timeout or unclear answer" },
      { ...order, id: "o-2", buyer_username: "solo", buyer_name: "solo", parent_reseller_username: null, source: "api", pending_reason: "" },
    ], total: 2, page: 1, limit: 5 }, refetch: vi.fn() });
    render(<OrderHistory admin />);
    expect(mocks.query).toHaveBeenCalledWith("/orders", { page: "1", limit: "5", status: "pending" });
    const text = document.body.textContent ?? "";
    expect(text).toContain("Source: 🤖 Bot (@demo_shop_bot) · Telegram user 777000111");
    expect(text).toContain("Buyer: @seller_one (Seller One)");
    expect(text).toContain("Reseller / Owner: @big_reseller");
    expect(text).toContain("Reason: Supplier timeout or unclear answer");
    expect(text).toContain("Source: 🔌 Reseller API");
    expect(text).toContain("Buyer: @solo");
    expect(text).toContain("Reseller / Owner: Direct Customer");
    expect(screen.getAllByText(/Reason:/).length).toBe(1);
  });
});
