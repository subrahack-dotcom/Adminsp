import { describe, expect, it } from "vitest";
import { marginDraft, readMargins, withMargin } from "@/lib/margins";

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
});
