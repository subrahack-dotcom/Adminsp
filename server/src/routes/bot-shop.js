import { randomUUID } from 'node:crypto';
import { BOT_GAIN, BOT_GAIN_JOINS } from '../bot/profit.js';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { pricing } from '../pricing.js';
import { publicSettings } from '../settings.js';
import { audit, idSchema, one, heldFromSub, hiddenFrom } from '../validation.js';
import { ALERT_KINDS, MAX_ALERT_IDS, alertDesign, alertEmojis, alertMessage, alertRecipients, alertsOffReason, cleanAlerts, sampleAlert, savedAlerts } from '../bot/alerts.js';
import { DESIGN_COLORS, MAX_LABEL, SCREENS, cleanDesign, defaultDesign, designView } from '../bot/design.js';
import { botCatalog, productLabel, productRows, shownColor, shownName } from '../bot/catalog.js';
import { PRODUCT_LAYOUTS } from '../bot/layout.js';
import { BUTTON_FONTS, BUTTON_FONT_IDS } from '../bot/fonts.js';
import { emojiView } from '../bot/emojis.js';
import { DIRECT_KEY, directCatalog, directOn, loadDirect } from '../bot/direct.js';
import { applyDefaultCategories, defaultCategories, defaultCategoriesOf } from '../bot/default-categories.js';
import { keepPlan, keptCatalog } from '../bot/kept-stock.js';
import { OWN_LIMITS, ownCatalog, ownStockRoutes } from '../bot/own-stock.js';
import { pricePresetRoutes } from '../bot/price-presets.js';
import { discountRoutes } from '../bot/discounts.js';
import { asMargin, livePrices, ownerSave, planMarginInput, syncPrices } from '../bot/plan-margins.js';
import { resellerEvent, sendRoleBanner } from '../bot/role-banner.js';
import { MAX_OWNERS, cleanOwners, extraOwners } from '../bot/owners.js';
import { BUTTON_COLORS, CARD_TEXT, DEFAULT_TEXT, MAX_BUTTONS, NOTICE_FIELDS, channelHint, cleanButtons, cleanNotify, groupHint, noticeButtons, noticeMessage, notifyOffReason, sampleNotice, savedNotify, sendToGroup } from '../bot/notify.js';
import { MAX_CAPTION, cleanImage, dropNoticeImage, imageWarning, loadNoticeImage, noticeImageId, noticeImagePlace, noticeImageView, saveNoticeImage, sendNoticeMessage } from '../bot/notice-image.js';
import { cloudinary } from '../cloudinary.js';
import { hiddenPaymentKeys } from '../bot/deposits.js';
import { userDetails } from '../bot/user-details.js';
import { completePurchase, refundPurchase } from '../bot/purchases.js';
import { tg, TelegramError } from '../bot/telegram.js';
import { KEY_PROBLEMS, shopPayer } from '../bot/shop-key.js';
import { premiumBook, premiumCheck, tgPremium } from '../bot/auto-emojis.js';
import { syncCatalog, upstreamConfig } from '../upstream.js';

export const MAX_CATEGORIES = 30;
// Keys that must never leave the server once saved; the screen only gets a masked hint.
const SECRET_KEYS = ['fampay_api_key', 'paytm_gateway_api_key', 'famgateway_api_key', 'store_api_key', DIRECT_KEY];
const TEXT_KEYS = { store_display_name: 40, support_username: 64, usdt_rate: 12, reseller_upgrade_price: 12, referral_pct: 12, top_buyer_prize: 12,
  spin_balance_pct: 12, spin_coupon_pct: 12, spin_balance_min: 12, spin_balance_max: 12, spin_coupon_min: 12, spin_coupon_max: 12 };
// Settings that must be a number, with the largest value each may take.
const NUMBER_KEYS = { usdt_rate: 99999999, reseller_upgrade_price: 99999999, referral_pct: 50, top_buyer_prize: 99999999,
  spin_balance_pct: 100, spin_coupon_pct: 100, spin_balance_min: 1000, spin_balance_max: 1000, spin_coupon_min: 100, spin_coupon_max: 100 };
// pay_link: owner's rule (2026-12-22): the "Pay by link" button under a payment QR shows only while the bot owner turned it on in Payment
// (UPI apps refuse a link payment to a personal UPI ID, so only an owner with a merchant UPI ID turns it on). Off unless saved as on.
const SWITCH_KEYS = ['bot_maintenance', 'payment_maintenance', 'reseller_enabled', 'reseller_banner', 'spin_enabled', 'pay_link'];

export const maskSecret = value => (value ? '••••••••' + String(value).slice(-4) : '');
// Rupees typed on the screen <-> paise in the database.
// The kinds of customers the Users list can show, and the orders it can be put in. Fixed text only: nothing a caller sends reaches the query.
const USER_FILTERS = { all: '', reseller: ' AND is_reseller', banned: ' AND is_banned', balance: ' AND wallet_paise>0', empty: ' AND wallet_paise=0', phone: " AND phone<>''",
  buyers: ' AND EXISTS (SELECT 1 FROM bot_orders o WHERE o.bot_id=u.bot_id AND o.tg_user_id=u.tg_user_id)' };
const USER_SORTS = { newest: 'created_at DESC', oldest: 'created_at ASC', high: 'wallet_paise DESC', low: 'wallet_paise ASC' };
export const toPaise = rupees => Math.round(Number(rupees) * 100);
export const toRupees = paise => Number(paise ?? 0) / 100;
// What the bot pays the seller for a key, shown in rupees at the admin's own rupee rate.
export const costRupees = (cents, inrPerUsd) => Math.round(Number(cents) * Number(inrPerUsd || 0)) / 100;
// A Telegram custom emoji ID is kept as digits; a normal emoji is marked so the bot can tell them apart.
export const storedEmoji = value => { const v = String(value ?? '').trim().replace(/^unicode:/, ''); return !v ? '' : /^\d+$/.test(v) ? v : `unicode:${v}`; };

// The admin's default bot reseller price for one plan, in paise: never below what the bot owner pays, 0 when the admin set none.
// The lowest price a bot owner may sell a plan at, in paise: what they pay for it. Their own uploaded stock costs them nothing here (0 = no floor).
export const floorPaise = (pl, inrPerUsd) => (pl?.own ? 0 : Math.max(0, toPaise(costRupees(pl?.cost_cents ?? 0, inrPerUsd))));
// True for a price on sale (above 0) that is under the floor.
export const belowFloor = (paise, floor) => Number(paise) > 0 && Number(paise) < Number(floor);
export const defaultReseller = (costPaise, row) => (Number(row?.bot_reseller_price_paise ?? 0) > 0 ? Math.max(costPaise, Number(row.bot_reseller_price_paise)) : 0);
// Owner's rule: a bot owner's price change is always judged against the original (the shop's price for them), never against a price they typed.
// now: the original today; loaded: the original at this bot's last Load of the plan (none = never loaded, nothing to compare). Both in paise.
export const priceMove = (now, loaded) => { const was = Number(loaded ?? 0); return !(was > 0) || !(now > 0) || now === was ? '' : now > was ? 'up' : 'down'; };
// A product with any plan gone up says so first; else one that only got cheaper.
export const productMove = moves => (moves.includes('up') ? 'up' : moves.includes('down') ? 'down' : '');
// The default bot prices for these plans: the admin's (the two bot margins on the Pricing page), or for a bot on the real admin shop's API
// the real shop's own default user / reseller price saved at its last Load.
const botDefaults = async (pool, bot, plans) => (directOn(bot)
  ? new Map((await pool.query('SELECT id,default_price_paise AS bot_price_paise,default_reseller_paise AS bot_reseller_price_paise FROM bot_direct_plans WHERE bot_id=$1', [bot.id])).rows.map(r => [r.id, r]))
  : new Map((await pool.query('SELECT id,bot_price_paise,bot_reseller_price_paise FROM product_plans WHERE id::text = ANY($1)', [plans.map(pl => String(pl.id))])).rows.map(r => [r.id, r])));
// Puts these plans on sale in a bot. A plan that is new to the bot (no saved row yet) gets the main admin's default bot prices (the two bot
// margins on the Pricing page), never below what the bot owner pays. Owner's rule 2026-12-31: where the admin set no default, the plan
// gets no price and stays off sale. A bot on the Real Admin Shop API has no admin default: a manual Load prices it at the real shop's
// default, else at its cost, as before. `onlyDefaults` (auto load) never falls back to cost. Owner's rule 2026-12-25: a user or reseller price the bot owner already
// has stays as it is, and is only lifted to their cost when the cost rose above it. Owner's rule 2026-12-29: the default goes on a plan the
// first time only; once the plan is in the bot, a price its owner removed (0 = not on sale / no reseller price) stays removed and is never
// filled with the default again. Used by Load and when a bot is created. Gives back how many plan prices it set or changed.
// `reset` (owner's rule 2026-12-26, the tick box in the Load pop-up): the bot owner asks for the default prices again, so the margins they set
// on these plans are dropped first and every plan is priced like a new one. Without it their margins are never touched.
export async function setDefaultPrices(db, bot, plans, inrPerUsd, { reset = false, onlyDefaults = false } = {}) {
  const defaults = await botDefaults(db, bot, plans);
  let added = 0;
  const defaultOf = pl => Number(defaults.get(pl.id)?.bot_price_paise ?? 0);
  const atCost = directOn(bot) && !onlyDefaults;
  // A plan with no default keeps its owner's margins: there is nothing to put in their place.
  if (reset) await db.query(`UPDATE bot_plan_prices SET price_paise=0,reseller_price_paise=0,margin=NULL,reseller_margin=NULL,min_price_paise=NULL,reseller_min_price_paise=NULL WHERE bot_id=$1 AND plan_id::text = ANY($2::text[])`,
    [bot.id, plans.filter(pl => !pl.own && (atCost || defaultOf(pl) > 0) && toPaise(costRupees(pl.cost_cents, inrPerUsd)) > 0).map(pl => String(pl.id))]);
  for (const pl of plans) {
    const cost = toPaise(costRupees(pl.cost_cents, inrPerUsd));
    if (cost <= 0) continue;
    const paise = defaultOf(pl) > 0 ? Math.max(cost, defaultOf(pl)) : atCost ? cost : 0, reseller = defaultReseller(cost, defaults.get(pl.id));
    // With nothing to set, no new row is made: a saved row means the owner decides that plan's price from then on.
    const done = await db.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise)
      SELECT $1::uuid,$2::uuid,$3::bigint,$4::bigint WHERE $3::bigint>0 OR EXISTS (SELECT 1 FROM bot_plan_prices WHERE bot_id=$1::uuid AND plan_id=$2::uuid)
      ON CONFLICT(bot_id,plan_id) DO UPDATE SET
        price_paise=CASE WHEN bot_plan_prices.price_paise>0 THEN GREATEST(bot_plan_prices.price_paise,$5::bigint) WHEN $6::boolean THEN EXCLUDED.price_paise ELSE bot_plan_prices.price_paise END,
        reseller_price_paise=CASE WHEN bot_plan_prices.reseller_price_paise>0 THEN GREATEST(bot_plan_prices.reseller_price_paise,$5::bigint) WHEN $6::boolean THEN EXCLUDED.reseller_price_paise ELSE bot_plan_prices.reseller_price_paise END
      WHERE $6::boolean OR (bot_plan_prices.price_paise>0 AND bot_plan_prices.price_paise<$5::bigint)
        OR (bot_plan_prices.reseller_price_paise>0 AND bot_plan_prices.reseller_price_paise<$5::bigint)
      RETURNING price_paise`,
      [bot.id, pl.id, paise, reseller, cost, reset]);
    added += done.rows.filter(r => Number(r.price_paise) > 0).length;
    // The original this Load saw: the next Load is compared with it.
    await db.query('UPDATE bot_plan_prices SET loaded_cost_paise=$3 WHERE bot_id=$1 AND plan_id=$2 AND loaded_cost_paise IS DISTINCT FROM $3', [bot.id, pl.id, cost]);
  }
  // Bot prices by margin: a default price just set is kept as its margin over the cost, and every price follows today's cost.
  await syncPrices(db, bot.id, plans.map(pl => [pl.id, floorPaise(pl, inrPerUsd)]));
  return added;
}
const ALL_COLORS = ['none', 'blue', 'green'];
const rupeeInput = z.number().min(0).max(9999999);
const emojiInput = z.string().trim().max(80);
const nameInput = z.string().trim().min(1).max(30);
const tgId = z.coerce.number().int().min(1).max(9999999999999);
const stamp = date => new Date(date).toISOString().slice(0, 19).replace('T', ' ');
export const logEvent = (db, botId, line) => db.query('INSERT INTO bot_events(bot_id,line) VALUES ($1,$2)', [botId, String(line).slice(0, 500)]);

// The seller's own catalogue at the seller's own prices: these are the products their bot can sell.
// A product switched off in the main shop stays listed (disabled: true) so the bot can show it as under maintenance instead of dropping it.
export async function sellerCatalog(pool, userId) {
  const user = one(await pool.query('SELECT * FROM users WHERE id=$1', [userId]));
  const products = await pool.query(`SELECT pr.id,pr.name,pr.source,pr.disabled FROM products pr WHERE pr.active=true AND pr.source IN ('upstream','stock','bantibhaiya')
    AND NOT EXISTS (SELECT 1 FROM hidden_products h WHERE h.product_id=pr.id AND h.user_id IN ${hiddenFrom('$1')}) AND NOT ${heldFromSub('$1', 'pr')} ORDER BY pr.name,pr.id`, [userId]);
  const plans = await pool.query('SELECT * FROM product_plans ORDER BY position,cost_cents,created_at');
  const { quote } = await pricing(pool, user);
  // A seller only learns "own stock" or "API": which supplier a product comes from stays with the admin.
  return products.rows.map(p => ({ id: p.id, name: p.name, source: p.source === 'stock' ? 'stock' : 'upstream', disabled: Boolean(p.disabled),
    plans: plans.rows.filter(pl => pl.product_id === p.id && (p.disabled || !pl.disabled)).map(pl => ({ id: pl.id, label: pl.label, cost_cents: quote(pl).price,
      guild: p.source === 'upstream' && Boolean(pl.needs_guild_id) })) }));   // guild: a Glory launch for a Guild ID, not a key
}

// What one bot sells: the catalogue of the account its API key belongs to, at that account's prices (bot/shop-key.js; nothing while that key does not work); or, when the admin switched the bot to the real admin shop's API and its owner saved a token,
// the real shop's own catalogue (ordered straight there) together with this shop's own uploaded stock (still bought through the bot owner's account).
// Plans its owner still has keys for stay in it after they left the shop, sold from those keys alone (bot/kept-stock.js).
async function keptShop(pool, bot) {
  const payer = await shopPayer(pool, bot);
  const own = payer.problem ? [] : await sellerCatalog(pool, payer.userId);
  const fromShop = directOn(bot) ? [...await directCatalog(pool, bot.id), ...own.filter(p => p.source === 'stock')].sort((a, b) => a.name.localeCompare(b.name)) : own;
  return keptCatalog(pool, bot.id, fromShop);
}
export async function shopCatalog(pool, bot) {
  const fromShop = (await keptShop(pool, bot)).catalog;
  // The bot owner's own products (their own uploaded keys) are always on the list, whichever API the bot uses and even with no API key set.
  const mine = await ownCatalog(pool, bot.id);
  return mine.length ? [...fromShop, ...mine].sort((a, b) => a.name.localeCompare(b.name)) : fromShop;
}

/**
 * A product and plan that came back to the shop under new ids: the bot owner's saved keys join the plan with exactly the same names, once
 * that plan is on sale in the bot (keptCatalog's `moves`). Sold keys go along, so View keys stays whole. Gives back how many plans were joined.
 */
export async function settleStock(pool, bot) {
  if (!(await pool.query('SELECT 1 FROM bot_kept_plans WHERE bot_id=$1 AND NOT custom LIMIT 1', [bot.id])).rowCount) return 0;
  // While the API key does not work the shop's list is empty: that says nothing about which plans left the shop.
  if ((await shopPayer(pool, bot)).problem) return 0;
  if (!(await keptShop(pool, bot)).moves.length) return 0;
  return transaction(pool, async client => {
    // NO KEY: one stock change at a time per bot, without holding up a customer who is buying in this moment.
    await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR NO KEY UPDATE', [bot.id]);
    let joined = 0;
    for (const m of (await keptShop(client, bot)).moves) {
      const n = (await client.query('SELECT count(*) FILTER (WHERE plan_id=$2) AS from_n,count(*) AS all_n FROM bot_own_keys WHERE bot_id=$1 AND plan_id IN ($2,$3) AND purchase_id IS NULL', [bot.id, m.from, m.to])).rows[0];
      if (Number(n.all_n) > OWN_LIMITS.stock) continue;   // too many for one plan: the owner decides ("Saved keys without a plan")
      await client.query('UPDATE bot_own_keys SET plan_id=$3 WHERE bot_id=$1 AND plan_id=$2', [bot.id, m.from, m.to]);
      await client.query('DELETE FROM bot_kept_plans WHERE bot_id=$1 AND plan_id=$2', [bot.id, m.from]);
      await keepPlan(client, bot.id, { id: m.to, product_id: m.product_id, product_name: m.product, label: m.label });
      if (Number(n.from_n)) await logEvent(client, bot.id, `${n.from_n} saved key(s) joined ${m.product} — ${m.label}: the plan is back in the shop under the same name`);
      joined++;
    }
    return joined;
  });
}
// Before a page of the bot's products is shown. A problem here never keeps the page from opening.
const settled = async (pool, bot) => { try { await settleStock(pool, bot); } catch (error) { console.warn(`Saved keys of bot ${bot.id} could not be joined:`, error?.message ?? error); } };

// Load products first re-reads the main shop's parent catalogue (only the products the admin already loaded), so a product the parent marks disable: true shows as maintenance at once.
// Best effort and at most once a minute: if the parent cannot be reached, the last saved states are used.
let lastRefresh = 0;
async function refreshMainShop(pool, fetcher) {
  if (Date.now() - lastRefresh < 60000) return;
  lastRefresh = Date.now();
  try {
    await transaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))");
      const cfg = await upstreamConfig(client);
      if (cfg.url && cfg.token) await syncCatalog(client, cfg, fetcher, { mode: 'known' });   // only the products the shop already has
    });
  } catch (error) { console.warn('Main shop refresh during Load failed:', error?.message ?? error); }
}

// Manage My Shop for one hosted bot. Mounted under /hosting/bots/:id; every route checks the bot belongs to the signed-in seller.
export function botShopRouter(pool, { fetcher = fetch, checkToken, env = process.env } = {}) {
  const cloud = cloudinary(env, fetcher);   // where purchase-message pictures are kept; null until CLOUDINARY_URL is set
  const router = Router({ mergeParams: true });
  router.use(async (req, res, next) => {
    const id = idSchema.parse(req.params.id);
    req.bot = one(await pool.query('SELECT * FROM hosted_bots WHERE id=$1 AND user_id=$2', [id, req.admin.id]));
    next();
  });
  const shop = async bot => {
    const settings = await publicSettings(pool);
    const catalog = await shopCatalog(pool, bot);
    const prices = new Map((await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1', [bot.id])).rows.map(r => [r.plan_id, r]));
    const flags = new Map((await pool.query('SELECT * FROM bot_products WHERE bot_id=$1', [bot.id])).rows.map(r => [r.product_id, r]));
    const defaults = await botDefaults(pool, bot, catalog.flatMap(p => p.plans));
    const sold = new Map((await pool.query('SELECT plan_id,count(*) AS n FROM bot_orders WHERE bot_id=$1 AND plan_id IS NOT NULL GROUP BY plan_id', [bot.id])).rows.map(r => [r.plan_id, Number(r.n)]));
    const paiseOf = pl => toPaise(costRupees(pl.cost_cents, settings.inr_per_usd));
    // Your stock: the unsold keys the bot owner uploaded for a plan from the shop (an own plan already carries its count).
    const mine = new Map((await pool.query('SELECT plan_id,count(*) AS n FROM bot_own_keys WHERE bot_id=$1 AND purchase_id IS NULL GROUP BY plan_id', [bot.id])).rows.map(r => [r.plan_id, Number(r.n)]));
    const move = pl => (pl.own ? '' : priceMove(paiseOf(pl), prices.get(pl.id)?.loaded_cost_paise));
    return catalog.map(p => { const f = flags.get(p.id); return { pid: p.id, change: productMove(p.plans.map(move)), name: shownName(f, p), shop_name: p.name, color: shownColor(f, bot.settings), own: Boolean(p.own), ...(p.left ? { left: true } : {}), emoji_id: f?.emoji_id ?? '', disabled: p.disabled, maintenance: p.disabled || Boolean(f?.maintenance), stock_out: Boolean(f?.stock_out), hidden: Boolean(f?.hidden), fresh: Boolean(f?.is_new),
      plans: p.plans.map(pl => { const set = livePrices(prices.get(pl.id), floorPaise(pl, settings.inr_per_usd)); const price = toRupees(set?.price_paise); return { id: pl.id, duration: pl.label, price, change: move(pl),
        // The owner's margins; their own uploaded products have no cost and send none (a plain price is typed for them).
        ...(pl.own ? {} : { margin: set?.margin ?? null, reseller_margin: set?.reseller_margin ?? null }),
        reseller_price: toRupees(set?.reseller_price_paise), visible: price > 0 && !f?.hidden && !(pl.ends && !pl.stock), ...(pl.own ? { own: true } : {}), ...(pl.left ? { left: true } : {}), ...(pl.custom ? { custom: true } : {}), cost: costRupees(pl.cost_cents, settings.inr_per_usd), default_reseller: pl.own ? 0 : toRupees(defaultReseller(toPaise(costRupees(pl.cost_cents, settings.inr_per_usd)), defaults.get(pl.id))), sold: sold.get(pl.id) ?? 0, ...(pl.own ? { stock: pl.stock } : pl.guild ? {} : { stock: mine.get(pl.id) ?? 0 }) }; }) }; });
  };
  const planOf = async (bot, planId) => {
    const found = (await shopCatalog(pool, bot)).flatMap(p => p.plans).find(pl => pl.id === planId);
    if (!found) throw new ApiError(404, 'This plan is not in your shop');
    return found;
  };
  // Owner's rule (2026-12-21): a bot owner can never save a selling price below what they pay for the plan. 0 still means "not on sale".
  const notBelowCost = async (pl, prices) => {
    const floor = floorPaise(pl, (await publicSettings(pool)).inr_per_usd);
    for (const [name, rupees] of prices) if (belowFloor(toPaise(rupees), floor)) throw new ApiError(400, `${name} cannot be lower than your cost for this plan (₹${toRupees(floor)})`);
  };
  const productOf = async (bot, productId) => {
    if (!(await shopCatalog(pool, bot)).some(p => p.id === productId)) throw new ApiError(404, 'This product is not in your shop');
  };
  const botUser = async (bot, uid) => one(await pool.query('SELECT * FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, tgId.parse(uid)]));

  router.get('/info', (req, res) => { const b = req.bot; res.json({ id: b.id, shop_name: b.name, bot_username: b.bot_username, admin_tg_id: String(b.admin_telegram_id), running: b.running && new Date(b.expires_at) > new Date(), notify_allowed: Boolean(b.notify_allowed), alerts_allowed: Boolean(b.alerts_allowed) }); });

  // ---- Extra owners: Telegram IDs that get the bot's Admin Panel like the bot admin. Only the bot's buyer changes the list, here. ----
  const ownersView = bot => ({ admin_tg_id: String(bot.admin_telegram_id), ids: extraOwners(bot), max: MAX_OWNERS });
  router.get('/ctl/owners', (req, res) => res.json(ownersView(req.bot)));
  router.post('/ctl/owners', async (req, res) => {
    const ids = cleanOwners(req.body, req.bot);
    const before = extraOwners(req.bot);
    await pool.query('UPDATE hosted_bots SET owner_ids=$2::jsonb WHERE id=$1', [req.bot.id, JSON.stringify(ids)]);
    const added = ids.filter(id => !before.includes(id)); const removed = before.filter(id => !ids.includes(id));
    if (added.length || removed.length) await logEvent(pool, req.bot.id, `Bot owners changed${added.length ? `: added ${added.join(', ')}` : ''}${removed.length ? `${added.length ? ';' : ':'} removed ${removed.join(', ')}` : ''}`);
    res.json({ ok: true, ...ownersView({ ...req.bot, owner_ids: ids }) });
  });

  // ---- bot card actions ----
  router.post('/restart', async (req, res) => {
    await pool.query('UPDATE hosted_bots SET restart_requested_at=now() WHERE id=$1', [req.bot.id]);
    await logEvent(pool, req.bot.id, 'Restart requested from the website');
    await req.app.locals.botRuntime?.sync(req.bot.id);
    res.json({ ok: true });
  });
  router.post('/control', async (req, res) => {
    z.object({ action: z.literal('restart') }).strict().parse(req.body);
    await pool.query('UPDATE hosted_bots SET restart_requested_at=now() WHERE id=$1', [req.bot.id]);
    await logEvent(pool, req.bot.id, 'Restart requested from the website');
    await req.app.locals.botRuntime?.sync(req.bot.id);
    res.json({ ok: true });
  });
  // Moves the hosting to another bot; Telegram must accept the new token before anything is saved.
  router.post('/token', async (req, res) => {
    const { token } = z.object({ token: z.string().trim().regex(/^\d{5,15}:[A-Za-z0-9_-]{30,64}$/, 'Paste the bot token exactly as @BotFather sent it') }).strict().parse(req.body);
    const username = await checkToken(fetcher, token);
    await transaction(pool, async client => {
      if ((await client.query('SELECT 1 FROM hosted_bots WHERE bot_token=$1 AND id<>$2', [token, req.bot.id])).rows.length) throw new ApiError(409, 'This bot is already hosted');
      await client.query("UPDATE hosted_bots SET bot_token=$2,bot_username=$3,token_problem=false,last_error='',restart_requested_at=now() WHERE id=$1", [req.bot.id, token, username]);
      await logEvent(client, req.bot.id, `Bot token changed; now @${username}`);
      await audit(client, req, 'hosted_bot_token', 'hosted_bot', req.bot.id, { username });
    });
    // The old bot stops answering, then the hosting comes online on the new one.
    if (token !== req.bot.bot_token) await req.app.locals.botRuntime?.stop(req.bot, '');
    await req.app.locals.botRuntime?.sync(req.bot.id);
    res.json({ ok: true, bot_username: username });
  });
  router.get('/log', async (req, res) => {
    const rows = await pool.query('SELECT line,created_at FROM bot_events WHERE bot_id=$1 ORDER BY id DESC LIMIT 200', [req.bot.id]);
    res.json({ log: rows.rows.reverse().map(r => `${stamp(r.created_at)} ${r.line}`).join('\n') });
  });
  // Erases the bot and everything it stored. Days left are not refunded; past hosting payments stay in history.
  router.delete('/', async (req, res) => {
    if (req.query.confirm !== 'yes') throw new ApiError(400, 'Type DELETE to confirm');
    await req.app.locals.botRuntime?.stop(req.bot, '');
    const banner = await noticeImagePlace(pool, req.bot.id);
    await transaction(pool, async client => {
      await client.query('DELETE FROM hosted_bots WHERE id=$1', [req.bot.id]);
      await audit(client, req, 'hosted_bot_delete', 'hosted_bot', req.bot.id, { name: req.bot.name });
    });
    if (banner) await cloud?.destroy(banner);   // its purchase-message picture goes with it
    res.status(204).end();
  });

  // ---- Sales ----
  router.get('/ctl/dashboard', async (req, res) => {
    const id = req.bot.id;
    const day = "(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";
    const month = "(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";
    // Profit (owner's rule 2026-12-26): see bot/profit.js.
    const gain = BOT_GAIN;
    const o = one(await pool.query(`SELECT count(*) AS orders,COALESCE(sum(o.price_paise),0) AS revenue,
      count(*) FILTER (WHERE o.created_at>=${day}) AS orders_today,COALESCE(sum(o.price_paise) FILTER (WHERE o.created_at>=${day}),0) AS revenue_today,
      count(*) FILTER (WHERE o.created_at>=${month}) AS orders_month,COALESCE(sum(o.price_paise) FILTER (WHERE o.created_at>=${month}),0) AS revenue_month,
      COALESCE(sum(${gain}),0) AS profit,COALESCE(sum(${gain}) FILTER (WHERE o.created_at>=${day}),0) AS profit_today,
      COALESCE(sum(${gain}) FILTER (WHERE o.created_at>=${month}),0) AS profit_month
      FROM bot_orders o ${BOT_GAIN_JOINS}
      WHERE o.bot_id=$1`, [id]));
    const u = one(await pool.query(`SELECT count(*) AS users,count(*) FILTER (WHERE is_reseller) AS resellers,count(*) FILTER (WHERE is_banned) AS banned,
      COALESCE(sum(wallet_paise),0) AS wallet FROM bot_users WHERE bot_id=$1`, [id]));
    const top = await pool.query('SELECT item,count(*) AS orders,sum(price_paise) AS revenue FROM bot_orders WHERE bot_id=$1 GROUP BY item ORDER BY count(*) DESC,item LIMIT 5', [id]);
    const recent = await pool.query('SELECT item,tg_user_id,price_paise,order_no,created_at FROM bot_orders WHERE bot_id=$1 ORDER BY created_at DESC,id LIMIT 10', [id]);
    const plans = (await shop(req.bot)).flatMap(p => p.plans);
    res.json({ revenue_inr: toRupees(o.revenue), revenue_today_inr: toRupees(o.revenue_today), orders_today: Number(o.orders_today),
      revenue_month_inr: toRupees(o.revenue_month), orders_month: Number(o.orders_month), orders: Number(o.orders),
      profit_inr: toRupees(o.profit), profit_today_inr: toRupees(o.profit_today), profit_month_inr: toRupees(o.profit_month),
      users: Number(u.users), resellers: Number(u.resellers), banned: Number(u.banned), wallet_inr: toRupees(u.wallet),
      plans_live: plans.filter(p => p.visible).length, plans_total: plans.length,
      top: top.rows.map(t => ({ item: t.item, orders: Number(t.orders), revenue_inr: toRupees(t.revenue) })),
      recent: recent.rows.map(r => ({ item: r.item, user_id: String(r.tg_user_id), date: stamp(r.created_at), price_inr: toRupees(r.price_paise), order_no: r.order_no ?? null })) });
  });

  // ---- Products ----
  // key_history: this server has "Your stock" on every plan that delivers a key (own-stock.js).
  // product_look: this server lets a bot owner rename and recolour a product in their own bot (the look route below).
  // all_colors: one button colour for every product (the colour route below); all_color is the one chosen, '' = none yet.
  // own_plans: this server lets a bot owner add their own plan to a shop product and keeps plans with own stock after they left the shop (bot/kept-stock.js).
  router.get('/ctl/products', async (req, res) => {
    await settled(pool, req.bot);
    res.json({ key_history: true, own_plans: true, product_look: { max_name: MAX_LABEL, colors: DESIGN_COLORS, all_colors: ALL_COLORS, all_color: req.bot.settings?.product_color ?? '' }, products: await shop(req.bot) });
  });
  // Load products: every plan not on sale yet goes on sale at the default bot price of the API in use.
  // Owner's rule 2026-12-25: a plan already on sale keeps the bot owner's own user and reseller price (only lifted to their cost when it fell below it).
  // Per-customer prices are the bot owner's own and stay.
  // Reads the API in use (the key must be set) and gives back what it offers now, with the bot owner's own products left out: those are never loaded.
  const readSource = async bot => {
    // A bot on the real admin shop's API first reads that shop's catalogue with its owner's token; its price there is the real shop's price, with no margin of this shop.
    const direct = directOn(bot);
    // Owner's rule: products load only from an API whose key is set. Real Admin Shop token first, else this shop's API key, else nothing.
    if (!direct && !String(bot.settings?.store_api_key ?? '').trim()) throw new ApiError(400, bot.direct_api ? 'API key is not set, so products cannot be loaded. Add your Real Admin Shop API token or your Shop Collection API key in the Payment tab first.' : 'API key is not set, so products cannot be loaded. Add your Shop Collection API key in the Payment tab first.');
    const { problem } = await shopPayer(pool, bot);
    if (problem) throw new ApiError(400, KEY_PROBLEMS[problem]);
    if (direct) await loadDirect(pool, fetcher, bot);
    else await refreshMainShop(pool, fetcher);
    return { direct, catalog: await shopCatalog(pool, bot) };
  };
  // The list the Load pop-up shows: every product of the API in use, whether it is already on sale in this bot, and the admin's default categories for it.
  router.post('/ctl/products/load/preview', async (req, res) => {
    const { direct, catalog } = await readSource(req.bot);
    const rows = (await pool.query('SELECT plan_id,price_paise,loaded_cost_paise FROM bot_plan_prices WHERE bot_id=$1', [req.bot.id])).rows;
    const priced = new Set(rows.filter(r => Number(r.price_paise) > 0).map(r => r.plan_id)), was = new Map(rows.map(r => [r.plan_id, r.loaded_cost_paise]));
    const settings = await publicSettings(pool);
    // Only a clue for the bot owner: the original went up or down since their last Load. No amounts.
    const change = p => productMove(p.plans.map(pl => priceMove(toPaise(costRupees(pl.cost_cents, settings.inr_per_usd)), was.get(pl.id))));
    const defaults = await defaultCategories(pool);
    res.json({ source: direct ? 'real' : 'shop', products: catalog.filter(p => !p.own).map(p => ({ ...p, plans: p.plans.filter(pl => !pl.own) })).map(p => ({ pid: p.id, name: p.name, plans: p.plans.length,
      loaded: p.plans.some(pl => priced.has(pl.id)), change: change(p), category: defaultCategoriesOf(defaults, p).map(c => c.name).join(', ') })) });
  });
  // `pids` (from the pop-up) loads only the chosen products; without it every product is loaded.
  router.post('/ctl/products/load', async (req, res) => {
    const { pids, reset } = z.object({ pids: z.array(idSchema).max(5000).optional(), reset: z.boolean().optional() }).strict().parse(req.body ?? {});
    if (pids && !pids.length) throw new ApiError(400, 'Choose at least one product to load');
    const settings = await publicSettings(pool);
    const { direct, catalog: all } = await readSource(req.bot);
    const catalog = pids ? all.filter(p => !p.own && pids.includes(p.id)) : all;
    if (pids && !catalog.length) throw new ApiError(404, 'These products are no longer in the shop. Open Load products again.');
    const plans = catalog.flatMap(p => p.plans.filter(pl => p.own || !pl.own));
    const added = await setDefaultPrices(pool, req.bot, plans, settings.inr_per_usd, { reset: reset === true });
    if (added) await logEvent(pool, req.bot.id, `Products loaded from the shop: ${added} plan price(s) set${reset ? ' (own margins replaced by the default prices)' : ''}`);
    // The admin's default categories: made in this bot by themselves, with the loaded products inside.
    const sorted = await applyDefaultCategories(pool, req.bot, catalog, MAX_CATEGORIES);
    if (sorted.created || sorted.placed) await logEvent(pool, req.bot.id, `Default categories: ${sorted.created} made, ${sorted.placed} product(s) placed`);
    await settled(pool, req.bot);
    res.json({ ok: true, products: catalog.length, plans: plans.length, added, source: direct ? 'real' : 'shop', categories_added: sorted.created, placed: sorted.placed });
  });
  // Use default: every plan already in this bot whose shop has a default bot reseller price gets that price as its reseller price,
  // replacing one the bot owner typed. User prices and plans without a default stay as they are.
  router.post('/ctl/products/reseller-default', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const settings = await publicSettings(pool);
    const plans = (await shopCatalog(pool, req.bot)).flatMap(p => p.plans).filter(pl => !pl.own);
    const defaults = await botDefaults(pool, req.bot, plans);
    let found = 0, changed = 0;
    for (const pl of plans) {
      const reseller = defaultReseller(toPaise(costRupees(pl.cost_cents, settings.inr_per_usd)), defaults.get(pl.id));
      if (reseller <= 0) continue;
      found++;
      const cost = floorPaise(pl, settings.inr_per_usd);
      // The owner's save: this price is the new reseller minimum, with its margin over today's cost.
      changed += (await pool.query(`UPDATE bot_plan_prices SET reseller_price_paise=$3,reseller_margin=$4::jsonb,reseller_min_price_paise=$5 WHERE bot_id=$1 AND plan_id=$2
        AND (reseller_price_paise IS DISTINCT FROM $3 OR reseller_min_price_paise IS DISTINCT FROM $5)`,
        [req.bot.id, pl.id, reseller, cost > 0 ? JSON.stringify(asMargin(reseller, cost)) : null, cost > 0 ? reseller : null])).rowCount;
    }
    if (changed) await logEvent(pool, req.bot.id, `Default reseller price used: ${changed} plan price(s) set`);
    res.json({ ok: true, plans: found, changed });
  });
  // Launch plans are ordinary plans in this shop, so there is no separate launch price list.
  router.get('/ctl/glory', (req, res) => res.json({ plans: [] }));
  router.post('/ctl/plans/:planId', async (req, res) => {
    const planId = idSchema.parse(req.params.planId);
    // Bot prices by margin (owner's rule 2026-12-25): a plan with a cost takes a user margin and a reseller margin (null = none: not on
    // sale / no reseller price). A plain price is still taken for the owner's own products, and from an older screen, where it is kept
    // as a fixed margin over the cost.
    const input = z.union([z.object({ price: rupeeInput, reseller_price: rupeeInput }).strict(),
      z.object({ margin: planMarginInput.nullable(), reseller_margin: planMarginInput.nullable() }).strict()]).parse(req.body);
    const pl = await planOf(req.bot, planId), cost = floorPaise(pl, (await publicSettings(pool)).inr_per_usd);
    let user, reseller;
    if ('margin' in input) {
      if (!(cost > 0)) throw new ApiError(400, 'This plan has no cost, so it takes a price, not a margin');
      user = input.margin; reseller = input.reseller_margin;
    } else {
      await notBelowCost(pl, [['The user price', input.price], ['The reseller price', input.reseller_price]]);
      user = toPaise(input.price); reseller = toPaise(input.reseller_price);
      if (cost > 0) { user = asMargin(user, cost); reseller = asMargin(reseller, cost); }
    }
    // The owner's save (plan-margins.js): each price becomes its own new minimum with its margin; a price with no cost stays a plain price.
    const was = cost > 0 ? livePrices((await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1 AND plan_id=$2', [req.bot.id, planId])).rows[0], cost) : null;
    const plain = paise => ({ price: paise, margin: null, min: null });
    const saved = cost > 0 ? [ownerSave(cost, user, was && { price: was.price_paise, margin: was.margin, min: was.min_price_paise }),
      ownerSave(cost, reseller, was && { price: was.reseller_price_paise, margin: was.reseller_margin, min: was.reseller_min_price_paise })] : [plain(user), plain(reseller)];
    const json = m => (m ? JSON.stringify(m) : null);
    await pool.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise,margin,reseller_margin,min_price_paise,reseller_min_price_paise) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)
      ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise,margin=EXCLUDED.margin,reseller_margin=EXCLUDED.reseller_margin,
        min_price_paise=EXCLUDED.min_price_paise,reseller_min_price_paise=EXCLUDED.reseller_min_price_paise`,
      [req.bot.id, planId, saved[0].price, saved[1].price, json(saved[0].margin), json(saved[1].margin), saved[0].min, saved[1].min]);
    res.json({ ok: true, price: toRupees(saved[0].price), reseller_price: toRupees(saved[1].price) });
  });
  router.post('/ctl/products/:pid/emoji', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    const { emoji_id } = z.object({ emoji_id: emojiInput }).strict().parse(req.body);
    await productOf(req.bot, pid);
    await pool.query(`INSERT INTO bot_products(bot_id,product_id,emoji_id) VALUES ($1,$2,$3)
      ON CONFLICT(bot_id,product_id) DO UPDATE SET emoji_id=EXCLUDED.emoji_id`, [req.bot.id, pid, storedEmoji(emoji_id)]);
    res.json({ ok: true });
  });
  // The bot owner's own name and button colour for a product, in this bot only. Nothing of the shop's product is written: it is still
  // found by its id, so a Load, an auto load, the margins and every order work the same. An empty name (or the shop's own) puts the shop's name back.
  router.post('/ctl/products/:pid/look', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    const input = z.object({ name: z.string().trim().max(MAX_LABEL).regex(/^[^\r\n]*$/, 'A name is one line').optional(), color: z.enum(DESIGN_COLORS).optional() }).strict().parse(req.body);
    const product = (await shopCatalog(pool, req.bot)).find(p => p.id === pid);
    if (!product) throw new ApiError(404, 'This product is not in your shop');
    const name = input.name === undefined ? null : (input.name === product.name ? '' : input.name);
    await pool.query(`INSERT INTO bot_products(bot_id,product_id,display_name,color) VALUES ($1,$2,COALESCE($3,''),COALESCE($4,''))
      ON CONFLICT(bot_id,product_id) DO UPDATE SET display_name=COALESCE($3,bot_products.display_name),color=COALESCE($4,bot_products.color)`,
      [req.bot.id, pid, name, input.color ?? null]);
    res.json({ ok: true, name: name || product.name, shop_name: product.name });
  });
  // Owner's rule (2026-12-31): one button colour that every product of the bot follows, new ones too. No red: that means maintenance.
  router.post('/ctl/products/color', async (req, res) => {
    const { color } = z.object({ color: z.enum(ALL_COLORS) }).strict().parse(req.body);
    await pool.query("UPDATE hosted_bots SET settings=settings||jsonb_build_object('product_color',$2::text) WHERE id=$1", [req.bot.id, color]);
    res.json({ ok: true, color });
  });
  router.post('/ctl/products/:pid/flags', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    // hidden: the bot owner takes the product off the bot's list altogether; its prices stay saved for when it is shown again.
    const input = z.object({ maintenance: z.boolean().optional(), stock_out: z.boolean().optional(), hidden: z.boolean().optional() }).strict().parse(req.body);
    await productOf(req.bot, pid);
    await pool.query(`INSERT INTO bot_products(bot_id,product_id,maintenance,stock_out,hidden) VALUES ($1,$2,COALESCE($3,false),COALESCE($4,false),COALESCE($5,false))
      ON CONFLICT(bot_id,product_id) DO UPDATE SET maintenance=COALESCE($3,bot_products.maintenance),stock_out=COALESCE($4,bot_products.stock_out),hidden=COALESCE($5,bot_products.hidden),
        is_new=bot_products.is_new AND COALESCE($5,true)`,   // shown by its owner: no longer new
      [req.bot.id, pid, input.maintenance ?? null, input.stock_out ?? null, input.hidden ?? null]);
    res.json({ ok: true });
  });

  // ---- The bot owner's own products and their uploaded keys ----
  ownStockRoutes(router, pool, { logEvent, shopCatalog, settled });
  // ---- Event discount: a percentage or rupees off, for all products or one ----
  discountRoutes(router, pool, { logEvent, shopCatalog });
  // ---- Saved price lists (presets) of the bot's own user and reseller prices ----
  pricePresetRoutes(router, pool, { logEvent, plans: async bot => { const rate = (await publicSettings(pool)).inr_per_usd;
    return (await shopCatalog(pool, bot)).flatMap(p => p.plans.map(pl => ({ id: pl.id, product: p.name, label: pl.label, floor: floorPaise(pl, rate) }))); } });

  // ---- Orders the real admin shop left without a clear answer (only bots on the real shop's API) ----
  // The real shop may or may not have made the key, so nothing is retried: the bot owner looks in their real-shop account and decides.
  const WAIT_MS = 60000;
  router.get('/ctl/waiting', async (req, res) => {
    const rows = await pool.query(`SELECT id,item,tg_user_id,price_paise,guild_id,launch,created_at FROM bot_purchases
      WHERE bot_id=$1 AND status='pending' AND direct_ref<>'' AND created_at<now()-interval '60 seconds' ORDER BY created_at,id LIMIT 50`, [req.bot.id]);
    res.json({ orders: rows.rows.map(r => ({ id: r.id, item: r.item, user_id: String(r.tg_user_id), price: toRupees(r.price_paise), guild_id: r.guild_id,
      state: typeof r.launch?.state === 'string' ? r.launch.state : '', date: stamp(r.created_at) })) });
  });
  router.post('/ctl/waiting/:pid', async (req, res) => {
    const input = z.object({ action: z.enum(['complete', 'refund']), key: z.string().trim().max(2000).optional() }).strict().parse(req.body);
    const purchase = one(await pool.query("SELECT * FROM bot_purchases WHERE id=$1 AND bot_id=$2 AND direct_ref<>''", [idSchema.parse(req.params.pid), req.bot.id]));
    if (purchase.status !== 'pending') throw new ApiError(409, 'This order is already settled');
    if (Date.now() - new Date(purchase.created_at).getTime() < WAIT_MS) throw new ApiError(409, 'The order may still be on its way. Wait a minute.');
    if (input.action === 'complete' && !purchase.guild_id && !input.key) throw new ApiError(400, 'Paste the key the customer should get');
    const outcome = input.action === 'complete' ? await completePurchase(pool, req.bot, purchase.id, null, purchase.guild_id ? '' : input.key)
      : await refundPurchase(pool, purchase.id, 'Refunded by the bot owner');
    if (!outcome.changed) throw new ApiError(409, 'This order is already settled');
    await audit(pool, req, `bot_order_${input.action}`, 'bot_purchase', purchase.id, { bot: req.bot.id });
    await req.app.locals.botRuntime?.tellPurchase?.(req.bot, outcome);
    res.json({ ok: true });
  });

  // ---- Categories ----
  const ownCategory = async (bot, id) => one(await pool.query('SELECT * FROM bot_categories WHERE id=$1 AND bot_id=$2', [idSchema.parse(id), bot.id]));
  router.get('/ctl/categories', async (req, res) => {
    const products = await shop(req.bot);
    const cats = await pool.query('SELECT id,name,emoji_id FROM bot_categories WHERE bot_id=$1 ORDER BY created_at,id', [req.bot.id]);
    const links = await pool.query('SELECT cp.category_id,cp.product_id FROM bot_category_products cp JOIN bot_categories c ON c.id=cp.category_id WHERE c.bot_id=$1', [req.bot.id]);
    const live = new Set(products.map(p => p.pid));
    res.json({ mode: req.bot.category_mode, max: MAX_CATEGORIES, other: { name: req.bot.other_name, emoji_id: req.bot.other_emoji },
      products: products.map(p => ({ pid: p.pid, name: p.name, visible: p.plans.some(pl => pl.visible) })),
      categories: cats.rows.map(c => { const pids = links.rows.filter(l => l.category_id === c.id && live.has(l.product_id)).map(l => l.product_id); return { ...c, pids, count: pids.length }; }) });
  });
  router.post('/ctl/categories/mode', async (req, res) => {
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    await pool.query('UPDATE hosted_bots SET category_mode=$2 WHERE id=$1', [req.bot.id, on]);
    res.json({ ok: true });
  });
  router.post('/ctl/categories/other', async (req, res) => {
    const input = z.object({ name: nameInput, emoji_id: emojiInput }).strict().parse(req.body);
    await pool.query('UPDATE hosted_bots SET other_name=$2,other_emoji=$3 WHERE id=$1', [req.bot.id, input.name, storedEmoji(input.emoji_id)]);
    res.json({ ok: true });
  });
  router.post('/ctl/categories', async (req, res) => {
    const input = z.object({ name: nameInput, emoji_id: emojiInput }).strict().parse(req.body);
    const row = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      const count = await client.query('SELECT count(*) AS total FROM bot_categories WHERE bot_id=$1', [req.bot.id]);
      if (Number(count.rows[0].total) >= MAX_CATEGORIES) throw new ApiError(409, `You can have at most ${MAX_CATEGORIES} categories`);
      return one(await client.query('INSERT INTO bot_categories(id,bot_id,name,emoji_id) VALUES ($1,$2,$3,$4) RETURNING id,name,emoji_id', [randomUUID(), req.bot.id, input.name, storedEmoji(input.emoji_id)]));
    });
    res.status(201).json(row);
  });
  router.post('/ctl/categories/:cid', async (req, res) => {
    const cat = await ownCategory(req.bot, req.params.cid);
    const input = z.object({ name: nameInput, emoji_id: emojiInput }).strict().parse(req.body);
    await pool.query('UPDATE bot_categories SET name=$2,emoji_id=$3 WHERE id=$1', [cat.id, input.name, storedEmoji(input.emoji_id)]);
    res.json({ ok: true });
  });
  router.delete('/ctl/categories/:cid', async (req, res) => {
    const cat = await ownCategory(req.bot, req.params.cid);
    await pool.query('DELETE FROM bot_categories WHERE id=$1', [cat.id]);
    res.status(204).end();
  });
  router.post('/ctl/categories/:cid/products', async (req, res) => {
    const cat = await ownCategory(req.bot, req.params.cid);
    const input = z.object({ pid: idSchema, on: z.boolean() }).strict().parse(req.body);
    await productOf(req.bot, input.pid);
    if (input.on) await pool.query('INSERT INTO bot_category_products(category_id,product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cat.id, input.pid]);
    else await pool.query('DELETE FROM bot_category_products WHERE category_id=$1 AND product_id=$2', [cat.id, input.pid]);
    res.json({ ok: true });
  });

  // ---- Users (the bot's own customers) ----
  // The list can be narrowed by kind (USER_FILTERS), by a wallet range in rupees and put in order (USER_SORTS). `filters: true` tells
  // the website this server understands them; `total` is how many customers match, of which at most 100 are sent.
  router.get('/ctl/users', async (req, res) => {
    const rupees = z.preprocess(v => v === '' || v == null ? undefined : v, z.coerce.number().min(0).max(9999999).optional());
    const input = z.object({ q: z.string().trim().max(100).default(''), filter: z.enum(Object.keys(USER_FILTERS)).default('all'), sort: z.enum(Object.keys(USER_SORTS)).default('newest'), min: rupees, max: rupees })
      .parse({ q: req.query.q, filter: req.query.filter, sort: req.query.sort, min: req.query.min, max: req.query.max });
    const like = `%${input.q.replace(/^@/, '').replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await pool.query(`SELECT tg_user_id,name,username,wallet_paise,is_reseller,is_banned,phone,count(*) OVER() AS total FROM bot_users u
      WHERE bot_id=$1${USER_FILTERS[input.filter]} AND ($2='' OR tg_user_id::text LIKE $3 OR username ILIKE $3 OR name ILIKE $3 OR phone LIKE $3)
        AND ($4::bigint IS NULL OR wallet_paise>=$4) AND ($5::bigint IS NULL OR wallet_paise<=$5)
      ORDER BY ${USER_SORTS[input.sort]},tg_user_id LIMIT 100`, [req.bot.id, input.q, like, input.min == null ? null : toPaise(input.min), input.max == null ? null : toPaise(input.max)]);
    res.json({ filters: true, details: true, total: Number(rows.rows[0]?.total ?? 0),
      users: rows.rows.map(u => ({ user_id: String(u.tg_user_id), name: u.name, username: u.username, wallet_inr: toRupees(u.wallet_paise), is_reseller: u.is_reseller, is_banned: u.is_banned, phone: u.phone })) });
  });
  // One customer, with everything the bot keeps about them (userDetails). `details: true` in the list tells the website this exists.
  router.get('/ctl/users/:uid/details', async (req, res) => { res.json(await userDetails(pool, req.bot.id, await botUser(req.bot, req.params.uid))); });
  router.post('/ctl/users/:uid/flags', async (req, res) => {
    const user = await botUser(req.bot, req.params.uid);
    const input = z.object({ is_banned: z.boolean().optional(), is_reseller: z.boolean().optional() }).strict().parse(req.body);
    // was_reseller: this customer has held the role before, so getting it again is "reactivated".
    const event = input.is_reseller === undefined ? '' : resellerEvent(user.is_reseller, input.is_reseller, user.was_reseller);
    await pool.query('UPDATE bot_users SET is_banned=COALESCE($3,is_banned),is_reseller=COALESCE($4,is_reseller),was_reseller=was_reseller OR $5 WHERE bot_id=$1 AND tg_user_id=$2',
      [req.bot.id, user.tg_user_id, input.is_banned ?? null, input.is_reseller ?? null, Boolean(event)]);
    // The reseller banner, when the bot owner switched it on. Never fails the save.
    const banner = event ? await sendRoleBanner((method, body) => tgPremium(pool, fetcher, req.bot.bot_token, method, body, { botId: req.bot.id }), req.bot, user.tg_user_id, event) : false;
    res.json({ ok: true, banner });
  });
  // Adds to or takes from a customer's rupee wallet inside the bot; it can never go below zero.
  router.post('/ctl/users/:uid/balance', async (req, res) => {
    const { amount_inr } = z.object({ amount_inr: z.number().min(-9999999).max(9999999).refine(v => v !== 0, 'Enter an amount') }).strict().parse(req.body);
    const uid = tgId.parse(req.params.uid);
    const wallet = await transaction(pool, async client => {
      const user = one(await client.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2 FOR UPDATE', [req.bot.id, uid]));
      const next = Number(user.wallet_paise) + toPaise(amount_inr);
      if (next < 0) throw new ApiError(409, 'This user does not have that much balance');
      if (next > 99999999999) throw new ApiError(409, 'Balance limit exceeded');
      await client.query('UPDATE bot_users SET wallet_paise=$3 WHERE bot_id=$1 AND tg_user_id=$2', [req.bot.id, uid, next]);
      await logEvent(client, req.bot.id, `Wallet of user ${uid} changed by ₹${amount_inr} from the website`);
      return next;
    });
    res.json({ wallet_inr: toRupees(wallet) });
  });
  router.get('/ctl/users/:uid/prices', async (req, res) => {
    const user = await botUser(req.bot, req.params.uid);
    const rows = await pool.query('SELECT plan_id,price_paise FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2', [req.bot.id, user.tg_user_id]);
    res.json({ prices: rows.rows.map(r => ({ plan_id: r.plan_id, price: toRupees(r.price_paise) })) });
  });
  router.post('/ctl/users/:uid/prices', async (req, res) => {
    const user = await botUser(req.bot, req.params.uid);
    const input = z.object({ plan_id: idSchema, price: rupeeInput }).strict().parse(req.body);
    await notBelowCost(await planOf(req.bot, input.plan_id), [['This price', input.price]]);
    await pool.query(`INSERT INTO bot_user_prices(bot_id,tg_user_id,plan_id,price_paise) VALUES ($1,$2,$3,$4)
      ON CONFLICT(bot_id,tg_user_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise`, [req.bot.id, user.tg_user_id, input.plan_id, toPaise(input.price)]);
    res.json({ ok: true });
  });
  router.delete('/ctl/users/:uid/prices/:planId', async (req, res) => {
    const user = await botUser(req.bot, req.params.uid);
    await pool.query('DELETE FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2 AND plan_id=$3', [req.bot.id, user.tg_user_id, idSchema.parse(req.params.planId)]);
    res.status(204).end();
  });

  // ---- Payment, shop details, switches, connection ----
  router.get('/ctl/settings', async (req, res) => {
    const saved = req.bot.settings ?? {};
    const out = { payment_provider: saved.payment_provider === 'paytm' ? 'paytm' : 'fampay', store_display_name: saved.store_display_name ?? req.bot.name };
    for (const key of Object.keys(TEXT_KEYS)) if (key !== 'store_display_name') out[key] = saved[key] ?? '';
    for (const key of SWITCH_KEYS) out[key] = saved[key] === '1' ? '1' : '0';
    for (const key of SECRET_KEYS) out[key] = maskSecret(saved[key]);
    // The real admin shop box exists only on bots the admin opened it for.
    if (!req.bot.direct_api) delete out[DIRECT_KEY];
    for (const key of hiddenPaymentKeys(req.bot)) delete out[key];
    const payer = await shopPayer(pool, req.bot);
    // api_payer: the other account whose products, prices and wallet this bot uses ('' = the bot owner's own). api_problem: why the saved key does not work.
    res.json({ api_payer: payer.own || payer.problem ? '' : payer.username, api_problem: payer.problem ? KEY_PROBLEMS[payer.problem] : '', settings: out, famgateway: Boolean(req.bot.famgateway), api_auto: !saved.store_api_key, direct_allowed: Boolean(req.bot.direct_api), direct_on: directOn(req.bot) });
  });
  router.post('/ctl/settings', async (req, res) => {
    const { values } = z.object({ values: z.record(z.string(), z.string().max(300)) }).strict().parse(req.body);
    const next = {};
    for (const [key, raw] of Object.entries(values)) {
      const value = raw.trim();
      if (hiddenPaymentKeys(req.bot).includes(key)) throw new ApiError(400, 'Unknown setting');
      if (key === 'payment_provider') { if (value !== 'fampay' && value !== 'paytm') throw new ApiError(400, 'Choose FamPay or Paytm'); next[key] = value; }
      else if (SWITCH_KEYS.includes(key)) next[key] = value === '1' ? '1' : '0';
      else if (key === DIRECT_KEY && !req.bot.direct_api) throw new ApiError(400, 'Unknown setting');
      else if (SECRET_KEYS.includes(key)) { if (!value.includes('•')) next[key] = value; }   // a masked hint sent back means "unchanged"
      else if (key in TEXT_KEYS) {
        if (value.length > TEXT_KEYS[key]) throw new ApiError(400, 'That value is too long');
        if (key in NUMBER_KEYS && value && !/^\d{1,8}(\.\d{1,2})?$/.test(value)) throw new ApiError(400, 'Enter a number');
        if (key in NUMBER_KEYS && Number(value) > NUMBER_KEYS[key]) throw new ApiError(400, `That number is too big (most ${NUMBER_KEYS[key]})`);
        next[key] = value;
      } else throw new ApiError(400, 'Unknown setting');
    }
    // The two spin chances share one wheel, so together they cannot pass 100%.
    const merged = { ...(req.bot.settings ?? {}), ...next };
    // Owner's rule: a bot keeps only one of the two product API keys, never both.
    if (req.bot.direct_api) {
      if (next[DIRECT_KEY] && merged.store_api_key) throw new ApiError(400, 'Remove your Shop Collection API key first. Then you can set the Real Admin Shop API token.');
      if (next.store_api_key && merged[DIRECT_KEY]) throw new ApiError(400, 'Remove your Real Admin Shop API token first. Then you can set the Shop Collection API key.');
    } else if (next.store_api_key && merged[DIRECT_KEY]) next[DIRECT_KEY] = '';   // the Real Admin Shop box is closed: its old token goes when a Shop Collection key is saved
    if (Number(merged.spin_balance_pct || 0) + Number(merged.spin_coupon_pct || 0) > 100) throw new ApiError(400, 'The two Lucky Spin chances cannot add up to more than 100%');
    const after = { ...req.bot, settings: { ...merged, ...next } };
    const payer = await shopPayer(pool, after);
    // A key nobody can be charged for is not saved (a key that was saved before stays as it is until it is replaced).
    if (next.store_api_key && payer.problem) throw new ApiError(400, KEY_PROBLEMS[payer.problem]);
    const was = await shopPayer(pool, req.bot);
    await pool.query("UPDATE hosted_bots SET settings=settings||$2::jsonb,key_problem_told=CASE WHEN $3::boolean THEN '' ELSE key_problem_told END WHERE id=$1", [req.bot.id, JSON.stringify(next), 'store_api_key' in next]);
    // Owner's rule 2026-12-25: a bot shows no shop product until its API key is set; the moment the Shop Collection API key is saved for the first
    // time, every plan its owner can sell goes on sale at the default bot prices (never below the owner's cost) and into the default categories,
    // without a first Load. A price the owner already typed stays.
    // The same happens when the key is changed to another account's: the bot now sells that account's products at that account's cost.
    let priced = 0;
    if (String(next.store_api_key ?? '').trim() && !directOn(after) && (!String(req.bot.settings?.store_api_key ?? '').trim() || was.userId !== payer.userId)) {
      const catalog = (await sellerCatalog(pool, payer.userId));
      priced = await setDefaultPrices(pool, after, catalog.flatMap(p => p.plans), (await publicSettings(pool)).inr_per_usd);
      if (priced) await logEvent(pool, req.bot.id, `API key set. Default prices put on ${priced} plan(s)`);
      await applyDefaultCategories(pool, after, catalog, MAX_CATEGORIES);
    }
    res.json({ ok: true, priced });
  });

  // A trial send goes to the bot admin's own Telegram only, so the owner sees a message exactly as customers would before anyone else gets it.
  const sendToBotAdmin = async (bot, body, buttons, picture = null) => {
    try { return await sendNoticeMessage(pool, (method, message) => tgPremium(pool, fetcher, bot.bot_token, method, message, { botId: bot.id }), noticeMessage(Number(bot.admin_telegram_id), body, buttons), picture); }
    catch (error) {
      if (!(error instanceof TelegramError) || !error.status) throw new ApiError(502, 'Telegram could not be reached. Try again.');
      throw new ApiError(400, `Telegram answered: ${error.description.replace(/\s+/g, ' ').slice(0, 150)}. Open your bot${bot.bot_username ? ` @${bot.bot_username}` : ''} in Telegram from the bot admin account (ID ${bot.admin_telegram_id}) and press Start once, then try again.`);
    }
  };

  // ---- Design: the bot owner's own texts and buttons for the bot's screens. Looks only; what a button does is never part of it. ----
  // The page shows the bot's own products on the Shop preview, laid out exactly as its customers get them.
  const designPage = async bot => {
    const products = productRows(await botCatalog(pool, bot, { tg_user_id: 0 })).slice(0, 30)
      .map(row => row.map(p => ({ label: productLabel(p), color: p.maintenance ? 'red' : 'blue', opens: 'product', icon: !p.maintenance && /^\d+$/.test(p.emoji) })));
    return designView(bot, await defaultDesign(pool), products);
  };
  router.get('/ctl/design', async (req, res) => res.json(await designPage(req.bot)));
  router.post('/ctl/design', async (req, res) => {
    const next = cleanDesign(req.body);
    await pool.query('UPDATE hosted_bots SET design=$2::jsonb WHERE id=$1', [req.bot.id, JSON.stringify(next)]);
    const changed = SCREENS.filter(s => next.screens[s.id]).map(s => s.title);
    await logEvent(pool, req.bot.id, changed.length ? `Bot design saved. Your own design is used on: ${changed.join(', ')}` : 'Bot design saved: every screen uses the standard design');
    res.json({ ok: true, ...(await designPage({ ...req.bot, design: next })) });
  });
  // How the product buttons of the bot's Shop are laid out: two on a line (half line) or one on a line (full line). Saved at once.
  // An older website sends { full }.
  router.post('/ctl/design/products-line', async (req, res) => {
    const input = z.union([z.object({ layout: z.enum(PRODUCT_LAYOUTS) }).strict(), z.object({ full: z.boolean() }).strict()]).parse(req.body);
    const layout = 'layout' in input ? input.layout : input.full ? 'full' : 'half';
    await pool.query('UPDATE hosted_bots SET products_layout=$2,products_full_line=$3 WHERE id=$1', [req.bot.id, layout, layout === 'full']);
    await logEvent(pool, req.bot.id, `Product buttons are now shown on a ${layout} line`);
    res.json({ ok: true, products_layout: layout, products_full_line: layout === 'full' });
  });
  // Whether a message is widened to the width of the buttons under it (layout.js). Saved at once.
  router.post('/ctl/design/wide-messages', async (req, res) => {
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    await pool.query('UPDATE hosted_bots SET wide_messages=$2 WHERE id=$1', [req.bot.id, on]);
    await logEvent(pool, req.bot.id, on ? 'Messages are now as wide as their buttons' : 'Messages are no longer widened to their buttons');
    res.json({ ok: true, wide_messages: on });
  });
  // One letter style for the name of every button the bot shows (fonts.js). Saved at once.
  router.post('/ctl/design/button-font', async (req, res) => {
    const { font } = z.object({ font: z.enum(BUTTON_FONT_IDS) }).strict().parse(req.body);
    await pool.query('UPDATE hosted_bots SET button_font=$2 WHERE id=$1', [req.bot.id, font]);
    await logEvent(pool, req.bot.id, `Button style changed to ${BUTTON_FONTS.find(f => f.id === font).label}`);
    res.json({ ok: true, button_font: font });
  });

  // ---- The owner's own premium emojis: sent to the bot in Telegram by the bot admin, listed here. One list shared by every bot; only the main admin removes one (design.js). ----
  router.get('/ctl/emojis', async (req, res) => res.json(await emojiView(pool, req.bot)));
  router.delete('/ctl/emojis/:n', () => { throw new ApiError(403, 'Only the main admin can remove an emoji from the shared list'); });

  // ---- Purchase notifications (closed until the shop admin opens them for this bot) ----
  const NOTIFY_CLOSED = 'Purchase notifications are not open for this bot yet. Ask the admin to turn them on.';
  // The last real events and how each ended, so the owner sees whether anything was sent after a real purchase (a test is not in this list).
  const recent = async (table, id) => (await pool.query(`SELECT kind,state,created_at FROM ${table} WHERE bot_id=$1 ORDER BY created_at DESC,id LIMIT 5`, [id])).rows;
  // The bot's newest delivered sale and whether anything was made for it: `sent` when a row exists in `table`, `old_server` when the sale
  // was delivered by a copy of the server older than this check (it stamps no version), `note` why no purchase message was made.
  const lastSale = async (table, id) => {
    const p = (await pool.query(`SELECT p.item,p.settled_at,p.notice_note,
      EXISTS(SELECT 1 FROM ${table} n WHERE n.bot_id=p.bot_id AND ${table === 'bot_admin_alerts' ? "n.kind='purchase' AND n.ref=p.id::text" : 'n.purchase_id=p.id'}) AS sent,
      (p.served_by='' AND p.settled_at > (SELECT applied_at FROM schema_migrations WHERE name='024_sale_served_by.sql')) AS old_server
      FROM bot_purchases p WHERE p.bot_id=$1 AND p.status='completed' ORDER BY p.settled_at DESC NULLS LAST LIMIT 1`, [id])).rows[0];
    return p ? { item: p.item, at: p.settled_at, sent: p.sent, old_server: p.old_server === true, note: table === 'bot_admin_alerts' ? '' : p.notice_note } : null;
  };
  router.get('/ctl/notify', async (req, res) => res.json({ allowed: Boolean(req.bot.notify_allowed), ...savedNotify(req.bot), fields: NOTICE_FIELDS, max_buttons: MAX_BUTTONS, button_colors: BUTTON_COLORS, default_text: DEFAULT_TEXT, card_text: CARD_TEXT, can_test_me: true, emoji_tokens: true, text_styles: true, channels: true,
    image_id: req.bot.notify_allowed ? await noticeImageId(pool, req.bot.id) : '', max_caption: MAX_CAPTION,
    ...(req.bot.notify_allowed ? { recent: await recent('bot_purchase_notices', req.bot.id), last_sale: await lastSale('bot_purchase_notices', req.bot.id) } : { recent: [] }) }));
  router.post('/ctl/notify', async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    const next = cleanNotify(req.body, savedNotify(req.bot));
    await pool.query('UPDATE hosted_bots SET notify=$2::jsonb WHERE id=$1', [req.bot.id, JSON.stringify(next)]);
    await logEvent(pool, req.bot.id, `Purchase notifications saved: broadcast ${next.broadcast_on ? 'on' : 'off'}, group ${next.group_on ? 'on' : 'off'}, channel ${next.channel_on ? 'on' : 'off'}`);
    res.json({ ok: true });
  });
  // The picture above the message, saved at once when it is chosen and used for every destination. app.js lets this one request be larger.
  router.get('/ctl/notify/image', async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    res.json(await noticeImageView(pool, cloud, req.bot.id));
  });
  router.post('/ctl/notify/image', async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    const id = await saveNoticeImage(pool, cloud, req.bot.id, cleanImage(req.body));
    await logEvent(pool, req.bot.id, 'Purchase message image saved');
    res.json({ ok: true, image_id: id });
  });
  router.delete('/ctl/notify/image', async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    await dropNoticeImage(pool, cloud, req.bot.id);
    await logEvent(pool, req.bot.id, 'Purchase message image removed');
    res.json({ ok: true });
  });
  // Sends the saved message with a made-up buyer to the saved group or channel right now, so the owner sees it arrive (or reads why Telegram refused it).
  const testIn = where => async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    const cfg = savedNotify(req.bot); const channel = where === 'channel';
    const field = channel ? 'channel_chat' : 'group_chat';
    if (!cfg[field]) throw new ApiError(400, channel ? 'Save a channel first' : 'Save a Group ID first');
    if (!cfg.text) throw new ApiError(400, 'Save the purchase message first');
    const picture = await loadNoticeImage(pool, cloud, req.bot.id);
    let outcome = 'none';
    try {
      const worked = await sendToGroup(async id => { outcome = await sendNoticeMessage(pool, (method, body) => tgPremium(pool, fetcher, req.bot.bot_token, method, body, { botId: req.bot.id }),
        noticeMessage(id, sampleNotice(cfg, req.bot), noticeButtons(cfg, req.bot), channel ? '' : cfg.group_topic), picture); }, cfg[field]);
      // The ID was typed without its minus or "-100": the spelling Telegram accepted is saved, so real purchases use it straight away.
      if (worked !== cfg[field]) await pool.query('UPDATE hosted_bots SET notify=jsonb_set(notify,ARRAY[$3::text],to_jsonb($2::text)) WHERE id=$1', [req.bot.id, worked, field]);
    }
    catch (error) {
      const said = error instanceof TelegramError && error.status ? `Telegram answered: ${error.description.replace(/\s+/g, ' ').slice(0, 150)}.` : 'Telegram could not be reached. Try again.';
      throw new ApiError(400, `${said} ${error instanceof TelegramError && error.status ? (channel ? channelHint : groupHint)(error.description) : ''}`.trim());
    }
    res.json({ ok: true, warning: [imageWarning(outcome), notifyOffReason(cfg, where)].filter(Boolean).join(' ') });
  };
  router.post('/ctl/notify/test', testIn('group'));
  router.post('/ctl/notify/test-channel', testIn('channel'));

  // The same sample, sent to the bot admin alone: how the "broadcast to all bot users" message looks in a private chat.
  router.post('/ctl/notify/test-me', async (req, res) => {
    if (!req.bot.notify_allowed) throw new ApiError(403, NOTIFY_CLOSED);
    const cfg = savedNotify(req.bot);
    if (!cfg.text) throw new ApiError(400, 'Save the purchase message first');
    const outcome = await sendToBotAdmin(req.bot, sampleNotice(cfg, req.bot), noticeButtons(cfg, req.bot), await loadNoticeImage(pool, cloud, req.bot.id));
    res.json({ ok: true, warning: [imageWarning(outcome), notifyOffReason(cfg, 'me')].filter(Boolean).join(' ') });
  });

  // ---- Admin alerts (closed until the shop admin opens them for this bot). The alert bot's token never goes back to the screen. ----
  const ALERTS_CLOSED = 'Admin alerts are not open for this bot yet. Ask the admin to turn them on.';
  const alertsView = bot => { const a = savedAlerts(bot); return { allowed: Boolean(bot.alerts_allowed), on: a.on, token_hint: maskSecret(a.token), bot_username: a.bot_username, send_admin: a.send_admin,
    extra_ids: a.extra_ids, events: a.events, kinds: ALERT_KINDS, max_ids: MAX_ALERT_IDS, admin_tg_id: String(bot.admin_telegram_id) }; };
  router.get('/ctl/alerts', async (req, res) => res.json(req.bot.alerts_allowed ? { ...alertsView(req.bot), recent: await recent('bot_admin_alerts', req.bot.id), last_sale: await lastSale('bot_admin_alerts', req.bot.id) } : { allowed: false }));
  router.post('/ctl/alerts', async (req, res) => {
    if (!req.bot.alerts_allowed) throw new ApiError(403, ALERTS_CLOSED);
    const { tokenChanged, ...next } = cleanAlerts(req.body, req.bot);
    if (tokenChanged) {
      // A bot that already sells as a hosted shop cannot be the alert bot: its messages would land in a shop.
      if ((await pool.query('SELECT 1 FROM hosted_bots WHERE bot_token=$1', [next.token])).rows.length) throw new ApiError(400, 'This bot is already a hosted shop bot. Make a new bot in @BotFather for alerts.');
      let answer;
      try { answer = await (await fetcher(`https://api.telegram.org/bot${next.token}/getMe`, { signal: AbortSignal.timeout(8000) })).json(); }
      catch { throw new ApiError(502, 'Could not reach Telegram to check the alert bot token. Try again.'); }
      if (!answer?.ok || !answer.result?.is_bot) throw new ApiError(400, 'Telegram did not accept this alert bot token. Copy it again from @BotFather.');
      next.bot_username = String(answer.result.username ?? '').slice(0, 64);
    }
    await pool.query('UPDATE hosted_bots SET alerts=$2::jsonb WHERE id=$1', [req.bot.id, JSON.stringify(next)]);
    await logEvent(pool, req.bot.id, `Admin alerts saved: ${next.on ? 'on' : 'off'}${tokenChanged ? `, alert bot @${next.bot_username}` : ''}`);
    res.json({ ok: true, ...alertsView({ ...req.bot, alerts: next }) });
  });
  // Sends a made-up alert to every receiver right now, and says which of them it did not reach.
  router.post('/ctl/alerts/test', async (req, res) => {
    if (!req.bot.alerts_allowed) throw new ApiError(403, ALERTS_CLOSED);
    const cfg = savedAlerts(req.bot);
    if (!cfg.token) throw new ApiError(400, 'Save the alert bot token first');
    const to = alertRecipients(req.bot, cfg);
    if (!to.length) throw new ApiError(400, 'Choose who gets the alerts first');
    const failed = [];
    const sample = sampleAlert(await alertDesign(pool));   // the purchase alert as the admin designed it
    for (const id of to) {
      try { await tgPremium(pool, fetcher, cfg.token, 'sendMessage', alertMessage(id, `🧪 TEST\n${sample}`)); }
      catch (error) {
        failed.push({ id, reason: !(error instanceof TelegramError) || !error.status ? 'Telegram could not be reached' : error.status === 401 || error.status === 404 ? 'Telegram rejected the alert bot token'
          : `Telegram answered: ${error.description.replace(/\s+/g, ' ').slice(0, 120)}` });
      }
    }
    if (failed.length === to.length) throw new ApiError(400, `The test reached nobody. ${failed[0].reason}. Each receiver must open your alert bot${cfg.bot_username ? ` @${cfg.bot_username}` : ''} in Telegram and press Start once.`);
    // Why an alert emoji shows as premium or stays normal, for the owner: which of the emojis alerts use have a premium one saved.
    const premium = premiumCheck(`🧪${alertEmojis()}`, await premiumBook(pool).catch(() => null));
    res.json({ ok: true, sent: to.length - failed.length, failed, warning: alertsOffReason(req.bot, cfg), premium });
  });

  // ---- Broadcast ----
  const lastBroadcast = async id => (await pool.query('SELECT state,total,sent,failed,blocked FROM bot_broadcasts WHERE bot_id=$1 ORDER BY created_at DESC,id LIMIT 1', [id])).rows[0];
  router.get('/broadcast', async (req, res) => res.json({ ...((await lastBroadcast(req.bot.id)) ?? { state: 'idle', total: 0, sent: 0, failed: 0, blocked: 0 }), max_buttons: MAX_BUTTONS, button_colors: BUTTON_COLORS, can_test: true, emoji_tokens: true, text_styles: true }));
  const broadcastSchema = z.object({ text: z.string().trim().min(1).max(3500), buttons: z.array(z.unknown()).optional() }).strict();
  // Sends the typed message to the bot admin alone, as a trial; nothing is queued and no customer gets it.
  router.post('/broadcast/test', async (req, res) => {
    const { text, buttons: typed } = broadcastSchema.parse(req.body);
    await sendToBotAdmin(req.bot, text, noticeButtons({ buttons: cleanButtons(typed) }, req.bot));
    res.json({ ok: true });
  });
  router.post('/broadcast', async (req, res) => {
    const { text, buttons: typed } = broadcastSchema.parse(req.body);
    // Up to two link buttons under the message: open this bot, a chat with a username, or the owner's own link.
    const buttons = noticeButtons({ buttons: cleanButtons(typed) }, req.bot);
    await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      if ((await client.query("SELECT 1 FROM bot_broadcasts WHERE bot_id=$1 AND state='running'", [req.bot.id])).rows.length) throw new ApiError(409, 'A broadcast is already being sent');
      const total = Number((await client.query('SELECT count(*) AS total FROM bot_users WHERE bot_id=$1 AND is_banned=false', [req.bot.id])).rows[0].total);
      // With nobody to send to there is nothing for the bot to do, so it is finished at once.
      await client.query('INSERT INTO bot_broadcasts(id,bot_id,body,state,total,buttons) VALUES ($1,$2,$3,$4,$5,$6)', [randomUUID(), req.bot.id, text, total ? 'running' : 'done', total, JSON.stringify(buttons)]);
      await logEvent(client, req.bot.id, `Broadcast queued for ${total} users${buttons.length ? ` with ${buttons.length} button(s)` : ''}`);
    });
    res.status(201).json({ ok: true });
  });
  return router;
}
