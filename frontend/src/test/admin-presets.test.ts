import { describe, expect, it } from "vitest";
import { belowCost, editorRows, fillFromSaved, fillFromShop, officialUsedText, planKey, presetRows, tierUsedText, typedUnits, type ShopPlan } from "@/lib/admin-presets";

const plan = (over: Partial<ShopPlan> = {}): ShopPlan => ({ product: "Alpha", label: "1 Day", cost_cents: 200, price_cents: 500, reseller_price_cents: 400, pro_price_cents: null, bot_price_paise: 45000, bot_reseller_price_paise: null, ...over });

describe("admin presets", () => {
  it("reads a typed price in the smallest unit, an empty box as nothing, and refuses anything else", () => {
    expect(typedUnits("1.5")).toBe(150);
    expect(typedUnits(" 450,25 ")).toBe(45025);
    expect(typedUnits("")).toBe(0);
    expect(typedUnits("abc")).toBeNull();
    expect(typedUnits("1.555")).toBeNull();
  });
  it("a new preset starts from the shop's own price of its kind; a sub-seller preset starts empty", () => {
    const plans = [plan()];
    const key = planKey("Alpha", "1 Day");
    expect(fillFromShop(plans, "user")[key]).toEqual({ price: "5", reseller: "" });
    expect(fillFromShop(plans, "reseller")[key]).toEqual({ price: "4", reseller: "" });
    expect(fillFromShop(plans, "pro")).toEqual({});
    expect(fillFromShop(plans, "bot")[key]).toEqual({ price: "450", reseller: "" });
    expect(fillFromShop(plans, "sub")).toEqual({});
  });
  it("keeps a saved plan that is not in the shop now, found by name whatever the case", () => {
    const saved = [{ product: " alpha ", label: "1 DAY", price: 600, reseller: 0 }, { product: "Gone", label: "7 Days", price: 900, reseller: 0 }];
    const rows = editorRows([plan()], saved);
    expect(rows.map((r) => [r.product, r.inShop])).toEqual([["Alpha", true], ["Gone", false]]);
    expect(fillFromSaved(saved)[planKey("Alpha", "1 Day")]).toEqual({ price: "6", reseller: "" });
  });
  it("sends only filled boxes, the reseller price only for a bot preset, and names the box that is wrong", () => {
    const rows = editorRows([plan(), plan({ label: "7 Days" })], []);
    const a = planKey("Alpha", "1 Day"), b = planKey("Alpha", "7 Days");
    expect(presetRows(rows, { [a]: { price: "450", reseller: "400" } }, "bot")).toEqual([{ product: "Alpha", label: "1 Day", price: 45000, reseller: 40000 }]);
    expect(presetRows(rows, { [a]: { price: "5", reseller: "4" } }, "user")).toEqual([{ product: "Alpha", label: "1 Day", price: 500, reseller: 0 }]);
    expect(presetRows(rows, { [b]: { price: "x", reseller: "" } }, "user")).toBe("Alpha 7 Days: enter a price like 1.50");
    expect(presetRows(rows, {}, "user")).toBe("Type at least one price first");
  });
  it("counts shop prices typed below the original cost", () => {
    const rows = editorRows([plan(), plan({ label: "7 Days", cost_cents: null })], []);
    expect(belowCost(rows, { [planKey("Alpha", "1 Day")]: { price: "1.99", reseller: "" }, [planKey("Alpha", "7 Days")]: { price: "0.01", reseller: "" } })).toBe(1);
  });
  it("says what happened after a preset was used", () => {
    expect(tierUsedText("Sale", { set: 2, missing: 1, below_cost: 1 })).toBe('2 plans priced from "Sale" · 1 plan not in the shop now, kept in the preset · 1 plan skipped: the preset price is below the original cost');
    expect(officialUsedText("Official", { set: 1, missing: 0, raised: 1 })).toBe('1 plan priced from "Official" · 1 price raised to your cost');
  });
});
