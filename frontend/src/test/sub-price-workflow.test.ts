import { describe, expect, it } from "vitest";
import { changedFromPreset, fillPrices, lowPlans, lowWarning, matchesPlan, type PresetRow } from "@/lib/price-presets";

const rows: PresetRow[] = [
  { plan_id: "a", product: "Prime Hack", label: "1 Day", own_cents: 30 },
  { plan_id: "b", product: "Prime Hack", label: "7 Day", own_cents: 150 },
  { plan_id: "c", product: "Lite Tool", label: "1 Day", own_cents: 80 },
];

const found = (q: string) => rows.filter((row) => matchesPlan(row, q)).map((row) => row.plan_id);

describe("Sub-seller price list: search", () => {
  it("finds plans by product or plan name, every typed word must match", () => {
    expect(found("")).toEqual(["a", "b", "c"]);
    expect(found("prime")).toEqual(["a", "b"]);
    expect(found("1 day")).toEqual(["a", "c"]);
    expect(found("  LITE  day ")).toEqual(["c"]);
    expect(found("nothing")).toEqual([]);
  });
});

describe("Sub-seller price list: a preset fills at once, SAVE ALL checks", () => {
  const preset = [{ plan_id: "a", price_cents: 50 }, { plan_id: "b", price_cents: 120 }, { plan_id: "c", price_cents: 70 }];
  it("fills every price of the preset, also the ones that are too low now", () => {
    expect(fillPrices(rows, preset).typed).toEqual({ a: "0.5", b: "1.2", c: "0.7" });
  });
  it("marks every price below the seller's own price, and none once it is raised", () => {
    const { typed } = fillPrices(rows, preset);
    expect(lowPlans(rows, typed)).toEqual(["b", "c"]);
    expect(lowPlans(rows, { ...typed, b: "1.50" })).toEqual(["c"]);
    expect(lowPlans(rows, { ...typed, b: "1.50", c: "0.8" })).toEqual([]);
    // An empty box is no price, and a broken one is reported elsewhere: neither counts as low.
    expect(lowPlans(rows, { a: "", b: "abc", c: "" })).toEqual([]);
  });
  it("words the warning with the preset's name and the number of low prices", () => {
    expect(lowWarning(2, "VIP Player")).toBe('Preset "VIP Player" filled in. 2 prices are below your price now: raise them, then press SAVE ALL');
    expect(lowWarning(1, "VIP Player")).toBe('Preset "VIP Player" filled in. 1 price is below your price now: raise it, then press SAVE ALL');
    expect(lowWarning(3)).toBe("3 prices are below your price now: raise them, then press SAVE ALL");
  });
  it("offers to update the preset only when the saved prices differ from what it filled in", () => {
    const { typed } = fillPrices(rows, preset);
    expect(changedFromPreset(typed, { ...typed })).toBe(false);
    expect(changedFromPreset(typed, { ...typed, a: "0.50" })).toBe(false);   // the same price written differently
    expect(changedFromPreset(typed, { ...typed, b: "1.5" })).toBe(true);
    expect(changedFromPreset(typed, { ...typed, c: "" })).toBe(true);
  });
});
