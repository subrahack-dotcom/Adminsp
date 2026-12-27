// The admin assistant: reads the shop through the API server with the admin's own session and proposes price changes.
// It never writes anything itself: a change is only a proposal, which the admin confirms on screen; the confirmation is
// then sent by the dashboard like any other save (adminApi).
import { z } from "zod";
import { backendFetch } from "./admin-backend.server";
import { streamGroq, type GroqMessage, type GroqTool } from "./groq.server";
import { defaultProposal, marginChangeSchema, planProposal, pricedProductsSchema, pricingInfoSchema, productProposal, type AssistantEvent, type PriceAsk, type Proposal, type Proposed } from "./assistant-pricing";
import { changeText, MARGIN_ROLES, type Margins } from "./margins";

export type ChatTurn = { role: "user" | "assistant"; text: string };
const MAX_ROUNDS = 8;
const roles = MARGIN_ROLES.map((r) => r.id);
const roleEnum = z.enum(["user", "reseller", "pro", "bot", "bot_reseller"]);

const INSTRUCTIONS = `You are the assistant of the main admin of "Admin Shops", a shop that resells supplier products (license keys) to users, resellers and pro resellers on a website, and through hosted Telegram bots.
Only the main admin talks to you. Answer in the language and script the admin writes in (often Hindi or Hinglish), in short plain words.

Pricing rules of this shop:
- Selling price = supplier cost + margin. A margin is a percentage or a fixed amount. It is resolved default -> product -> plan; the most specific one counts.
- Roles: ${MARGIN_ROLES.map((r) => `${r.id} (${r.name}, in ${r.money})`).join(", ")}. Shop roles are in dollars; bot roles are in rupees.
- Nothing may sell below cost.
- A selling price the admin gives for a plan is stored as that plan's fixed margin (price - cost).
- Money units. The admin gives a value in one of three units, as a margin or as a selling price: percent (margin only), dollars, or rupees. Pass the number exactly as the admin said it and set unit to the money they said: "inr" for rupees / Rs / ₹ / INR / रुपये, "usd" for dollars / $ / USD. NEVER convert between rupees and dollars yourself and never pass a rupee number as dollars: the tool converts at the shop's own rate, and the shop then shows the price in dollars. Bot roles are always rupees ("inr").
- If the admin gives an amount for a shop role without saying dollars or rupees, and it is not clear from earlier in the conversation, ask which one before proposing. Once the admin says "these are rupees" (or dollars), keep that unit for the following amounts until they say otherwise.

How you work:
- Look things up with the tools before answering; never guess a price, cost, id or name.
- You cannot change anything yourself. To change prices call propose_price_change: it shows the admin a confirmation card with Confirm and Cancel. Then say briefly what you proposed and ask them to confirm on the card. Never say a change is done until a note in the conversation says the admin confirmed it.
- When the admin gives a strategy for many products or plans, make one proposal per plan or product (find them first), or one default-margin proposal when it is meant for everything.
- If a tool refuses something, explain why in plain words and offer what is possible.
- Today you can read the shop summary, pricing, users and deposits, and propose price and margin changes. For any other change, say it is not connected to you yet and name the dashboard page where the admin can do it.`;

const TOOLS: GroqTool[] = [
  { type: "function", function: { name: "find_products",
    description: "Search supplier products by name. Returns each product with its id, its plans (id, label, supplier cost in cents, the five current prices, own margins), the shop's default margins and the rupees-per-dollar rate.",
    parameters: { type: "object", properties: { search: { type: "string", description: "Part of the product name; empty for all" }, page: { type: "integer", minimum: 1 }, only_with_own_margin: { type: "boolean" } }, required: ["search"], additionalProperties: false } } },
  { type: "function", function: { name: "shop_info",
    description: "Read one part of the shop: summary (today's numbers), pricing (default margins and counts), users (accounts with balance and tier), deposits.",
    parameters: { type: "object", properties: { section: { type: "string", enum: ["summary", "pricing", "users", "deposits"] }, search: { type: "string" }, page: { type: "integer", minimum: 1 } }, required: ["section"], additionalProperties: false } } },
  { type: "function", function: { name: "propose_price_change",
    description: "Show the admin a confirmation card for a price or margin change. Nothing changes until the admin presses Confirm. target 'plan' needs product_name, product_id and plan_id; 'product' needs product_name and product_id; 'default' needs neither. selling_price works for a plan, or a product with a single plan. Each change carries the value exactly as the admin said it plus its unit; the tool does every currency conversion.",
    parameters: { type: "object", properties: {
      target: { type: "string", enum: ["plan", "product", "default"] },
      product_name: { type: "string" }, product_id: { type: "string" }, plan_id: { type: "string" },
      changes: { type: "array", minItems: 1, items: { type: "object", properties: { role: { type: "string", enum: roles }, mode: { type: "string", enum: ["selling_price", "margin_percent", "margin_fixed", "remove"] }, value: { type: "number", description: "The number as the admin said it, not converted" }, unit: { type: "string", enum: ["usd", "inr", "percent"], description: "The money of value: inr when the admin said rupees/Rs/₹/INR, usd when they said dollars/$; percent for margin_percent. Bot roles: inr." } }, required: ["role", "mode"], additionalProperties: false } },
    }, required: ["target", "changes"], additionalProperties: false } } },
];

const findArgs = z.object({ search: z.string().max(80).default(""), page: z.number().int().min(1).max(500).default(1), only_with_own_margin: z.boolean().default(false) });
const infoArgs = z.object({ section: z.enum(["summary", "pricing", "users", "deposits"]), search: z.string().max(80).default(""), page: z.number().int().min(1).max(500).default(1) });
const proposeArgs = z.object({
  target: z.enum(["plan", "product", "default"]), product_name: z.string().max(120).optional(), product_id: z.string().max(60).optional(), plan_id: z.string().max(60).optional(),
  changes: z.array(z.object({ role: roleEnum, mode: z.enum(["selling_price", "margin_percent", "margin_fixed", "remove"]), value: z.number().optional(), unit: z.enum(["usd", "inr", "percent"]).optional() })).min(1).max(5),
});
const SECTION_PATH = { summary: "/dashboard", pricing: "/margins", users: "/users", deposits: "/deposits" } as const;
const LABEL: Record<string, string> = { find_products: "Looking up products", shop_info: "Reading the shop", propose_price_change: "Preparing a change for you to confirm" };

type Ctx = { token: string; emit: (event: AssistantEvent) => void };
type ToolResult = { output: string; failed?: boolean };

async function read<T>(ctx: Ctx, schema: z.ZodType<T>, path: string, query: Record<string, string> = {}): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const search = Object.keys(query).length ? `?${new URLSearchParams(query).toString()}` : "";
  const result = await backendFetch(`/api/admin${path}${search}`, { method: "GET", token: ctx.token });
  if (!result.ok) return { ok: false, error: result.error };
  const parsed = schema.safeParse(JSON.parse(result.json));
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: "The shop server answered in a form the assistant does not know. The server folder may need its update." };
}
const cut = (text: string) => (text.length > 8000 ? `${text.slice(0, 8000)}… (cut: ask for a narrower search or the next page)` : text);
const fail = (error: string): ToolResult => ({ output: JSON.stringify({ error }), failed: true });

async function propose(ctx: Ctx, raw: unknown): Promise<ToolResult> {
  const args = proposeArgs.safeParse(raw);
  if (!args.success) return fail("The change was not understood. Give target and changes (role, mode, value).");
  const a = { ...args.data, changes: args.data.changes.map((c): PriceAsk => ({ role: c.role, mode: c.mode, value: c.value, unit: c.unit === "percent" ? undefined : c.unit })) };
  const info = await read(ctx, pricingInfoSchema, "/margins");
  if (!info.ok) return fail(info.error);
  const rate = info.data.inrPerUsd;
  let made: Proposed;
  if (a.target === "default") made = defaultProposal(info.data.default, a.changes, rate);
  else {
    if (!info.data.default) return fail("The default margin must be saved first (Pricing page, or propose it with target 'default').");
    if (!a.product_id || !a.product_name) return fail("Give product_name and product_id from find_products.");
    const found = await read(ctx, pricedProductsSchema, "/margins/products", { q: a.product_name, limit: "50" });
    if (!found.ok) return fail(found.error);
    const product = found.data.data.find((p) => p.id === a.product_id);
    if (!product) return fail("That product was not found. Look it up again with find_products.");
    const defaults: Margins = info.data.default;
    if (a.target === "product") made = productProposal(product, a.changes, defaults, rate);
    else {
      const plan = product.plans.find((p) => p.id === a.plan_id);
      if (!plan) return fail("That plan was not found in the product. Look it up again with find_products.");
      made = planProposal(product, plan, a.changes, defaults, rate);
    }
  }
  if (!made.ok) return fail(made.error);
  // The API server works the change out and undoes it: the same refusal and the same numbers that confirming will give.
  const { request } = made.proposal;
  const dry = await backendFetch(`/api/admin${request.path}`, { method: "PUT", token: ctx.token, body: { ...request.body, dry: true } });
  if (!dry.ok) return fail(dry.error);
  const counted = marginChangeSchema.safeParse(JSON.parse(dry.json));
  const note = counted.success ? changeText(counted.data) : "";
  const proposal: Proposal = { ...made.proposal, id: crypto.randomUUID(), note };
  ctx.emit({ type: "proposal", proposal });
  return { output: JSON.stringify({ shown_to_admin: true, waiting_for: "the admin to press Confirm or Cancel on the card", title: proposal.title, lines: proposal.lines, effect: note }) };
}

async function runTool(ctx: Ctx, name: string, raw: unknown): Promise<ToolResult> {
  if (name === "find_products") {
    const a = findArgs.safeParse(raw);
    if (!a.success) return fail("Give a search text.");
    const [info, found] = await Promise.all([
      read(ctx, pricingInfoSchema, "/margins"),
      read(ctx, pricedProductsSchema, "/margins/products", { q: a.data.search, page: String(a.data.page), limit: "10", ...(a.data.only_with_own_margin ? { own: "yes" } : {}) }),
    ]);
    if (!found.ok) return fail(found.error);
    return { output: cut(JSON.stringify({ total: found.data.total, page: a.data.page, rupees_per_dollar: info.ok ? info.data.inrPerUsd : null, default_margins: info.ok ? info.data.default : null,
      note: "cost_cents and shop prices are in US cents; bot prices are in paise. To show the admin a shop price in rupees, multiply dollars by rupees_per_dollar", products: found.data.data })) };
  }
  if (name === "shop_info") {
    const a = infoArgs.safeParse(raw);
    if (!a.success) return fail("Give a section.");
    const paged = a.data.section === "users" || a.data.section === "deposits";
    const result = await read(ctx, z.unknown(), SECTION_PATH[a.data.section], paged ? { q: a.data.search, page: String(a.data.page), limit: "10" } : {});
    return result.ok ? { output: cut(JSON.stringify(result.data)) } : fail(result.error);
  }
  if (name === "propose_price_change") return propose(ctx, raw);
  return fail("Unknown tool.");
}

/** One answer: the model reads with the tools as often as it needs, and everything it says or proposes is sent through `emit`. */
export async function runAssistant(turns: ChatTurn[], token: string, emit: (event: AssistantEvent) => void): Promise<void> {
  const ctx: Ctx = { token, emit };
  const messages: GroqMessage[] = [{ role: "system", content: INSTRUCTIONS }, ...turns.map((t): GroqMessage => ({ role: t.role, content: t.text }))];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { text, calls } = await streamGroq({ messages, tools: TOOLS, onText: (delta) => emit({ type: "text", delta }) });
    if (!calls.length) return;
    messages.push({ role: "assistant", content: text, tool_calls: calls });
    for (const call of calls) {
      const name = call.function.name;
      let args: unknown = {};
      try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* the tool refuses what it cannot read */ }
      const label = LABEL[name] ?? name;
      emit({ type: "tool", id: call.id, name, label, state: "running", input: args });
      let result: ToolResult;
      try { result = await runTool(ctx, name, args); } catch { result = fail("The shop server could not be read. Try again."); }
      emit({ type: "tool", id: call.id, name, label, state: result.failed ? "failed" : "done" });
      messages.push({ role: "tool", tool_call_id: call.id, content: result.output });
    }
  }
  emit({ type: "text", delta: "\n\n(Stopped here: too many steps in one answer. Ask again for the rest.)" });
}
