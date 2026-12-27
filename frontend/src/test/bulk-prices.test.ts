import { describe, expect, it } from "vitest";
import { bulkExample, parseBulk, resolveBulk, searchProducts } from "@/lib/bulk-prices";
import type { MarginRole, PricedProduct } from "@/lib/margins";

const pct = (value: number) => ({ kind: "pct" as const, value });
const defaults = { user: pct(10), reseller: pct(10), pro: pct(10), bot: pct(10), bot_reseller: pct(10) };
const plan = (id: string, label: string, cost: number) => ({ id, label, cost_cents: cost, margins: null, prices: { user: Math.round(cost * 1.1), reseller: Math.round(cost * 1.1), pro: Math.round(cost * 1.1), bot: null, bot_reseller: null } });
const product = (id: string, name: string, plans: ReturnType<typeof plan>[]): PricedProduct => ({ id, name, source: "upstream", active: true, disabled: false, awaiting_margin: false, margins: null, plans });
// Alpha VPN: 7 Days costs $2.00, 1 Month costs $6.00. The rate is ₹25 for $1.
const shop = [product("p1", "Alpha VPN", [plan("a7", "7 Days", 200), plan("a30", "1 Month", 600)]), product("p2", "CapCut Pro", [plan("c7", "7 Days", 100), plan("c70", "70 Days", 900)]), product("p3", "CapCut Team", [plan("t1", "1 Year", 5000)])];
const every = new Set<MarginRole>(["user", "reseller", "pro", "bot", "bot_reseller"]);
const run = (text: string, roles = every, picks = {}) => resolveBulk(parseBulk(text), shop, defaults, 25, roles, picks);
const body = (text: string, roles = every) => { const row = run(text, roles)[0]; return row?.state === "ok" ? row.changes.map((c) => [c.request.path, c.request.body.margins]) : row; };

describe("Bulk price update lines (owner's format)", () => {
  it("= is a selling price: ₹75 for a plan that costs ₹50 becomes a $1.00 margin, shown in $ and ₹", () => {
    const row = run("alpha | 7 | user=75₹")[0];
    expect(row).toMatchObject({ state: "ok", changes: [{ title: "Alpha VPN · 7 Days", request: { path: "/margins/plans/a7", body: { margins: { user: { kind: "fixed", value: 1 } } } }, lines: [{ before: "$2.20 (₹55.00)", after: "$3.00 (₹75.00)" }] }] });
  });
  it("=+ is a margin, in rupees, dollars or percent", () => {
    expect(body("alpha | 7 | user=+10₹ | reseller=+0.50$ | pro=+20%")).toEqual([["/margins/plans/a7", { user: { kind: "fixed", value: 0.4 }, reseller: { kind: "fixed", value: 0.5 }, pro: pct(20) }]]);
  });
  it("a percentage is a margin even without the +", () => {
    expect(body("alpha | 7 | user=20%")).toEqual([["/margins/plans/a7", { user: pct(20) }]]);
  });
  it("one line can change only the bot prices, always in rupees: cost ₹50, sell at ₹75 and +₹15", () => {
    expect(body("alpha | 7 | bot=75₹ | bot_reseller=+15")).toEqual([["/margins/plans/a7", { bot: { kind: "fixed", value: 25 }, bot_reseller: { kind: "fixed", value: 15 } }]]);
  });
  it("finds a product and a plan by a few letters, not the exact name: cap t | 1y, alpha | 1m", () => {
    expect(body("cap t | 1y | user=+5%")).toEqual([["/margins/plans/t1", { user: pct(5) }]]);
    expect(body("ALPHA | 1m | user=+5%")).toEqual([["/margins/plans/a30", { user: pct(5) }]]);
    expect(body("pha | 30d | user=+5%")).toEqual([["/margins/plans/a30", { user: pct(5) }]]);
  });
  it("a number means that number: 7 is 7 Days, never 70 Days", () => {
    expect(body("capcut pro | 7 | user=+5%")).toEqual([["/margins/plans/c7", { user: pct(5) }]]);
  });
  it("words that fit several products ask which one, and the pick is used", () => {
    expect(run("cap | 7 | user=+5%")[0]).toMatchObject({ state: "choose", of: "product", choices: [{ id: "p2", label: "CapCut Pro" }, { id: "p3", label: "CapCut Team" }] });
    expect(run("cap | 7 | user=+5%", every, { 1: { product: "p2" } })[0]).toMatchObject({ state: "ok", changes: [{ request: { path: "/margins/plans/c7" } }] });
  });
  it("a role that is not ticked is not touched, even when the line names it", () => {
    expect(body("alpha | 7 | user=+5% | bot=+40₹", new Set<MarginRole>(["bot"]))).toEqual([["/margins/plans/a7", { bot: { kind: "fixed", value: 40 } }]]);
    expect(run("alpha | 7 | user=+5%", new Set<MarginRole>(["bot"]))[0]).toMatchObject({ state: "skip" });
  });
  it("refuses a price below cost and an amount without its money, and still does the other lines", () => {
    const rows = run("alpha | 7 | user=40₹\nalpha | 7 | reseller=3\nalpha | 1m | user=+5%");
    expect(rows.map((r) => r.state)).toEqual(["error", "error", "ok"]);
    expect(rows[1]).toMatchObject({ message: expect.stringContaining("$ or ₹") });
  });
  it("clear removes the role's own margin; no plan sets the product's margin; all does every plan", () => {
    expect(body("alpha | 7 | user=clear")).toEqual([["/margins/plans/a7", null]]);
    expect(body("alpha | user=+20%")).toEqual([["/margins/products/p1", { user: pct(20) }]]);
    expect(body("alpha | all | user=+20%")).toEqual([["/margins/plans/a7", { user: pct(20) }], ["/margins/plans/a30", { user: pct(20) }]]);
  });
  it("the default margin is one line too, and lines under it count with it", () => {
    const rows = run("default | user=+50%\ncap t | 1y | reseller=+1%");
    expect(rows[0]).toMatchObject({ state: "ok", changes: [{ request: { path: "/margins/default", body: { margins: { ...defaults, user: pct(50) } } } }] });
  });
  it("a second line for the same plan is refused instead of overwriting the first", () => {
    expect(run("alpha | 7 | user=+5%\nalpha vpn | 7d | reseller=+5%").map((r) => r.state)).toEqual(["ok", "error"]);
  });
  it("skips empty lines and # notes, and keeps the box's line numbers", () => {
    expect(parseBulk("# note\n\nalpha | 7 | user=+5%").map((l) => l.n)).toEqual([3]);
  });
  it("words that fit no product whole list the products that hold one of the words", () => {
    expect(run("capcut gold | 7 | user=+5%")[0]).toMatchObject({ state: "choose", of: "product", choices: [{ id: "p2", label: "CapCut Pro" }, { id: "p3", label: "CapCut Team" }] });
  });
  it("words that fit nothing leave the line open for a search, and a product picked from the search is used", () => {
    expect(run("zzz | 7 | user=+5%")[0]).toMatchObject({ state: "choose", of: "product", choices: [] });
    expect(searchProducts(shop, "team")).toEqual([{ id: "p3", label: "CapCut Team" }]);
    expect(run("zzz | 7 | user=+5%", every, { 1: { product: "p1" } })[0]).toMatchObject({ state: "ok", changes: [{ request: { path: "/margins/plans/a7" } }] });
  });
  it("a plan that fits nothing offers the product's plans", () => {
    expect(run("alpha | 99 | user=+5%")[0]).toMatchObject({ state: "choose", of: "plan", choices: [{ id: "a7", label: "7 Days" }, { id: "a30", label: "1 Month" }] });
  });
  it("one product for the whole box: a line starts with the plan, no word is the product's own margin, and its example is all good lines", () => {
    const alpha = shop[0]!;
    const one = (text: string) => resolveBulk(parseBulk(text, true), [alpha], defaults, 25, every, {}, alpha);
    const paths = (text: string) => one(text).map((r) => (r.state === "ok" ? r.changes.map((c) => c.request.path) : r.state));
    expect(paths("7 | user=75₹\n1m | user=+5%\nuser=+20%")).toEqual([["/margins/plans/a7"], ["/margins/plans/a30"], ["/margins/products/p1"]]);
    expect(paths("all | user=+5%")).toEqual([["/margins/plans/a7", "/margins/plans/a30"]]);
    // A line written the long way is refused, not guessed.
    expect(one("alpha | 7 | user=+5%")[0]).toMatchObject({ state: "error", message: expect.stringContaining("plan | role=value") });
    expect(one("99 | user=+5%")[0]).toMatchObject({ state: "choose", of: "plan" });
    expect(parseBulk(bulkExample(true), true).filter((l) => l.error)).toEqual([]);
    expect(parseBulk(bulkExample(false)).filter((l) => l.error)).toEqual([]);
  });
});
