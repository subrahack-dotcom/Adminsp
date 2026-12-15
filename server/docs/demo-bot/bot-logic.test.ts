import { describe, expect, it } from "vitest";

import { commission, progressBar, rupees } from "./bot-format";
import {
  DEFAULT_ODDS,
  applyCoupon,
  isDigitsId,
  isValidUtr,
  parseAmount,
  pickPrize,
  priceFor,
  resellerProgress,
} from "./bot-logic";

describe("shop rules", () => {
  it("shows prices as rupees with two decimals", () => {
    expect(rupees(6.5)).toBe("₹6.50");
  });

  it("pays 1% referral commission on a purchase", () => {
    expect(commission(97.5, 1)).toBe(0.98);
    expect(commission(52, 1)).toBe(0.52);
  });

  it("charges resellers the reseller price", () => {
    expect(priceFor({ price: 99, reseller_price: 85 }, true)).toBe(85);
    expect(priceFor({ price: 99, reseller_price: 85 }, false)).toBe(99);
    expect(priceFor({ price: 99, reseller_price: null }, true)).toBe(99);
  });

  it("unlocks reseller at a ₹250 total deposit", () => {
    expect(resellerProgress(100, 250)).toEqual({ pct: 40, remaining: 150 });
    expect(resellerProgress(250, 250)).toEqual({ pct: 100, remaining: 0 });
    expect(progressBar(30)).toBe("▓▓▓░░░░░░░");
  });

  it("accepts only digits as a service ID", () => {
    expect(isDigitsId("123456789")).toBe(true);
    expect(isDigitsId("12ab")).toBe(false);
    expect(isDigitsId("")).toBe(false);
  });

  it("accepts only plain INR amounts and plausible UTRs", () => {
    expect(parseAmount("150")).toBe(150);
    expect(parseAmount("₹75.50")).toBe(75.5);
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
    expect(isValidUtr("412345678901")).toBe(true);
    expect(isValidUtr("hi")).toBe(false);
  });

  it("picks spin prizes by the configured odds", () => {
    expect(pickPrize(DEFAULT_ODDS, 0.1, 0)).toEqual({ type: "balance", value: 1 });
    expect(pickPrize(DEFAULT_ODDS, 0.1, 0.999)).toEqual({ type: "balance", value: 10 });
    expect(pickPrize(DEFAULT_ODDS, 0.25, 0)).toEqual({ type: "coupon", value: 5 });
    expect(pickPrize(DEFAULT_ODDS, 0.9, 0.5)).toEqual({ type: "none", value: 0 });
  });

  it("takes a coupon's percent off the price", () => {
    expect(applyCoupon(97.5, 10)).toBe(87.75);
  });
});
