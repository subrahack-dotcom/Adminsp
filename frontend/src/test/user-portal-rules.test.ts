import { describe, expect, it } from "vitest";
import { parseOffers, passwordProblem, snippet, txnKind } from "@/components/user-dashboard";

describe("user portal rules", () => {
  it("turns the admin Add Funds map into pay/get offers", () => {
    // Paying $1 is always 100 rupees; with $1 of balance at 25 rupees, $1 paid adds $4.
    expect(parseOffers("1, 50=0.5", 25)).toEqual([{ pay: 1, bonus: 300, get: 4 }, { pay: 50, bonus: 302, get: 201 }]);
    // The admin's rate changes only what is received.
    expect(parseOffers("3", 50)).toEqual([{ pay: 3, bonus: 100, get: 6 }]);
    expect(parseOffers("3", 100)).toEqual([{ pay: 3, bonus: 0, get: 3 }]);
    expect(parseOffers("")).toEqual([]);
  });
  it("labels balance changes as deposit, sent or taken", () => {
    expect(txnKind({ delta_cents: "10000", note: "Deposit: UTR1" })).toBe("DEPOSIT");
    expect(txnKind({ delta_cents: "-2500", note: "Sub-seller start: hasnain786" })).toBe("SENT");
    expect(txnKind({ delta_cents: "2500", note: "Starting balance" })).toBe("TAKEN");
  });
});

describe("API quick generate", () => {
  it("uses the plan's #number as product_id with one key", () => {
    expect(snippet("python", "https://x.test/api/v1", 2)).toContain('json={"product_id": 2, "quantity": 1, "idempotency_key": "order-1001"}');
    expect(snippet("curl", "https://x.test/api/v1", 7)).toContain('"https://x.test/api/v1/generate"');
  });
  it("supports a legacy plan UUID without changing its identity", () => {
    expect(snippet("python", "https://x.test/api/v1", "c786c9a2-c2dc-4b6e-a944-bcb99a0a0ddd")).toContain('"product_id": "c786c9a2-c2dc-4b6e-a944-bcb99a0a0ddd"');
  });
});

describe("Add Balance amounts", () => {
  it("shows dollars, never rupees, on the amount boxes", async () => {
    const { boxAmount } = await import("@/components/user-dashboard");
    expect(boxAmount(300)).toBe("$3");
    expect(boxAmount(40200)).toBe("$402");
    expect(boxAmount(250)).toBe("$2.50");
  });
  it("opens with pay $3 selected, or nothing when $3 is not offered", async () => {
    const { preselectedPay, DEFAULT_OFFERS } = await import("@/components/user-dashboard");
    expect(preselectedPay(parseOffers(DEFAULT_OFFERS))).toBe("3");
    expect(preselectedPay(parseOffers("25=300, 75=300"))).toBe("");
  });
  it("offers the owner's default packages until the admin sets their own", async () => {
    const { DEFAULT_OFFERS } = await import("@/components/user-dashboard");
    expect(parseOffers(DEFAULT_OFFERS).map((o) => [o.pay, o.get])).toEqual([[1, 4], [3, 12], [5, 20], [10, 40], [20, 80], [30, 120], [50, 201], [100, 402]]);
  });
});

describe("UPI payment screen", () => {
  it("shows the exact rupee amount the gateway fixed", async () => {
    const { upiAmount } = await import("@/components/user-payment");
    expect(upiAmount("300.00")).toBe("₹300");
    expect(upiAmount("300.01")).toBe("₹300.01");
    expect(upiAmount("2500.00")).toBe("₹2,500");
  });
  it("falls back to reporting a payment by hand only when the gateway cannot open an order", async () => {
    const { gatewayUnavailable } = await import("@/components/user-dashboard");
    const { ApiError } = await import("@/components/admin/core");
    expect(gatewayUnavailable(new ApiError(503, "UPI payments are not connected yet"))).toBe(true);
    expect(gatewayUnavailable(new ApiError(404, "Endpoint not found"))).toBe(true);
    expect(gatewayUnavailable(new ApiError(400, "Choose one of the listed amounts"))).toBe(false);
    expect(gatewayUnavailable(new ApiError(403, "Add Funds is switched off for this account"))).toBe(false);
  });
});

describe("Change password", () => {
  it("needs the current password, 6+ characters and a matching confirmation", () => {
    expect(passwordProblem({ current: "", next: "secret1", confirm: "secret1" })).toBe("Enter your current password");
    expect(passwordProblem({ current: "old", next: "12345", confirm: "12345" })).toBe("New password needs at least 6 characters");
    expect(passwordProblem({ current: "old", next: "secret1", confirm: "secret2" })).toBe("The two new passwords do not match");
    expect(passwordProblem({ current: "old", next: "secret1", confirm: "secret1" })).toBeNull();
  });
});
