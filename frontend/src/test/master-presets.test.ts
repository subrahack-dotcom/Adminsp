import { describe, expect, it } from "vitest";
import { originalCents, presetPlansText, presetUsedText, productsQuery } from "@/lib/master-presets";
import { bulkDeleteBody } from "@/lib/source-margins";

describe("Products key-source filter", () => {
  it("asks for one source only when one is chosen", () => {
    expect(productsQuery(" net ", 2, "")).toEqual({ q: "net", page: "2", limit: "20" });
    expect(productsQuery("", 1, "bantibhaiya")).toEqual({ q: "", page: "1", limit: "20", source: "bantibhaiya" });
  });
  it("Select all deletes only the filtered source", () => {
    expect(bulkDeleteBody("all", "", "stock")).toEqual({ all: true, q: "", source: "stock" });
    expect(bulkDeleteBody("all", " net ")).toEqual({ all: true, q: "net" });
    expect(bulkDeleteBody(["a"], "", "stock")).toEqual({ ids: ["a"] });
  });
});

describe("Master price presets", () => {
  it("says which plans wait for their product to come back", () => {
    expect(presetPlansText({ id: "1", name: "VIP", plans: 3, live: 3 })).toBe("3 plans");
    expect(presetPlansText({ id: "1", name: "VIP", plans: 3, live: 2 })).toBe("3 plans · 1 not in the shop now, kept for when it comes back");
  });
  it("reports what using a preset did", () => {
    expect(presetUsedText("VIP", { set: 2, missing: 0, below_cost: 0 })).toBe('2 plans priced from "VIP"');
    expect(presetUsedText("VIP", { set: 1, missing: 2, below_cost: 1 })).toBe('1 plan priced from "VIP" · 2 plans not in the shop now, kept in the preset · 1 plan skipped: the preset price is below the original cost');
  });
});

describe("Original cost in the Load pop-up", () => {
  it("uses the server's cost, else the supplier's USD price, else nothing", () => {
    expect(originalCents({ cost: 250, values: { price_usd: 9 } })).toBe(250);
    expect(originalCents({ values: { price_usd: 2.5 } })).toBe(250);
    expect(originalCents({ values: { price_pro_credit: 2 } })).toBeNull();
  });
});
