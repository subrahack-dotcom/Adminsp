// What a hosted bot sells, and what one customer pays for it.
import { shopCatalog } from '../routes/bot-shop.js';

// What one customer pays for a plan: their own price, else the reseller price for resellers, else the normal price. 0 = not on sale.
export function customerPricePaise(set, user, ownPaise) {
  const base = Number(set?.price_paise ?? 0);
  if (base <= 0) return 0;
  if (ownPaise != null && Number(ownPaise) > 0) return Number(ownPaise);
  const reseller = Number(set?.reseller_price_paise ?? 0);
  return user?.is_reseller && reseller > 0 ? reseller : base;
}

// The products this bot shows: the seller's catalogue, limited to plans the seller priced in Manage My Shop. `ref` is set on a plan that is ordered straight from the real admin shop.
export async function botCatalog(pool, bot, user) {
  const catalog = await shopCatalog(pool, bot);
  const prices = new Map((await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1', [bot.id])).rows.map(r => [r.plan_id, r]));
  const flags = new Map((await pool.query('SELECT * FROM bot_products WHERE bot_id=$1', [bot.id])).rows.map(r => [r.product_id, r]));
  const own = new Map((await pool.query('SELECT plan_id,price_paise FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, user.tg_user_id])).rows.map(r => [r.plan_id, r.price_paise]));
  return catalog.map(p => {
    const f = flags.get(p.id);
    const plans = p.plans.map(pl => ({ id: pl.id, label: pl.label, guild: Boolean(pl.guild), ref: pl.ref ?? '', paise: customerPricePaise(prices.get(pl.id), user, own.get(pl.id)) })).filter(pl => pl.paise > 0);
    // Off in the main shop counts as maintenance here, whatever the bot owner's own switch says.
    const maintenance = Boolean(p.disabled || f?.maintenance);
    return { id: p.id, name: p.name, emoji: f?.emoji_id ?? '', maintenance, available: !(maintenance || f?.stock_out), plans };
  }).filter(p => p.plans.length || p.maintenance);   // a product under maintenance is always shown (red button), even with no price set
}

// One plan of this bot as this customer sees it, or null when it is not on sale to them.
export async function findPlan(pool, bot, user, planId) {
  if (!/^[0-9a-f-]{36}$/.test(String(planId))) return null;
  for (const product of await botCatalog(pool, bot, user)) {
    const plan = product.plans.find(p => p.id === planId);
    if (plan) return { product, plan };
  }
  return null;
}
