// What a hosted bot sells, and what one customer pays for it.
import { floorPaise, shopCatalog } from '../routes/bot-shop.js';
import { publicSettings } from '../settings.js';
import { productsLayout } from './layout.js';
import { botDiscounts } from './discounts.js';
import { discountBadge, discountCut, discountPrice, livePrices, pickDiscount } from './plan-margins.js';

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

/** The name on a product's button in the Shop. Owner's rule: a product under maintenance shows only the tool emoji and its name
 *  (the red colour and the popup say the rest), so the button stays short. */
export const productLabel = p => (p.maintenance ? `🛠️ ${p.name.toUpperCase()}`
  : `${String(p.emoji ?? '').startsWith('unicode:') ? `${p.emoji.slice(8)} ` : ''}${p.name.toUpperCase()}`);

/** The name a bot shows for a product: its owner's own name for it (bot_products.display_name), else the shop's name. Only what is
 *  shown changes: the product is always found by its id, so a Load, the margins and an order work the same under any name. */
export const shownName = (flags, product) => String(flags?.display_name ?? '').trim() || product.name;
/** The colour of a product's button in this bot: the owner's one colour for all products, else (before one is chosen) the
 *  product's own, else the standard blue. */
export const shownColor = (flags, settings) => String(settings?.product_color || flags?.color || '') || 'blue';

// The bot owner's Design choice, theirs alone: every product on half a line or every product on a full line.
const fullLine = layout => layout === 'full';

// The products this bot shows: the seller's catalogue, limited to plans the seller priced in Manage My Shop. `ref` is set on a plan that is ordered straight from the real admin shop.
// A plan that lives on own stock after it left the shop is not shown once its keys are gone (kept-stock.js); `ended` keeps it in, for the purchase
// step, which must answer a customer who was just paying for the last key.
export async function botCatalog(pool, bot, user, { ended = false } = {}) {
  const catalog = await shopCatalog(pool, bot);
  const prices = new Map((await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1', [bot.id])).rows.map(r => [r.plan_id, r]));
  const flags = new Map((await pool.query('SELECT * FROM bot_products WHERE bot_id=$1', [bot.id])).rows.map(r => [r.product_id, r]));
  const own = new Map((await pool.query('SELECT plan_id,price_paise FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, user.tg_user_id])).rows.map(r => [r.plan_id, r.price_paise]));
  // The main shop's products this bot really has: ones whose plan the bot owner loaded or priced. A bot that never loaded anything
  // (no API key set, no Load) must not list the main shop's products at all, not even the ones under maintenance.
  const loaded = new Set((await pool.query(`SELECT DISTINCT pl.product_id FROM bot_plan_prices bp JOIN product_plans pl ON pl.id=bp.plan_id
    WHERE bp.bot_id=$1 AND bp.price_paise>0`, [bot.id])).rows.map(r => r.product_id));
  // Owner's rule 2026-12-25: a bot never sells below what its owner pays. A price that fell behind after the cost rose, or a customer's
  // personal price, is lifted to that cost. `floor` goes with the plan so a coupon stops there too (purchases.js).
  const rate = (await publicSettings(pool)).inr_per_usd;
  // The bot's price is its owner's cost now + their margin (plan-margins.js), so it follows the cost by itself.
  const sale = (pl, floor) => { const paise = customerPricePaise(livePrices(prices.get(pl.id), floor), user, own.get(pl.id)); return paise > 0 ? Math.max(paise, floor) : 0; };
  // Event discount: off the normal or the reseller price, for all products or this product. A customer's personal price is already
  // their own deal and is left alone. `was` is the price before it, `badge` its words, `short` when the cost stopped it short.
  const discounts = await botDiscounts(pool, bot.id);
  const offer = (pl, floor, d) => {
    const full = sale(pl, floor);
    if (!d || !(full > 0) || Number(own.get(pl.id) ?? 0) > 0) return { paise: full };
    const cut = discountPrice(full, floor, d), short = cut.off < discountCut(full, d);
    return cut.off > 0 ? { paise: cut.paise, was: full, badge: discountBadge(d, full, cut.off), event: d.label, ...(short ? { short: true } : {}) } : { paise: full, short: true };
  };
  const layout = productsLayout(bot);
  const has = p => flags.has(p.id) || loaded.has(p.id) || p.plans.some(pl => Number(prices.get(pl.id)?.price_paise ?? 0) > 0);
  // A product its bot owner hid is not on the list at all, so it can be neither seen nor bought, whatever its price or maintenance state.
  return catalog.filter(p => !flags.get(p.id)?.hidden).map(p => ended ? p : { ...p, plans: p.plans.filter(pl => !(pl.ends && pl.stock === 0)) }).map(p => {
    const f = flags.get(p.id);
    const discount = pickDiscount(discounts.all, discounts.byProduct.get(p.id));
    const plans = p.plans.map(pl => ({ floor: floorPaise(pl, rate), id: pl.id, label: pl.label, guild: Boolean(pl.guild), ref: pl.ref ?? '', own: Boolean(pl.own), ...(pl.own ? { stock: pl.stock } : {}), ...offer(pl, floorPaise(pl, rate), discount) })).filter(pl => pl.paise > 0);
    // Off in the main shop counts as maintenance here, whatever the bot owner's own switch says.
    const maintenance = Boolean(p.disabled || f?.maintenance);
    const shown = { id: p.id, name: shownName(f, p), color: shownColor(f, bot.settings), emoji: f?.emoji_id ?? '', maintenance };
    return { ...shown, known: has(p) && !p.left, full: fullLine(layout), available: !(maintenance || f?.stock_out || soldOut(plans)), plans };
  }).filter(p => p.plans.length || (p.maintenance && p.known))   // a product of this bot that is under maintenance stays on the list (red button)
    .map(({ known, ...p }) => p);
}

// The rows of the product list, in the list's own order. A product marked `full` has a row to itself, the others sit two side by side.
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
export async function findPlan(pool, bot, user, planId, options) {
  if (!/^[0-9a-f-]{36}$/.test(String(planId))) return null;
  for (const product of await botCatalog(pool, bot, user, options)) {
    const plan = product.plans.find(p => p.id === planId);
    // One own-stock plan with no key left is out of stock even while the product's other plans still sell.
    if (plan) return { product: plan.own && plan.stock === 0 ? { ...product, available: false } : product, plan };
  }
  return null;
}
