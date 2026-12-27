import { describe, expect, it } from "vitest";
import { readSubMargin, subMarginText, subPriceCents } from "@/lib/sub-margin";

describe("Default margin for sub-sellers", () => {
  it("adds a percentage or a dollar amount to the seller's own price", () => {
    expect(subPriceCents(500, { kind: "pct", value: 10 })).toBe(550);
    expect(subPriceCents(500, { kind: "fixed", value: 0.75 })).toBe(575);
    expect(subPriceCents(500, null)).toBe(500);
  });
  it("reads the box: empty removes the margin, and a margin is never negative or above 1000%", () => {
    expect(readSubMargin("pct", " ")).toEqual({ ok: true, margin: null });
    expect(readSubMargin("pct", "12.5")).toEqual({ ok: true, margin: { kind: "pct", value: 12.5 } });
    expect(readSubMargin("fixed", "0.50")).toEqual({ ok: true, margin: { kind: "fixed", value: 0.5 } });
    expect(readSubMargin("pct", "-5").ok).toBe(false);
    expect(readSubMargin("pct", "1001").ok).toBe(false);
    expect(readSubMargin("fixed", "abc").ok).toBe(false);
  });
  it("says the margin in words", () => {
    expect(subMarginText({ kind: "pct", value: 10 })).toBe("10%");
    expect(subMarginText({ kind: "fixed", value: 0.5 })).toBe("+$0.50");
  });
});
