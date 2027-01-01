// Bot prices by margin (owner's rule 2026-12-25): the bot owner sets a margin on each plan, one for users and one for resellers,
// as a percentage or a fixed rupee amount. Selling price = what the owner pays for the plan now (their cost, in paise) + that margin,
// so a price follows the cost by itself and can never be below it. Margins are per plan only: there is no bot-wide or product margin.
// Owner's rule 2026-12-31: a price never falls when the cost falls. Each of the two prices has a minimum (`min_price_paise`,
// `reseller_min_price_paise`): the selling price the owner last saved. Selling price = the higher of that minimum and cost + margin.
// Only a save by the owner (`ownerSave`, or a plain price that `syncPrices` takes in) writes a minimum or a margin; a cost change never does.
// The owner's own uploaded products cost nothing here (cost 0) and keep a plain typed price.
// `planPrice` / `readBox` in src/lib/bot-margins.ts mirror the sum and the limits; change both together.
import { z } from 'zod';
import { withMargin } from '../margins.js';

export const planMarginInput = z.object({ kind: z.enum(['pct', 'fixed']), value: z.number().min(0).max(9999999) }).strict()
  .refine(m => m.kind === 'fixed' || m.value <= 1000, 'A percentage margin can be at most 1000%');

/** A typed price as a fixed margin over the cost (never negative). No price = no margin. */
export const asMargin = (pricePaise, costPaise) => (Number(pricePaise) > 0 ? { kind: 'fixed', value: Math.max(0, Number(pricePaise) - costPaise) / 100 } : null);
/** Cost + margin in paise; 0 (not on sale) without a margin. */
export const marginPrice = (costPaise, m) => (m ? withMargin(costPaise, m) : 0);
/** One saved row as it counts now: margins (a price saved before margins reads as a fixed margin) and the prices they give at this cost. */
export function livePrices(set, costPaise) {
  if (!set || !(costPaise > 0)) return set;
  const margin = set.margin ?? asMargin(set.price_paise, costPaise), reseller = set.reseller_margin ?? asMargin(set.reseller_price_paise, costPaise);
  return { ...set, margin, reseller_margin: reseller, price_paise: heldPrice(costPaise, margin, set.min_price_paise), reseller_price_paise: heldPrice(costPaise, reseller, set.reseller_min_price_paise) };
}
/** Cost + margin, but never under the minimum the owner saved; 0 (not on sale) without a margin. */
export const heldPrice = (costPaise, m, minPaise) => (m ? Math.max(marginPrice(costPaise, m), Number(minPaise ?? 0)) : 0);
/**
 * One price (user or reseller) as the owner saves it now. `now` is that side today: { price, margin, min } from `livePrices`.
 * A new margin gives a new selling price, which becomes the minimum. The screen shows today's margin (price - cost), which is larger
 * than the saved one after the cost fell: when that comes back unchanged (a rupee margin that gives the same selling price), the saved
 * margin and minimum stay, so pressing Save without a change never raises the margin for good.
 */
export function ownerSave(costPaise, m, now) {
  if (!m) return { price: 0, margin: null, min: null };
  const price = marginPrice(costPaise, m);
  if (m.kind === 'fixed' && now?.margin && Number(now.price) === price) return { price, margin: now.margin, min: now.min ?? price };
  return { price, margin: m, min: price };
}
/**
 * Writes down what `livePrices` says for every plan of the bot that has a cost: a price without a margin gets its margin, and the saved
 * prices are brought up to date with today's cost (never under the owner's minimum). `costs` is [planId, costPaise] pairs. Gives back how many rows changed.
 */
export async function syncPrices(db, botId, costs) {
  const cost = new Map(costs);
  const rows = (await db.query('SELECT plan_id,price_paise,reseller_price_paise,margin,reseller_margin,min_price_paise,reseller_min_price_paise FROM bot_plan_prices WHERE bot_id=$1', [botId])).rows;
  const json = v => (v ? JSON.stringify(v) : null), num = v => (v == null ? null : Number(v));
  let changed = 0;
  for (const row of rows) {
    const now = livePrices(row, Number(cost.get(row.plan_id) ?? 0));
    if (now === row) continue;
    // A plain price just written (a default, a preset) is the owner's save: it becomes the minimum together with its margin.
    // A row that already has its margin keeps its minimum whatever the cost does.
    const min = row.margin ? num(row.min_price_paise) : now.margin ? num(row.min_price_paise) ?? now.price_paise : null;
    const resellerMin = row.reseller_margin ? num(row.reseller_min_price_paise) : now.reseller_margin ? num(row.reseller_min_price_paise) ?? now.reseller_price_paise : null;
    if (now.price_paise === Number(row.price_paise) && now.reseller_price_paise === Number(row.reseller_price_paise) && Boolean(row.margin) === Boolean(now.margin) && Boolean(row.reseller_margin) === Boolean(now.reseller_margin)
      && min === num(row.min_price_paise) && resellerMin === num(row.reseller_min_price_paise)) continue;
    await db.query('UPDATE bot_plan_prices SET price_paise=$3,reseller_price_paise=$4,margin=$5::jsonb,reseller_margin=$6::jsonb,min_price_paise=$7,reseller_min_price_paise=$8 WHERE bot_id=$1 AND plan_id=$2',
      [botId, row.plan_id, now.price_paise, now.reseller_price_paise, json(now.margin), json(now.reseller_margin), min, resellerMin]);
    changed++;
  }
  return changed;
}

/* ---- Event discount (owner's request 2027-01-01) ----
 * A bot owner takes a percentage or a fixed rupee amount off the bot's prices, for all products or for one product (bot_discounts).
 * `discountCut` / `discountPrice` / `discountBadge` / `pickDiscount` are mirrored in src/lib/bot-margins.ts; change both together. */
/** The product id that stands for "all products" in bot_discounts. */
export const ALL_PRODUCTS = '00000000-0000-0000-0000-000000000000';
export const MAX_DISCOUNT_LABEL = 24, MAX_DISCOUNT_PCT = 99;
export const discountInput = z.object({ kind: z.enum(['pct', 'fixed']), value: z.number().positive().max(9999999),
  label: z.string().trim().max(MAX_DISCOUNT_LABEL).default(''), active: z.boolean().default(true) }).strict()
  .refine(d => d.kind === 'fixed' || d.value <= MAX_DISCOUNT_PCT, `A percentage discount can be at most ${MAX_DISCOUNT_PCT}%`)
  .refine(d => Math.abs(Math.round(d.value * 100) - d.value * 100) < 1e-6, 'Use at most 2 decimal places');
/** The discount that counts for a product: its own while it is on, else the all-products one while that is on, else none. */
export const pickDiscount = (all, own) => (own?.active ? own : all?.active ? all : null);
/** What a discount takes off a price, in paise, before the cost is looked at. */
export const discountCut = (pricePaise, d) => (!d ? 0 : d.kind === 'pct' ? Math.round(Number(pricePaise) * Number(d.value) / 100) : Math.round(Number(d.value) * 100));
/**
 * A price after a discount: { paise, off }. Never below `floorPaise` (what the bot owner pays for the plan), never below ₹1
 * (an own-stock plan has no cost, and a price of 0 would mean "not on sale"), and never above the price itself.
 */
export function discountPrice(pricePaise, floorPaise, d) {
  const price = Number(pricePaise);
  if (!d || !(price > 0)) return { paise: price, off: 0 };
  const least = Math.min(price, Math.max(Number(floorPaise ?? 0), 100));
  const paise = Math.max(price - discountCut(price, d), least);
  return { paise, off: price - paise };
}
const plainMoney = paise => (Number(paise) % 100 === 0 ? `₹${Number(paise) / 100}` : `₹${(Number(paise) / 100).toFixed(2)}`);
/** The words of the badge: "10% OFF" or "₹5 OFF". When the cost stopped the discount short, the rupees really taken off; '' when nothing is. */
export function discountBadge(d, pricePaise, offPaise) {
  if (!d || !(offPaise > 0)) return '';
  if (offPaise !== discountCut(pricePaise, d)) return `${plainMoney(offPaise)} OFF`;
  return d.kind === 'pct' ? `${+Number(d.value)}% OFF` : `${plainMoney(Math.round(Number(d.value) * 100))} OFF`;
}
