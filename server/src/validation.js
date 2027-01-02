import { z } from 'zod';
import { ApiError } from './errors.js';

export const idSchema = z.string().uuid();
export const text = z.string().trim().min(1).max(200);
export const usernameSchema = z.string().trim().regex(/^[a-zA-Z0-9_-]{3,80}$/, 'Use 3-80 letters, numbers, _ or -');
export const passwordSchema = z.string().min(6).max(256);
export const money = z.string().regex(/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/, 'Use a positive decimal string with at most two decimal places');
export const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
});
export function pagination(query) { const p = pageSchema.parse({ page: query.page, limit: query.limit, q: query.q }); return { ...p, offset: (p.page - 1) * p.limit }; }
export function toCents(value) {
  const [whole, fractional = ''] = money.parse(value).split('.');
  return Number(whole) * 100 + Number(fractional.padEnd(2, '0'));
}
export function balanceAfter(balance, amount, direction) {
  const next = Number(balance) + (direction === 'credit' ? amount : -amount);
  if (!Number.isSafeInteger(next) || next < 0 || next > 9999999999) throw new ApiError(409, 'Insufficient balance or balance limit exceeded');
  return next;
}
export function one(result) {
  if (!result.rows[0]) throw new ApiError(404, 'Record not found');
  return result.rows[0];
}
export async function audit(client, req, action, entityType, entityId, details = {}) {
  await client.query('INSERT INTO admin_logs (action, entity_type, entity_id, details, ip, actor) VALUES ($1,$2,$3,$4,$5,$6)',
    [action, entityType, entityId, JSON.stringify(details), req.visitorIp ?? req.callerIp ?? req.ip, req.admin?.username ?? 'admin']);
}
export function paged(rows, count, p) { return { data: rows, total: Number(count.rows[0].total), page: p.page, limit: p.limit }; }
/** SQL: the accounts whose hidden products (hidden_products) count for one account: its own, and for a sub-seller also its seller's. */
export const hiddenFrom = param => `(SELECT ${param}::uuid UNION SELECT parent_id FROM users WHERE id=${param}::uuid AND parent_id IS NOT NULL)`;
/** SQL: does the seller row `seller` show the product row `product` to their sub-sellers? Their own choice (sub_product_shows),
 *  else: everything that was in the shop before the rule started for them, and nothing that came after (owner's rule 2027-01-02). */
export const subShown = (seller, product) => `COALESCE((SELECT x_.shown FROM sub_product_shows x_ WHERE x_.user_id=${seller}.id AND x_.product_id=${product}.id), ${product}.created_at <= ${seller}.sub_hold_from)`;
/** SQL: true when the account `param` is a sub-seller whose seller has not shown them the product row `product`. */
export const heldFromSub = (param, product) => `EXISTS (SELECT 1 FROM users me_ JOIN users s_ ON s_.id=me_.parent_id WHERE me_.id=${param}::uuid AND NOT ${subShown('s_', product)})`;
// What a seller pays for a plan: their own special price when the admin set one (owner's rule 2026-12-21: on every
// account type, also while "Original price" is on), else the original (supplier) price when the admin switched
// "Original price" on for them and the plan has one, else the price of their role. A pro reseller pays the pro price,
// else the reseller price; a reseller pays the reseller price; anything not set falls back to the normal (user) price.
// Owner's rule 2026-12-25: nobody, on any account type and with any special price, buys below what the supplier charges.
export const priceFor = (user, plan, customCents) => Math.max(rolePrice(user, plan, customCents), Number(plan.cost_cents ?? 0));
function rolePrice(user, plan, customCents) {
  const set = v => v !== null && v !== undefined;
  if (set(customCents)) return Number(customCents);
  if (user.at_cost && Number(plan.cost_cents) > 0) return Number(plan.cost_cents);
  if (user.tier === 'pro' && set(plan.pro_price_cents)) return Number(plan.pro_price_cents);
  if (user.tier !== 'user' && set(plan.reseller_price_cents)) return Number(plan.reseller_price_cents);
  return Number(plan.price_cents);
}
// Balance credited for a paid amount at the seller's deposit rate (basis points), rounded to the nearest cent.
export const creditedCents = (amountCents, rateBp) => Math.round(Number(amountCents) * Number(rateBp) / 10000);

// Ban with a reason: the banned user reads it on the sign-in page. src/lib/ban.ts mirrors the limit; change both together.
export const BAN_REASON_MAX = 200;
export const banReason = z.string().trim().max(BAN_REASON_MAX);
/** The reason to store after an update: an unban erases it, a new reason replaces it, anything else keeps it. */
export function nextBanReason(input, old) {
  if ((input.status ?? old.status) !== 'banned') return null;
  return input.banReason === undefined ? old.ban_reason : input.banReason || null;
}
