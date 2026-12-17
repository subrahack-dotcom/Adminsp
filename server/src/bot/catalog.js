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

// An own-stock product with no key left in any plan on sale shows as out of stock by itself.
const soldOut = plans => plans.length > 0 && plans.every(pl => pl.own && pl.stock === 0);

// The products this bot shows: the seller's catalogue, limited to plans the seller priced in Manage My Shop. `ref` is set on a plan that is ordered straight from the real admin shop.
export async function botCatalog(pool, bot, user) {
  const catalog = await shopCatalog(pool, bot);
  const prices = new Map((await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1', [bot.id])).rows.map(r => [r.plan_id, r]));
  const flags = new Map((await pool.query('SELECT * FROM bot_products WHERE bot_id=$1', [bot.id])).rows.map(r => [r.product_id, r]));
  const own = new Map((await pool.query('SELECT plan_id,price_paise FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, user.tg_user_id])).rows.map(r => [r.plan_id, r.price_paise]));
  return catalog.map(p => {
    const f = flags.get(p.id);
    const plans = p.plans.map(pl => ({ id: pl.id, label: pl.label, guild: Boolean(pl.guild), ref: pl.ref ?? '', own: Boolean(pl.own), ...(pl.own ? { stock: pl.stock } : {}), paise: customerPricePaise(prices.get(pl.id), user, own.get(pl.id)) })).filter(pl => pl.paise > 0);
    // Off in the main shop counts as maintenance here, whatever the bot owner's own switch says.
    const maintenance = Boolean(p.disabled || f?.maintenance);
    return { id: p.id, name: p.name, emoji: f?.emoji_id ?? '', maintenance, full: Boolean(bot.products_full_line), available: !(maintenance || f?.stock_out || soldOut(plans)), plans };
  }).filter(p => p.plans.length || p.maintenance);   // a product under maintenance is always shown (red button), even with no price set
}

// The rows of the product list, in the list's own order. The bot owner's one Design setting decides the width of every product:
// full line = each product alone on a row, half line = two side by side.
// A product under maintenance follows the same rule and keeps its place; it is never moved to the end.
export function productRows(list) {
  const rows = [];
  let half = null;
  for (const p of list) {
    if (p.full) { rows.push([p]); half = null; }
    else if (half) { half.push(p); half = null; }
    else { half = [p]; rows.push(half); }
  }
  return rows;
}

// One plan of this bot as this customer sees it, or null when it is not on sale to them.
export async function findPlan(pool, bot, user, planId) {
  if (!/^[0-9a-f-]{36}$/.test(String(planId))) return null;
  for (const product of await botCatalog(pool, bot, user)) {
    const plan = product.plans.find(p => p.id === planId);
    // One own-stock plan with no key left is out of stock even while the product's other plans still sell.
    if (plan) return { product: plan.own && plan.stock === 0 ? { ...product, available: false } : product, plan };
  }
  return null;
}
