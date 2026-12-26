// Bot prices by margin (owner's rule 2026-12-25): the bot owner sets a margin on each plan, one for users and one for resellers,
// as a percentage or a fixed rupee amount. Selling price = what the owner pays for the plan now (their cost, in paise) + that margin,
// so a price follows the cost by itself and can never be below it. Margins are per plan only: there is no bot-wide or product margin.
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
  return { ...set, margin, reseller_margin: reseller, price_paise: marginPrice(costPaise, margin), reseller_price_paise: marginPrice(costPaise, reseller) };
}
/**
 * Writes down what `livePrices` says for every plan of the bot that has a cost: a price without a margin gets its margin, and the saved
 * prices are brought up to date with today's cost. `costs` is [planId, costPaise] pairs. Gives back how many rows changed.
 */
export async function syncPrices(db, botId, costs) {
  const cost = new Map(costs);
  const rows = (await db.query('SELECT plan_id,price_paise,reseller_price_paise,margin,reseller_margin FROM bot_plan_prices WHERE bot_id=$1', [botId])).rows;
  const json = v => (v ? JSON.stringify(v) : null);
  let changed = 0;
  for (const row of rows) {
    const now = livePrices(row, Number(cost.get(row.plan_id) ?? 0));
    if (now === row) continue;
    if (now.price_paise === Number(row.price_paise) && now.reseller_price_paise === Number(row.reseller_price_paise) && Boolean(row.margin) === Boolean(now.margin) && Boolean(row.reseller_margin) === Boolean(now.reseller_margin)) continue;
    await db.query('UPDATE bot_plan_prices SET price_paise=$3,reseller_price_paise=$4,margin=$5::jsonb,reseller_margin=$6::jsonb WHERE bot_id=$1 AND plan_id=$2',
      [botId, row.plan_id, now.price_paise, now.reseller_price_paise, json(now.margin), json(now.reseller_margin)]);
    changed++;
  }
  return changed;
}
