import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

type Query = Record<string, string>;
const mocks = vi.hoisted(() => ({ queries: [] as Record<string, string>[], reply: {} as object }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), closeModal: vi.fn(), portal: false }),
  useAdminQuery: (_path: string, query: Query) => { mocks.queries.push(query); return { data: mocks.reply, error: null }; },
}));
import { UsersTab } from "@/components/hosting/bot-catalog";

afterEach(() => { cleanup(); mocks.queries = []; });
const user = { user_id: "700001", name: "Ravi", username: "ravi_k", wallet_inr: 50, is_reseller: false, is_banned: false };
const last = () => mocks.queries.at(-1);

describe("Bot users: filters", () => {
  it("asks the server for users with balance, in a rupee range, highest balance first", () => {
    mocks.reply = { filters: true, total: 1, users: [user] };
    render(<QueryClientProvider client={new QueryClient()}><UsersTab base="/hosting/bots/b1" /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "With balance" }));
    fireEvent.change(screen.getByLabelText("Minimum balance in rupees"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Maximum balance in rupees"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.change(screen.getByLabelText("Order of the list"), { target: { value: "high" } });
    expect(last()).toEqual({ q: "", filter: "balance", sort: "high", min: "10", max: "500" });
    expect(screen.getByText("1 user found")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(last()).toEqual({ q: "", filter: "all", sort: "newest", min: "", max: "" });
  });
  it("opens a user's page with everything about them, and comes back to the list", () => {
    mocks.reply = { filters: true, details: true, total: 1, users: [user],
      user: { user_id: "700001", name: "Ravi", username: "ravi_k", phone: "9000000004", wallet_inr: 50, is_reseller: false, is_banned: false, joined_at: "2026-12-08T06:12:00Z", custom_prices: 0, referred_by: null, referrals: 2, ref_balance_inr: 0, ref_earned_inr: 5 },
      totals: { orders: 1, delivered: 1, refunded: 0, spent_inr: 90, payments: 1, paid: 1, paid_inr: 200, wallet_lines: 0 },
      orders: [{ item: "Key 1 Day", price_inr: 90, status: "completed", paid_by: "wallet", coupon: "", key: "KEY-123", guild_id: "", own_stock: false, ref: "OLD-1", note: "", payment_ref: "", created_at: "2026-12-08T06:12:00Z", settled_at: null }],
      payments: [{ amount_inr: 200, status: "paid", ref: "pp_1", created_at: "2026-12-08T06:00:00Z", paid_at: "2026-12-08T06:01:00Z" }],
      wallet: [], spins: [], coupons: [], tickets: [], old_admin_log: [], limit: 200 };
    render(<QueryClientProvider client={new QueryClient()}><UsersTab base="/hosting/bots/b1" /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: /View all details/ }));
    expect(screen.getByText("9000000004")).toBeTruthy();
    expect(screen.getAllByText("08 Dec 2026, 11:42 am", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText("KEY-123")).toBeTruthy();
    expect(screen.getByText("DELIVERED")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Payments (1)" }));
    expect(screen.getByText("pp_1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Back to users/ }));
    expect(screen.getByRole("button", { name: /View all details/ })).toBeTruthy();
  });
  it("offers no details button while the server cannot send them", () => {
    mocks.reply = { filters: true, total: 1, users: [user] };
    render(<QueryClientProvider client={new QueryClient()}><UsersTab base="/hosting/bots/b1" /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: /View all details/ })).toBeNull();
  });
  it("shows only the old three choices while the server does not know the new filters", () => {
    mocks.reply = { users: [user] };
    render(<QueryClientProvider client={new QueryClient()}><UsersTab base="/hosting/bots/b1" /></QueryClientProvider>);
    expect(screen.getByRole("button", { name: "Resellers" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "With balance" })).toBeNull();
    expect(screen.queryByLabelText("Minimum balance in rupees")).toBeNull();
  });
});
