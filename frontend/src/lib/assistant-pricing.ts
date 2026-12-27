// What the admin assistant may propose about prices, worked out here and never by the model: the exact request the admin
// confirms, and the before/after prices shown on the confirmation card. The sums are the shop's own (src/lib/margins.ts).
import { z } from "zod";
import { MARGIN_ROLES, marginText, roleMoney, rolePrice, type Margin, type MarginRole, type Margins, type PricedPlan, type PricedProduct } from "./margins";

export type PriceAsk = { role: MarginRole; mode: "selling_price" | "margin_percent" | "margin_fixed" | "remove"; value?: number | undefined };
const marginSchema = z.object({ kind: z.enum(["pct", "fixed"]), value: z.number() });
const own = marginSchema.exactOptional();
const marginsSchema = z.object({ user: own, reseller: own, pro: own, bot: own, bot_reseller: own });
const pricesSchema = z.object({ user: z.number().nullable(), reseller: z.number().nullable(), pro: z.number().nullable(), bot: z.number().nullable(), bot_reseller: z.number().nullable() });
/** What the assistant reads from the API server, checked before it is used in a sum. */
export const pricingInfoSchema = z.looseObject({ default: marginsSchema.nullable(), inrPerUsd: z.number() });
export const pricedProductsSchema = z.looseObject({ total: z.number().exactOptional(), data: z.array(z.looseObject({
  id: z.string(), name: z.string(), source: z.string(), active: z.boolean(), disabled: z.boolean(), awaiting_margin: z.boolean(), margins: marginsSchema.nullable(),
  plans: z.array(z.looseObject({ id: z.string(), label: z.string(), cost_cents: z.number(), margins: marginsSchema.nullable(), prices: pricesSchema })) })) });
export const marginChangeSchema = z.object({ plans: z.number(), changed: z.number(), up: z.number(), down: z.number(), opened: z.number().exactOptional(), dry: z.boolean() });

const lineSchema = z.object({ what: z.string(), role: z.string(), before: z.string(), after: z.string(), margin: z.string() });
export const proposalSchema = z.object({
  id: z.string(), title: z.string(), lines: z.array(lineSchema), note: z.string(),
  request: z.object({ method: z.literal("PUT"), path: z.string().regex(/^\/margins(\/[a-zA-Z0-9-]+)+$/), body: z.object({ margins: marginsSchema.nullable() }) }),
});
export type ProposalLine = z.infer<typeof lineSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
/** One line of the assistant's streamed answer. */
export const assistantEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), delta: z.string() }),
  z.object({ type: z.literal("tool"), id: z.string(), name: z.string(), label: z.string(), state: z.enum(["running", "done", "failed"]), input: z.unknown().exactOptional() }),
  z.object({ type: z.literal("proposal"), proposal: proposalSchema }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("done") }),
]);
export type AssistantEvent = z.infer<typeof assistantEventSchema>;
export type Proposed = { ok: true; proposal: Omit<Proposal, "id" | "note"> } | { ok: false; error: string };

const roleName = (role: MarginRole) => MARGIN_ROLES.find((r) => r.id === role)?.name ?? role;
const bad = (error: string): Proposed => ({ ok: false, error });

/** One ask as a margin. `cost` is the plan's supplier price in cents, or null where there is no single cost to subtract from. */
function askMargin(ask: PriceAsk, cost: number | null, rate: number): Margin | null | string {
  const name = roleName(ask.role), bot = ask.role.startsWith("bot"), value = ask.value;
  if (ask.mode === "remove") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return `${name}: the value must be 0 or more.`;
  if (ask.mode === "margin_percent") return value <= 1000 ? { kind: "pct", value } : `${name}: a percentage margin can be at most 1000%.`;
  if (ask.mode === "margin_fixed") return value <= 1000000 ? { kind: "fixed", value: Number(value.toFixed(2)) } : `${name}: the amount is too large.`;
  if (cost === null) return `${name}: a selling price needs one plan. Set it plan by plan, or give a margin instead.`;
  if (bot && !(rate > 0)) return `${name}: bot prices are in rupees and the ₹ for $1 rate is not set in Settings.`;
  const base = bot ? Math.round(cost * rate) : cost, price = Math.round(value * 100);
  // Owner's rule: nothing sells below cost.
  if (price < base) return `${name}: ${roleMoney(ask.role, price)} is below the cost of ${roleMoney(ask.role, base)}. Nothing sells below cost.`;
  return { kind: "fixed", value: (price - base) / 100 };
}

function apply(own: Margins | null, asks: PriceAsk[], cost: number | null, rate: number): { margins: Margins; roles: MarginRole[] } | string {
  if (!asks.length) return "Say which role to change.";
  const margins: Margins = { ...own }, roles: MarginRole[] = [];
  for (const ask of asks) {
    const m = askMargin(ask, cost, rate);
    if (typeof m === "string") return m;
    if (m) margins[ask.role] = m; else delete margins[ask.role];
    if (!roles.includes(ask.role)) roles.push(ask.role);
  }
  return { margins, roles };
}
const line = (what: string, role: MarginRole, plan: PricedPlan, effective: Margins, rate: number): ProposalLine => {
  const m = effective[role];
  return { what, role: roleName(role), before: roleMoney(role, plan.prices[role]), after: roleMoney(role, rolePrice(plan.cost_cents, role, m, rate)), margin: m ? marginText(role, m, rate) : "no margin" };
};

/** One plan's own margin. A selling price becomes a fixed margin: price - the plan's cost. */
export function planProposal(product: PricedProduct, plan: PricedPlan, asks: PriceAsk[], defaults: Margins, rate: number): Proposed {
  const next = apply(plan.margins, asks, plan.cost_cents, rate);
  if (typeof next === "string") return bad(next);
  const effective = { ...defaults, ...product.margins, ...next.margins };
  return { ok: true, proposal: { title: `${product.name} · ${plan.label}`, lines: next.roles.map((role) => line(plan.label, role, plan, effective, rate)),
    request: { method: "PUT", path: `/margins/plans/${plan.id}`, body: { margins: Object.keys(next.margins).length ? next.margins : null } } } };
}
/** A product's own margin, for every plan of it that has none of its own. A selling price is possible only with a single plan. */
export function productProposal(product: PricedProduct, asks: PriceAsk[], defaults: Margins, rate: number): Proposed {
  const only = product.plans.length === 1 ? product.plans[0] : undefined;
  const next = apply(product.margins, asks, only ? only.cost_cents : null, rate);
  if (typeof next === "string") return bad(next);
  const lines = product.plans.flatMap((plan) => next.roles.filter((role) => !plan.margins?.[role]).map((role) => line(plan.label, role, plan, { ...defaults, ...next.margins, ...plan.margins }, rate)));
  return { ok: true, proposal: { title: `${product.name} · all plans`, lines,
    request: { method: "PUT", path: `/margins/products/${product.id}`, body: { margins: Object.keys(next.margins).length ? next.margins : null } } } };
}
/** The default margin for everything without its own. Margins only: there is no single cost to take a selling price from. */
export function defaultProposal(current: Margins | null, asks: PriceAsk[], rate: number): Proposed {
  if (asks.some((a) => a.mode === "remove")) return bad("The default margin cannot be removed, only changed.");
  const next = apply(current, asks, null, rate);
  if (typeof next === "string") return bad(next);
  for (const role of ["user", "reseller", "pro"] as const) if (!next.margins[role]) return bad(`The default needs a ${roleName(role)} margin too.`);
  const text = (m: Margin | undefined, role: MarginRole) => (m ? marginText(role, m, rate) : "none");
  return { ok: true, proposal: { title: "Default margin (everything without its own margin)",
    lines: next.roles.map((role) => ({ what: "Default", role: roleName(role), before: text(current?.[role], role), after: text(next.margins[role], role), margin: text(next.margins[role], role) })),
    request: { method: "PUT", path: "/margins/default", body: { margins: next.margins } } } };
}
