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
    [action, entityType, entityId, JSON.stringify(details), req.ip, req.admin?.username ?? 'admin']);
}
export function paged(rows, count, p) { return { data: rows, total: Number(count.rows[0].total), page: p.page, limit: p.limit }; }
// What a seller pays for a plan: their own price, else the reseller price for reseller tiers, else the normal price.
export function priceFor(user, plan, customCents) {
  if (customCents !== null && customCents !== undefined) return Number(customCents);
  if (user.tier !== 'user' && plan.reseller_price_cents !== null && plan.reseller_price_cents !== undefined) return Number(plan.reseller_price_cents);
  return Number(plan.price_cents);
}
// Balance credited for a paid amount at the seller's deposit rate (basis points), rounded to the nearest cent.
export const creditedCents = (amountCents, rateBp) => Math.round(Number(amountCents) * Number(rateBp) / 10000);
