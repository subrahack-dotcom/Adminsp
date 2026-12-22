import { describe, expect, it } from "vitest";
import { fillPrices, presetName, presetPrices, shareCode, type PresetRow } from "@/lib/price-presets";

const rows: PresetRow[] = [
  { plan_id: "a", product: "Prime", label: "1 Day", own_cents: 30 },
  { plan_id: "b", product: "Prime", label: "3 Day", own_cents: 85 },
];

describe("Sub-seller price presets", () => {
  it("needs a name of 1 to 40 characters", () => {
    expect(presetName("  VIP Rates ")).toEqual({ ok: true, name: "VIP Rates" });
    expect(presetName("   ").ok).toBe(false);
    expect(presetName("x".repeat(41)).ok).toBe(false);
  });
  it("saves only the filled prices and never one below the seller's own price", () => {
    expect(presetPrices(rows, { a: "0.5", b: "" })).toEqual([{ planId: "a", price: "0.5" }]);
    expect(presetPrices(rows, { a: "0.29", b: "1" })).toBe("Prime 1 Day: not lower than your price $0.30");
    expect(presetPrices(rows, { a: "abc", b: "1" })).toBe("Prime 1 Day: enter a price like 1.50");
    expect(presetPrices(rows, { a: "", b: " " })).toBe("Type at least one price first");
  });
  it("using a preset fills its plans, empties the rest and counts prices that are now too low", () => {
    expect(fillPrices(rows, [{ plan_id: "a", price_cents: 50 }, { plan_id: "gone", price_cents: 900 }])).toEqual({ typed: { a: "0.5", b: "" }, filled: 1, low: 0 });
    expect(fillPrices(rows, [{ plan_id: "b", price_cents: 80 }, { plan_id: "a", price_cents: null }])).toEqual({ typed: { a: "", b: "0.8" }, filled: 1, low: 1 });
  });
  it("takes a preset code of its own kind only: SP for sub-seller presets, BP for bot presets", () => {
    expect(shareCode(" sp-abcde 23456 ", "sub")).toEqual({ ok: true, code: "SP-ABCDE23456" });
    expect(shareCode("BP-ABCDE23456", "bot")).toEqual({ ok: true, code: "BP-ABCDE23456" });
    expect(shareCode("BP-ABCDE23456", "sub")).toEqual({ ok: false, error: "This code is for a bot price preset. Add it in your bot: Products → Price presets." });
    expect(shareCode("SP-ABCDE23456", "bot")).toEqual({ ok: false, error: "This code is for a sub-seller price preset. Add it in Sub-sellers → prices." });
    expect(shareCode("SP-ABC", "sub").ok).toBe(false);
    expect(shareCode("SP-ABCDE2345O", "sub").ok).toBe(false);   // O is never in a code
    expect(shareCode("  ", "sub")).toEqual({ ok: false, error: "Paste a preset code first" });
  });
});
