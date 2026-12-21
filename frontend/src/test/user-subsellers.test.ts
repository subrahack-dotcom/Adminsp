import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/admin-auth.functions", () => ({ portalApi: vi.fn(), adminApi: vi.fn(), lockAdmin: vi.fn(), openSecureAccess: vi.fn(), closeSecureAccess: vi.fn() }));
import { balanceLimit, changedPrices, pricingLabel, type PriceRow } from "@/components/user-subsellers";

const rows: PriceRow[] = [
  { plan_id: "a", product: "Prime", label: "1 Day", own_cents: 30, price_cents: null },
  { plan_id: "b", product: "Prime", label: "3 Day", own_cents: 85, price_cents: 120 },
];

describe("Sub-seller prices", () => {
  it("sends only the prices that changed, and an emptied box removes the price", () => {
    expect(changedPrices(rows, { a: "", b: "1.2" })).toEqual([]);
    expect(changedPrices(rows, { a: "0.5", b: "" })).toEqual([{ planId: "a", price: "0.5" }, { planId: "b", price: null }]);
  });
  it("never lets a sub-seller price go below the seller's own price", () => {
    expect(changedPrices(rows, { a: "0.29", b: "1.2" })).toBe("Prime 1 Day: not lower than your price $0.30");
    expect(changedPrices(rows, { a: "0.30", b: "1.2" })).toEqual([{ planId: "a", price: "0.30" }]);
    expect(changedPrices(rows, { a: "abc", b: "1.2" })).toBe("Prime 1 Day: enter a price like 1.50");
  });
  it("names the price a sub-seller pays: your price, then special, then default", () => {
    expect(pricingLabel({ use_parent_price: true, special_prices: 2 })).toBe("Your price");
    expect(pricingLabel({ use_parent_price: false, special_prices: 2 })).toBe("Special price");
    expect(pricingLabel({ use_parent_price: false, special_prices: 0 })).toBe("Default price");
  });
});

describe("Sub-seller balance", () => {
  it("caps a send at the seller's balance and a take back at the sub-seller's", () => {
    expect(balanceLimit("give", "628", "1000")).toBe(628);
    expect(balanceLimit("take", "628", "1000")).toBe(1000);
  });
});
