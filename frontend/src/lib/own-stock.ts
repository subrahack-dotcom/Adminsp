// A bot owner's own products (their own uploaded keys) as the website shows and edits them. The server checks the same rules again
// on every save (`cleanKeys` and the inputs in server/src/bot/own-stock.js); keep the two in step.
export const OWN_LIMITS = { products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 };
export type OwnLimits = typeof OWN_LIMITS;
export type OwnPlan = { id: string; label: string; price: number; stock: number; sold: number };
// hidden comes from a server that knows Hide for own products; an older server sends none.
export type OwnProduct = { id: string; name: string; hidden?: boolean; plans: OwnPlan[] };
export type OwnData = { limits?: OwnLimits; products: OwnProduct[] };
export type OwnKey = { id: string; key: string };

const NAME_MAX = 60;
const PRICE_MAX = 9999999;

/** The pasted keys as they are sent: one per line, trimmed, empty lines dropped, each once. */
export const tidyKeys = (text: string): string[] => [...new Set(text.split(/\r?\n/).map((k) => k.trim()).filter(Boolean))];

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
