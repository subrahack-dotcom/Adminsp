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
// usdInr: the supplier's own "₹ for $1" (Parent shop card). With it a dollar price goes through rupees like every other price; without it the supplier's dollar is this shop's dollar.
export function sourcePrices(fields, item, { inrPerUsd = 0, creditInr = 0, usdInr = 0 } = {}) {
  const out = {};
  for (const f of fields) {
    const v = amount(item?.[f.id]);
    if (v === null) continue;
    const inr = f.unit === 'inr' ? v : f.unit === 'credit' ? (creditInr > 0 ? v * creditInr : null) : usdInr > 0 ? v * usdInr : inrPerUsd > 0 ? v * inrPerUsd : null;
    const usd = f.unit === 'usd' && !(usdInr > 0) ? v : inr !== null && inrPerUsd > 0 ? inr / inrPerUsd : null;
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
/** True when a shop price (User, Reseller, Pro Reseller) is picked from a supplier price that is not in dollars: it needs the ₹ per $1 rate, or the pick would silently fall back to the margin. */
export const pickNeedsRate = (fields, pick) => ['user', 'reseller', 'pro'].some(t => pick?.[t] && fields.find(f => f.id === pick[t])?.unit !== 'usd');
export const RATE_FIRST = 'Set "₹ for $1 of balance (users)" in Settings first: the rupee prices you chose in Supplier prices are turned into dollars with it';
