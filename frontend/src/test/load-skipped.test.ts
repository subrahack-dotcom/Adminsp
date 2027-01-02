import { describe, expect, it } from "vitest";
import { loadedText, skippedText } from "@/components/admin/load-box";

// The admin must see when a Load left plans out, and why (skipList in server/src/upstream.js).
describe("Load result message", () => {
  it("says nothing about skipped plans when none were skipped", () => {
    expect(skippedText({ skipped: 0, skippedWhy: {} })).toBe("");
    expect(loadedText(2, { created: 3, updated: 1, total: 4 })).toBe("2 products loaded: 3 new plans, 1 updated");
  });
  it("counts the skipped plans and gives each reason", () => {
    expect(skippedText({ skipped: 3, skippedWhy: { no_price: 2, no_margin: 1 } })).toBe("3 plans skipped: 2 the supplier sent no price (0), 1 no default margin to price a new plan");
    expect(loadedText(1, { created: 1, updated: 0, total: 2, skipped: 1, skippedWhy: { no_price: 1 } })).toBe("1 product loaded: 1 new plan, 0 updated. 1 plan skipped: 1 the supplier sent no price (0).");
  });
  it("still counts them when an older server sends no reasons", () => {
    expect(skippedText({ skipped: 2 })).toBe("2 plans skipped");
  });
  it("tells about a product the supplier renamed", () => {
    expect(loadedText(1, { created: 0, updated: 2, total: 2, renamed: [{ from: "Alpha", to: "Alpha Pro" }] })).toBe("1 product loaded: 0 new plans, 2 updated. 1 product renamed by the supplier, plans and margins kept.");
  });
});
