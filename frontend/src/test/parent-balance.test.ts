import { describe, expect, it } from "vitest";
import { parentBalanceText, parentBalanceUsd } from "@/lib/parent-balance";

// What the parent shop sends: its own INR figure (at its own ₹50 rate) and the real USD balance.
const reply = { balance: 491.5, currency: "INR", balance_usd: 9.83 };

describe("parent balance in the admin's own rate", () => {
  it("multiplies the USD balance by the rate saved in Settings, not the parent's rate", () => {
    expect(parentBalanceText(reply, 25)).toBe("$9.83 USD = ₹245.75 INR (at ₹25 per $1)");
  });
  it("follows the rate when the admin changes it", () => {
    expect(parentBalanceText(reply, 30)).toContain("₹294.90 INR");
    expect(parentBalanceText(reply, 80)).toContain("₹786.40 INR");
  });
  it("shows USD only when no rate is saved", () => {
    expect(parentBalanceText(reply, null)).toContain("$9.83 USD");
    expect(parentBalanceText(reply, null)).not.toContain("491.5");
  });
  it("never treats the parent's INR figure as USD", () => {
    expect(parentBalanceUsd({ balance: 491.5, currency: "INR" })).toBeNull();
    expect(parentBalanceUsd({ balance: 9.83, currency: "USD" })).toBe(9.83);
  });
});
