import { z } from 'zod';

// A supplier sends several prices per plan. The admin picks, per supplier, which one becomes the shop's User, Reseller and
// Pro Reseller price and which ones a hosted bot starts with (`<supplier>_price_pick`). A target with no pick keeps the margin
// (shop) or stays unset (bot). src/lib/source-prices.ts mirrors TARGETS; change both together.
export const TARGETS = ['user', 'reseller', 'pro', 'bot', 'bot_reseller'];
export const pickSchema = fields => z.object(Object.fromEntries(TARGETS.map(t => [t, z.enum(fields.map(f => f.id)).optional()]))).strict();

const amount = v => { const n = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n > 0 && n <= 10000000 ? n : null; };
/** The supplier's own numbers for the Load pop-up, in each field's own unit. */
export const rawPrices = (fields, item) => Object.fromEntries(fields.map(f => [f.id, amount(item?.[f.id])]).filter(([, v]) => v !== null));
/** The same prices in this shop's money: US cents for the shop, paise for bots. A value that needs a rate that is not set stays null. */
export function sourcePrices(fields, item, { inrPerUsd = 0, creditInr = 0 } = {}) {
  const out = {};
  for (const f of fields) {
    const v = amount(item?.[f.id]);
    if (v === null) continue;
    const inr = f.unit === 'inr' ? v : f.unit === 'credit' ? (creditInr > 0 ? v * creditInr : null) : inrPerUsd > 0 ? v * inrPerUsd : null;
    const usd = f.unit === 'usd' ? v : inr !== null && inrPerUsd > 0 ? inr / inrPerUsd : null;
    out[f.id] = { cents: usd === null ? null : Math.round(usd * 100), paise: inr === null ? null : Math.round(inr * 100) };
  }
  return out;
}
/** What the picks give one plan. null = nothing picked, the supplier sent no such price, or (shop prices) it is below the plan's cost: the margin decides then. */
export function pickedPrices(pick, prices, costCents) {
  const at = (target, unit) => { const v = prices?.[pick?.[target]]?.[unit]; return v === null || v === undefined ? null : Number(v); };
  const shop = target => { const cents = at(target, 'cents'); return cents !== null && cents >= Number(costCents) ? cents : null; };
  return { price: shop('user'), reseller: shop('reseller'), pro: shop('pro'), bot: at('bot', 'paise'), botReseller: at('bot_reseller', 'paise') };
}
