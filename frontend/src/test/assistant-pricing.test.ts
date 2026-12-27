import { describe, expect, it } from "vitest";
import { defaultProposal, planProposal, productProposal } from "@/lib/assistant-pricing";
import type { PricedProduct } from "@/lib/margins";

const pct = (value: number) => ({ kind: "pct" as const, value });
const defaults = { user: pct(10), reseller: pct(10), pro: pct(10), bot: pct(10), bot_reseller: pct(10) };
const plan = (id: string, label: string, cost: number) => ({ id, label, cost_cents: cost, margins: null, prices: { user: Math.round(cost * 1.1), reseller: Math.round(cost * 1.1), pro: Math.round(cost * 1.1), bot: null, bot_reseller: null } });
const product: PricedProduct = { id: "p1", name: "Alpha", source: "upstream", active: true, disabled: false, awaiting_margin: false, margins: null, plans: [plan("a", "7 Days", 200), plan("b", "30 Days", 600)] };
const first = product.plans[0]!;

describe("What the assistant may propose about prices", () => {
  it("turns a selling price into that plan's fixed margin: costs $2.00, sell at $2.50", () => {
    const r = planProposal(product, first, [{ role: "user", mode: "selling_price", value: 2.5, unit: "usd" }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { method: "PUT", path: "/margins/plans/a", body: { margins: { user: { kind: "fixed", value: 0.5 } } } }, lines: [{ role: "User", before: "$2.20 (₹55.00)", after: "$2.50 (₹62.50)" }] } });
  });
  it("prices a bot role in rupees: cost $2.00 at ₹25 is ₹50, sell at ₹75", () => {
    const r = planProposal(product, first, [{ role: "bot", mode: "selling_price", value: 75 }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { body: { margins: { bot: { kind: "fixed", value: 25 } } } }, lines: [{ after: "₹75.00" }] } });
  });
  it("refuses a selling price below cost", () => {
    expect(planProposal(product, first, [{ role: "user", mode: "selling_price", value: 1.5, unit: "usd" }], defaults, 25)).toMatchObject({ ok: false });
  });
  it("takes a selling price said in rupees as rupees: costs $2.00 (₹50 at ₹25), sell at ₹75 is $3.00 in the shop", () => {
    const r = planProposal(product, first, [{ role: "user", mode: "selling_price", value: 75, unit: "inr" }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { body: { margins: { user: { kind: "fixed", value: 1 } } } }, lines: [{ before: "$2.20 (₹55.00)", after: "$3.00 (₹75.00)" }] } });
  });
  it("takes a margin said in rupees as rupees: ₹10 at ₹25 is $0.40", () => {
    const r = planProposal(product, first, [{ role: "reseller", mode: "margin_fixed", value: 10, unit: "inr" }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { body: { margins: { reseller: { kind: "fixed", value: 0.4 } } } }, lines: [{ after: "$2.40 (₹60.00)" }] } });
  });
  it("refuses a rupee selling price below the cost in rupees: ₹40 for a ₹50 cost", () => {
    expect(planProposal(product, first, [{ role: "user", mode: "selling_price", value: 40, unit: "inr" }], defaults, 25)).toMatchObject({ ok: false });
  });
  it("does not guess the money of an amount for a shop role, and needs the rate for rupees", () => {
    expect(planProposal(product, first, [{ role: "user", mode: "selling_price", value: 75 }], defaults, 25)).toMatchObject({ ok: false });
    expect(planProposal(product, first, [{ role: "user", mode: "selling_price", value: 75, unit: "inr" }], defaults, 0)).toMatchObject({ ok: false });
  });
  it("keeps the plan's other own margins when one role changes", () => {
    const own = { ...first, margins: { reseller: pct(5) } };
    const r = planProposal(product, own, [{ role: "user", mode: "margin_percent", value: 20 }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { body: { margins: { reseller: pct(5), user: pct(20) } } } } });
  });
  it("needs one plan for a product's selling price, but takes a margin for all its plans", () => {
    expect(productProposal(product, [{ role: "user", mode: "selling_price", value: 3, unit: "usd" }], defaults, 25)).toMatchObject({ ok: false });
    const r = productProposal(product, [{ role: "user", mode: "margin_percent", value: 50 }], defaults, 25);
    expect(r).toMatchObject({ ok: true, proposal: { request: { path: "/margins/products/p1" }, lines: [{ what: "7 Days", after: "$3.00 (₹75.00)" }, { what: "30 Days", after: "$9.00 (₹225.00)" }] } });
  });
  it("changes the default by margin only and keeps the roles it must have", () => {
    expect(defaultProposal(defaults, [{ role: "user", mode: "selling_price", value: 3, unit: "usd" }], 25)).toMatchObject({ ok: false });
    expect(defaultProposal(null, [{ role: "user", mode: "margin_percent", value: 20 }], 25)).toMatchObject({ ok: false });
    expect(defaultProposal(defaults, [{ role: "user", mode: "margin_percent", value: 20 }], 25)).toMatchObject({ ok: true, proposal: { request: { path: "/margins/default", body: { margins: { ...defaults, user: pct(20) } } } } });
  });
});
