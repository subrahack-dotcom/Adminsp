import { describe, expect, it } from "vitest";
import { inrText, marginDraft, readMargin, readMargins, withMargin } from "@/lib/margins";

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
});
