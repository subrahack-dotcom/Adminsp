import { describe, expect, it } from "vitest";
import { inrText, marginDraft, marginForPrice, readMargin, readMargins, rolePrice, withMargin } from "@/lib/margins";

describe("Margins, the same sums as the server", () => {
  it("adds a percent or a fixed amount to the supplier's price", () => {
    expect(withMargin(200, { kind: "pct", value: 10 })).toBe(220);
    expect(withMargin(200, { kind: "fixed", value: 0.5 })).toBe(250);
  });
  it("refuses a margin below zero: nothing sells below cost", () => {
    const draft = marginDraft(null);
    draft.user = { kind: "pct", value: "-5" };
    expect(readMargins(draft)).toMatchObject({ ok: false });
  });
  it("shows dollars in rupees at the shop's own rate: $1 is ₹25", () => {
    expect(inrText(100, 25)).toBe("₹25.00");
    expect(inrText(100, 0)).toBe("");
  });
  it("takes a margin typed in rupees and saves it in dollars", () => {
    expect(readMargin({ kind: "inr", value: "10" }, 25)).toEqual({ kind: "fixed", value: 0.4 });
    expect(readMargin({ kind: "inr", value: "0.1" }, 25)).toEqual({ kind: "fixed", value: 0.01 });
    expect(readMargin({ kind: "inr", value: "10" }, 0)).toBe("bad");
    expect(readMargin({ kind: "inr", value: "-10" }, 25)).toBe("bad");
    expect(readMargin({ kind: "inr", value: "-0.1" }, 25)).toBe("bad");
  });
  it("works the margin out from a typed selling price", () => {
    // Costs $2.00, sell at $2.50: the margin is $0.50 and the price comes out as typed.
    const box = marginForPrice("2.50", 200, "user", "pct", 25);
    expect(box).toEqual({ kind: "fixed", value: "0.5" });
    const margin = readMargin(box, 25);
    expect(rolePrice(200, "user", margin === "bad" ? null : margin, 25)).toBe(250);
    // Typed in rupees: costs ₹50, sell at ₹60 is a ₹10 margin.
    expect(marginForPrice("60", 200, "user", "inr", 25)).toEqual({ kind: "inr", value: "10" });
    // A bot price is in rupees too.
    expect(marginForPrice("75", 200, "bot", "pct", 25)).toEqual({ kind: "fixed", value: "25" });
  });
  it("removes the margin when the selling price is emptied, and refuses a price below cost", () => {
    expect(marginForPrice("", 200, "user", "fixed", 25)).toEqual({ kind: "fixed", value: "" });
    expect(readMargin(marginForPrice("1.50", 200, "user", "fixed", 25), 25)).toBe("bad");
  });
});
