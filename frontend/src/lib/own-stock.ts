// A bot owner's own products (their own uploaded keys) as the website shows and edits them. The server checks the same rules again
// on every save (`cleanKeys` and the inputs in server/src/bot/own-stock.js); keep the two in step.
export const OWN_LIMITS = { products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 };
export type OwnLimits = typeof OWN_LIMITS;
export type OwnPlan = { id: string; label: string; price: number; stock: number; sold: number };
// hidden comes from a server that knows Hide for own products; an older server sends none.
export type OwnProduct = { id: string; name: string; hidden?: boolean; plans: OwnPlan[] };
// bulk and dup_alert come from a server that knows "Add many plans" and the Duplicate alert switch; key_history from one that knows
// "Your stock" (View keys with the sold keys, and keys of your own on a plan from the shop). An older server sends none of them.
/** Saved keys whose plan is not on the bot's list now (deleted, switched off or loaded again in the shop). label is empty when only the product name is known. */
export type StrayStock = { id: string; product: string; label: string; stock: number };
export const strayTitle = (s: Pick<StrayStock, "product" | "label">): string => (s.label ? `${s.product} — ${s.label}` : s.product);
// stray comes from a server that finds such keys; an older server sends none.
export type OwnData = { stray?: StrayStock[]; limits?: OwnLimits; bulk?: boolean; dup_alert?: boolean; key_history?: boolean; products: OwnProduct[] };
/** A key the Duplicate alert stopped: kind "stock" = the bot already holds it (sold or unsold), "list" = typed more than once. */
export type Duplicate = { key: string; kind: "stock" | "list"; where: string };
export type NewPlan = { label: string; price: number; reseller_price: number };
export type OwnKey = { id: string; key: string };
/** One key in View keys: still in stock, or sold with when it was sold and who bought it. */
export type StockKey = { id: string; key: string; sold: boolean; added_at?: string; sold_at?: string | null; user_id?: string; name?: string; username?: string; price?: number; paid_by?: string };
/** One page of View keys. The server sends keys in stock first (oldest first, the order they are sold in), then sold keys, newest sale first. */
// clear_sold comes from a server that can clear sold keys from this list; an older server sends none and the Clear buttons stay away.
export type StockHistory = { available: number; sold: number; total: number; page: number; limit: number; clear_sold?: boolean; keys: StockKey[] };
export const HISTORY_PAGE = 20;
/** Who bought a sold key, in one line: name, @username and Telegram ID, whatever of them is known. */
export function buyerText(key: Pick<StockKey, "name" | "username" | "user_id">): string {
  const parts = [key.name?.trim(), key.username ? `@${key.username}` : "", key.user_id ? `ID ${key.user_id}` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Unknown buyer";
}

const NAME_MAX = 60;
const PRICE_MAX = 9999999;

/** The pasted keys as they are sent: one per line, trimmed, empty lines dropped, each once. */
export const tidyKeys = (text: string): string[] => [...new Set(text.split(/\r?\n/).map((k) => k.trim()).filter(Boolean))];

/** The pasted keys with repeats kept (for the Duplicate alert switch): one per line, trimmed, empty lines dropped. */
export const rawKeys = (text: string): string[] => text.split(/\r?\n/).map((k) => k.trim()).filter(Boolean);
/** How many lines repeat an earlier line of the list, whatever the letter case. */
export function repeatCount(keys: string[]): number {
  return keys.length - new Set(keys.map((k) => k.toLowerCase())).size;
}
/** The pasted text without the duplicates the server named: a key the bot already holds goes altogether, a key typed several times stays once. */
export function withoutDuplicates(text: string, found: Duplicate[]): string {
  const held = new Set(found.filter((d) => d.kind === "stock").map((d) => d.key.toLowerCase()));
  const seen = new Set<string>();
  return rawKeys(text).filter((k) => { const low = k.toLowerCase(); if (held.has(low) || seen.has(low)) return false; seen.add(low); return true; }).join("\n");
}

/** What is wrong with the pasted keys, in the owner's words, or null when they can be added. */
export function keysProblem(keys: string[], limits: OwnLimits = OWN_LIMITS): string | null {
  if (!keys.length) return "Paste at least one key, one per line";
  if (keys.length > limits.upload) return `Add at most ${limits.upload} keys at a time`;
  if (keys.some((k) => k.length > limits.key_length)) return `A key can be at most ${limits.key_length} characters long`;
  return null;
}

/** A typed price in rupees: empty means 0, anything that is not a number is NaN. */
export function typedPrice(typed: string): number {
  const text = typed.trim();
  if (text === "") return 0;
  const value = Number(text);
  return Number.isFinite(value) ? value : Number.NaN;
}

const nameProblem = (name: string, what: string, example: string): string | null => {
  if (!name.trim()) return `Write a ${what} name, like ${example}`;
  if (name.trim().length > NAME_MAX) return `A ${what} name can be at most ${NAME_MAX} characters long`;
  return null;
};

/** What is wrong with a new plan, or null. The reseller price is optional; a plan needs a selling price above 0 so customers see it. */
export function planProblem(label: string, price: string, resellerPrice: string): string | null {
  const name = nameProblem(label, "plan", "1 Day");
  if (name) return name;
  const user = typedPrice(price), reseller = typedPrice(resellerPrice);
  if (!(user > 0)) return "Enter the selling price (₹), above 0";
  if (user > PRICE_MAX) return `A price can be at most ₹${PRICE_MAX}`;
  if (!(reseller >= 0) || reseller > PRICE_MAX) return `The reseller price must be between 0 and ₹${PRICE_MAX}`;
  return null;
}

/** What is wrong with a new product and its first plan, or null. */
export function productProblem(name: string, label: string, price: string, resellerPrice: string, have: OwnProduct[] = [], limits: OwnLimits = OWN_LIMITS): string | null {
  const problem = nameProblem(name, "product", "Drop Client");
  if (problem) return problem;
  if (have.length >= limits.products) return `You can have at most ${limits.products} products of your own`;
  if (have.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())) return "You already have a product with this name";
  return planProblem(label, price, resellerPrice);
}

/** What is wrong with one more plan on a product, or null. */
export function addPlanProblem(product: OwnProduct, label: string, price: string, resellerPrice: string, limits: OwnLimits = OWN_LIMITS): string | null {
  if (product.plans.length >= limits.plans) return `A product can have at most ${limits.plans} plans`;
  if (product.plans.some((pl) => pl.label.toLowerCase() === label.trim().toLowerCase())) return "This product already has a plan with this name";
  return planProblem(label, price, resellerPrice);
}

// One plan per line: "7 Days - 500 | 400" = name, user price, reseller price (optional). The name may hold a dash itself.
const PLAN_LINE = /^(.+?)\s*[-–—=:]\s*₹?\s*(\d+(?:\.\d{1,2})?)\s*(?:\|\s*₹?\s*(\d+(?:\.\d{1,2})?))?\s*$/;
/** The typed lines of "Add many plans" as plans, or what is wrong with them. Checks the same rules the server checks for the whole list. */
export function parsePlanLines(text: string, product: OwnProduct, limits: OwnLimits = OWN_LIMITS): { plans: NewPlan[]; problem: string | null } {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const plans: NewPlan[] = [];
  const fail = (problem: string) => ({ plans, problem });
  if (!lines.length) return fail("Write at least one plan, like 7 Days - 500 | 400");
  for (const [i, line] of lines.entries()) {
    const found = PLAN_LINE.exec(line);
    if (!found) return fail(`Line ${i + 1}: write it like 7 Days - 500 | 400 (name - user price | reseller price)`);
    const label = (found[1] ?? "").trim(), price = found[2] ?? "", reseller = found[3] ?? "";
    const problem = planProblem(label, price, reseller);
    if (problem) return fail(`Line ${i + 1}: ${problem}`);
    const low = label.toLowerCase();
    if (plans.some((pl) => pl.label.toLowerCase() === low)) return fail(`Line ${i + 1}: "${label}" is in your list twice`);
    if (product.plans.some((pl) => pl.label.toLowerCase() === low)) return fail(`Line ${i + 1}: this product already has a plan named "${label}"`);
    plans.push({ label, price: typedPrice(price), reseller_price: typedPrice(reseller) });
  }
  if (product.plans.length + plans.length > limits.plans) return fail(`A product can have at most ${limits.plans} plans (it has ${product.plans.length} now)`);
  return { plans, problem: null };
}
