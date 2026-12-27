// Bulk price update from typed lines, without the assistant: `product | plan | role=value | role=value`.
// Owner's format (2026-12-27): `=` is a selling price, `=+` is a margin, a percentage is always a margin, `clear` removes the role's
// own margin; a product and a plan are found by a few letters of their name, never by the exact name.
// The request and the before/after prices come from the same builders the assistant uses (assistant-pricing.ts), so the sums are the shop's own.
import { defaultProposal, planProposal, productProposal, type PriceAsk, type Proposal, type ProposalLine, type Proposed } from "./assistant-pricing";
import { MARGIN_ROLES, type MarginRole, type Margins, type PricedPlan, type PricedProduct } from "./margins";

export type BulkLine = { n: number; raw: string; product: string; plan: string; asks: PriceAsk[]; error: string };
export type BulkChange = { title: string; lines: ProposalLine[]; request: Proposal["request"] };
export type BulkRow = { n: number; raw: string } & (
  | { state: "ok"; changes: BulkChange[] }
  | { state: "error" | "skip"; message: string }
  | { state: "choose"; of: "product" | "plan"; message: string; choices: { id: string; label: string }[] });
/** The product or plan the admin picked for a line whose words fit several. */
export type BulkPicks = Record<number, { product?: string; plan?: string }>;

/**
 * The example lines. `one` (owner's rule 2026-12-27): the product is picked once above the box, so a line starts with the plan;
 * otherwise every line names its product. `first` and `second` are two plans to write into it.
 */
export function bulkExample(one: boolean, product = "alpha", first = "7", second = "30"): string {
  const p = one ? "" : `${product} | `;
  return [
    "# = is a selling price, =+ is a margin",
    `${p}${first} | user=250₹ | reseller=230₹ | pro=210₹`,
    "# only the bot prices",
    `${p}${first} | bot=260₹ | bot_reseller=240₹`,
    "# margins in %, $ or ₹",
    `${p}${second} | user=+20% | reseller=+0.50$ | bot=+40₹`,
    "# every plan of the product, one by one",
    `${p}all | user=+15%`,
    "# no plan: the product's own margin",
    `${p}user=+20% | reseller=+15%`,
    "# back to the margin above",
    `${p}${first} | user=clear`,
    ...(one ? [] : ["# the default margin for everything", "default | user=+20% | reseller=+12% | pro=+8%"]),
  ].join("\n");
}

const ROLE_OF: Record<string, MarginRole> = {
  u: "user", user: "user", users: "user", r: "reseller", res: "reseller", reseller: "reseller", p: "pro", pro: "pro", proreseller: "pro", resellerpro: "pro",
  b: "bot", bot: "bot", botuser: "bot", br: "bot_reseller", botres: "bot_reseller", botreseller: "bot_reseller",
};
const REMOVE = new Set(["clear", "remove", "none", "x", "-"]);
const roleName = (role: MarginRole) => MARGIN_ROLES.find((r) => r.id === role)?.name ?? role;

/** One `role=value`. No `+` is a selling price, `+` is a margin; a shop amount must say its money, a bot amount is always rupees. */
function readValue(role: MarginRole, typed: string): PriceAsk | string {
  const name = roleName(role);
  let t = typed.toLowerCase().replace(/[\s,]+/g, "");
  if (REMOVE.has(t)) return { role, mode: "remove" };
  const margin = t.startsWith("+");
  if (margin) t = t.slice(1);
  const take = (words: RegExp) => { const next = t.replace(words, ""); const had = next !== t; t = next; return had; };
  // Dollars before rupees: "dollars" holds the letters "rs".
  const percent = take(/%|percent|pct/g), dollars = take(/\$|usd|dollars?/g), rupees = take(/₹|rupees?|rs\.?|inr/g);
  if (!/^\d+(\.\d+)?$/.test(t) || Number(percent) + Number(dollars) + Number(rupees) > 1) return `${name}: cannot read "${typed.trim()}".`;
  const value = Number(t);
  if (percent) return { role, mode: "margin_percent", value };
  if (!dollars && !rupees && !role.startsWith("bot")) return `${name}: add $ or ₹ to ${t}, so it is not guessed.`;
  return { role, mode: margin ? "margin_fixed" : "selling_price", value, unit: dollars ? "usd" : "inr" };
}

/**
 * The typed text as lines. Empty lines and lines that start with # are left out; `n` is the line's number in the box.
 * `one`: the product is picked above the box, so the only word of a line is its plan, and a line without a word is the product's own margin.
 */
export function parseBulk(text: string, one = false): BulkLine[] {
  const out: BulkLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const words: string[] = [], asks: PriceAsk[] = [];
    let error = "";
    for (const part of line.split("|")) {
      const seg = part.trim();
      if (!seg) continue;
      if (!seg.includes("=")) { words.push(seg); continue; }
      const tidy = seg.replace(/\s*=\s*/g, "=").replace(/\+\s+/g, "+").replace(/([\d.])\s+(?=[%$₹]|rs\b|inr\b|usd\b)/gi, "$1");
      const pairs = [...tidy.matchAll(/([A-Za-z_ ]+?)=(\S+)/g)];
      if (!pairs.length) error ||= `Cannot read "${seg}".`;
      for (const [, key = "", value = ""] of pairs) {
        const role = ROLE_OF[key.toLowerCase().replace(/[^a-z]/g, "")];
        if (!role) { error ||= `"${key.trim()}" is not a role. Use user, reseller, pro, bot or bot_reseller.`; continue; }
        if (asks.some((a) => a.role === role)) { error ||= `${roleName(role)} is on this line twice.`; continue; }
        const ask = readValue(role, value);
        if (typeof ask === "string") error ||= ask; else asks.push(ask);
      }
    }
    if (!error && !one && !words.length) error = "Start the line with a product name, or with default.";
    if (!error && words.length > (one ? 1 : 2)) error = `Too many parts without =. A line is: ${one ? "" : "product | "}plan | role=value.`;
    if (!error && !asks.length) error = "Nothing to set. Add for example user=250₹ or user=+20%.";
    out.push({ n: index + 1, raw: line, product: one ? "" : words[0] ?? "", plan: (one ? words[0] : words[1]) ?? "", asks, error });
  });
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const UNITS: [RegExp, number][] = [[/^(d|day|days)$/, 1], [/^(w|wk|week|weeks)$/, 7], [/^(m|mo|mon|month|months)$/, 30], [/^(y|yr|year|years)$/, 365]];
/** A length of time in days: "7", "7d", "1 month", "1y". `whole` asks that the text is nothing else. */
function span(text: string, whole: boolean): number | null {
  for (const m of text.matchAll(whole ? /^(\d+)\s*([a-z]*)$/g : /(\d+)\s*([a-z]+)/g)) {
    const count = Number(m[1]), unit = m[2] ?? "";
    const days = unit ? UNITS.find(([re]) => re.test(unit))?.[1] : 1;
    if (days) return days === 30 && count === 12 ? 365 : count * days;
  }
  return null;
}
/** How well typed words fit a name: 4 the same, 3 the same length of time, 2 every word starts a word of the name, 1 every word is somewhere in it, 0 no fit. A number must be a number of the name. */
function fit(keyword: string, name: string, timed: boolean): number {
  const k = norm(keyword), n = norm(name);
  if (!k) return 0;
  if (k === n) return 4;
  if (timed) { const want = span(k, true); if (want !== null && want === span(n, false)) return 3; }
  const words = n.split(" "), numbers: string[] = n.match(/\d+/g) ?? [], joined = n.replaceAll(" ", "");
  let starts = true;
  for (const t of k.split(" ")) {
    if (/^\d+$/.test(t)) { if (!numbers.includes(t)) return 0; continue; }
    if (!joined.includes(t)) return 0;
    if (!words.some((w) => w.startsWith(t))) starts = false;
  }
  return starts ? 2 : 1;
}
/** The names that fit best. More than one means the admin has to pick. */
function best<T>(keyword: string, items: readonly T[], name: (item: T) => string, timed = false): T[] {
  let top = 1, found: T[] = [];
  for (const item of items) {
    const score = fit(keyword, name(item), timed);
    if (score > top) { top = score; found = [item]; } else if (score === top) found.push(item);
  }
  return found;
}
const several = (keyword: string, count: number, word: string) => `"${keyword}" fits ${count} ${word}s. Pick one${count > 12 ? ", or search for it" : ""}.`;
/** Products whose name holds any one of the typed words (two letters or more, or a number of the name). */
function partly(keyword: string, catalog: readonly PricedProduct[]): PricedProduct[] {
  const words = norm(keyword).split(" ").filter((w) => w.length > 1);
  if (!words.length) return [];
  return catalog.filter((p) => { const joined = norm(p.name).replaceAll(" ", ""); return words.some((w) => joined.includes(w)); });
}
/** The search inside a line: products whose name holds every typed word, or with none of those, any of the words. */
export function searchProducts(catalog: readonly PricedProduct[], text: string, limit = 12): { id: string; label: string }[] {
  const words = norm(text).split(" ").filter(Boolean);
  if (!words.length) return [];
  const every = catalog.filter((p) => { const joined = norm(p.name).replaceAll(" ", ""); return words.every((w) => joined.includes(w)); });
  return (every.length ? every : partly(text, catalog)).slice(0, limit).map((p) => ({ id: p.id, label: p.name }));
}

/**
 * Every line as what it will do: the requests with their before/after prices, or why not. Roles that are not ticked are left out of a line.
 * Lines are worked out in order, so a default or product margin set higher up is what the lines below it count with.
 * `only`: every line is for this product (lines read with `parseBulk(text, true)`).
 */
export function resolveBulk(lines: readonly BulkLine[], catalog: readonly PricedProduct[], defaults: Margins | null, rate: number, roles: ReadonlySet<MarginRole>, picks: BulkPicks = {}, only?: PricedProduct): BulkRow[] {
  let general = defaults;
  const productOwn = new Map<string, Margins | null>(), seen = new Map<string, number>();
  return lines.map((l): BulkRow => {
    const at = { n: l.n, raw: l.raw };
    const no = (message: string): BulkRow => ({ ...at, state: "error", message });
    if (l.error) return no(l.error);
    const asks = l.asks.filter((a) => roles.has(a.role));
    if (!asks.length) return { ...at, state: "skip", message: "Skipped: none of its roles is ticked above." };
    const finish = (results: Proposed[], names: string[] = []): BulkRow => {
      const changes: BulkChange[] = [];
      for (const [i, r] of results.entries()) {
        if (!r.ok) return no(names[i] ? `${names[i]}: ${r.error}` : r.error);
        const earlier = seen.get(r.proposal.request.path);
        if (earlier !== undefined) return no(`Line ${earlier} already changes ${r.proposal.title}. Put all its roles on one line.`);
        changes.push(r.proposal);
      }
      for (const c of changes) seen.set(c.request.path, l.n);
      return { ...at, state: "ok", changes };
    };
    if (!only && norm(l.product) === "default") {
      if (l.plan) return no("The default margin has no plan. Write: default | user=+20%.");
      const row = finish([defaultProposal(general, asks, rate)]);
      if (row.state === "ok") general = row.changes[0]?.request.body.margins ?? general;
      return row;
    }
    if (!general) return no("Save the default margin first (a line that starts with default, or the box above).");
    const products = only ? [] : best(l.product, catalog, (p) => p.name);
    const picked = picks[l.n];
    // A product the admin picked wins, also one found with the search that the typed words do not fit.
    const found = only ?? catalog.find((p) => p.id === picked?.product) ?? (products.length === 1 ? products[0] : undefined);
    if (!found) {
      const part = products.length ? [] : partly(l.product, catalog);
      const message = products.length ? several(l.product, products.length, "product")
        : part.length ? `No product has all of "${l.product}". ${part.length === 1 ? "This one has" : "These have"} a part of it. Pick one, or search for it.`
        : `No product fits "${l.product}". Search for it and pick one.`;
      return { ...at, state: "choose", of: "product", message, choices: (products.length ? products : part).slice(0, 12).map((p) => ({ id: p.id, label: p.name })) };
    }
    const product: PricedProduct = productOwn.has(found.id) ? { ...found, margins: productOwn.get(found.id) ?? null } : found;
    if (!l.plan) {
      // One product for the whole box: its own margin goes on one line only.
      const row = finish([productProposal(product, asks, general, rate)]);
      if (row.state === "ok") productOwn.set(product.id, row.changes[0]?.request.body.margins ?? null);
      return row;
    }
    let plans: PricedPlan[];
    if (["all", "*"].includes(norm(l.plan) || l.plan.trim())) plans = product.plans;
    else {
      const fits = best(l.plan, product.plans, (p) => p.label, true);
      const one = product.plans.find((p) => p.id === picked?.plan) ?? (fits.length === 1 ? fits[0] : undefined);
      if (!one) {
        if (!product.plans.length) return no(`${product.name} has no plans.`);
        const message = fits.length ? several(l.plan, fits.length, `plan of ${product.name}`) : `${product.name} has no plan that fits "${l.plan}". Pick one of its plans.`;
        return { ...at, state: "choose", of: "plan", message, choices: (fits.length ? fits : product.plans).slice(0, 12).map((p) => ({ id: p.id, label: p.label })) };
      }
      plans = [one];
    }
    const general_ = general;
    return finish(plans.map((plan) => planProposal(product, plan, asks, general_, rate)), plans.length > 1 ? plans.map((p) => p.label) : []);
  });
}
