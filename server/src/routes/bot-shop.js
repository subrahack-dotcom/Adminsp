import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { pricing } from '../pricing.js';
import { publicSettings } from '../settings.js';
import { audit, idSchema, one } from '../validation.js';
import { DIRECT_KEY, directCatalog, directOn, loadDirect } from '../bot/direct.js';
import { completePurchase, refundPurchase } from '../bot/purchases.js';
import { syncCatalog, upstreamConfig } from '../upstream.js';

export const MAX_CATEGORIES = 30;
// Keys that must never leave the server once saved; the screen only gets a masked hint.
const SECRET_KEYS = ['fampay_api_key', 'paytm_gateway_api_key', 'store_api_key', DIRECT_KEY];
const TEXT_KEYS = { store_display_name: 40, support_username: 64, usdt_rate: 12, reseller_upgrade_price: 12, referral_pct: 12, top_buyer_prize: 12,
  spin_balance_pct: 12, spin_coupon_pct: 12, spin_balance_min: 12, spin_balance_max: 12, spin_coupon_min: 12, spin_coupon_max: 12 };
// Settings that must be a number, with the largest value each may take.
const NUMBER_KEYS = { usdt_rate: 99999999, reseller_upgrade_price: 99999999, referral_pct: 50, top_buyer_prize: 99999999,
  spin_balance_pct: 100, spin_coupon_pct: 100, spin_balance_min: 1000, spin_balance_max: 1000, spin_coupon_min: 100, spin_coupon_max: 100 };
const SWITCH_KEYS = ['bot_maintenance', 'payment_maintenance', 'reseller_enabled', 'spin_enabled'];

export const maskSecret = value => (value ? '••••••••' + String(value).slice(-4) : '');
// Rupees typed on the screen <-> paise in the database.
export const toPaise = rupees => Math.round(Number(rupees) * 100);
export const toRupees = paise => Number(paise ?? 0) / 100;
// What the bot pays the seller for a key, shown in rupees at the admin's own rupee rate.
export const costRupees = (cents, inrPerUsd) => Math.round(Number(cents) * Number(inrPerUsd || 0)) / 100;
// A Telegram custom emoji ID is kept as digits; a normal emoji is marked so the bot can tell them apart.
export const storedEmoji = value => { const v = String(value ?? '').trim().replace(/^unicode:/, ''); return !v ? '' : /^\d+$/.test(v) ? v : `unicode:${v}`; };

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
  const products = await pool.query(`SELECT pr.id,pr.name,pr.source,pr.disabled FROM products pr WHERE pr.active=true AND pr.source IN ('upstream','stock')
    AND NOT EXISTS (SELECT 1 FROM hidden_products h WHERE h.product_id=pr.id AND h.user_id=$1) ORDER BY pr.name,pr.id`, [userId]);
  const plans = await pool.query('SELECT * FROM product_plans ORDER BY position,created_at');
  const { quote } = await pricing(pool, user);
  return products.rows.map(p => ({ id: p.id, name: p.name, source: p.source, disabled: Boolean(p.disabled),
    plans: plans.rows.filter(pl => pl.product_id === p.id && (p.disabled || !pl.disabled)).map(pl => ({ id: pl.id, label: pl.label, cost_cents: quote(pl).price,
      guild: p.source === 'upstream' && Boolean(pl.needs_guild_id) })) }));   // guild: a Glory launch for a Guild ID, not a key
}

// What one bot sells: the seller's catalogue; or, when the admin switched the bot to the real admin shop's API and its owner saved a token,
// the real shop's own catalogue (ordered straight there) together with this shop's own uploaded stock (still bought through the seller's account).
export async function shopCatalog(pool, bot) {
  const own = await sellerCatalog(pool, bot.user_id);
  if (!directOn(bot)) return own;
  return [...await directCatalog(pool, bot.id), ...own.filter(p => p.source === 'stock')].sort((a, b) => a.name.localeCompare(b.name));
}

// Load products first re-reads the main shop's parent catalogue, so a product the parent marks disable: true shows as maintenance at once.
// Best effort and at most once a minute: if the parent cannot be reached, the last saved states are used.
let lastRefresh = 0;
async function refreshMainShop(pool, fetcher) {
  if (Date.now() - lastRefresh < 60000) return;
  lastRefresh = Date.now();
  try {
    await transaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))");
      const cfg = await upstreamConfig(client);
      if (cfg.url && cfg.token) await syncCatalog(client, cfg, fetcher);
    });
  } catch (error) { console.warn('Main shop refresh during Load failed:', error?.message ?? error); }
}

// Manage My Shop for one hosted bot. Mounted under /hosting/bots/:id; every route checks the bot belongs to the signed-in seller.
export function botShopRouter(pool, { fetcher = fetch, checkToken } = {}) {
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
    const sold = new Map((await pool.query('SELECT plan_id,count(*) AS n FROM bot_orders WHERE bot_id=$1 AND plan_id IS NOT NULL GROUP BY plan_id', [bot.id])).rows.map(r => [r.plan_id, Number(r.n)]));
    return catalog.map(p => { const f = flags.get(p.id); return { pid: p.id, name: p.name, emoji_id: f?.emoji_id ?? '', disabled: p.disabled, maintenance: p.disabled || Boolean(f?.maintenance), stock_out: Boolean(f?.stock_out),
      plans: p.plans.map(pl => { const set = prices.get(pl.id); const price = toRupees(set?.price_paise); return { id: pl.id, duration: pl.label, price,
        reseller_price: toRupees(set?.reseller_price_paise), visible: price > 0, cost: costRupees(pl.cost_cents, settings.inr_per_usd), sold: sold.get(pl.id) ?? 0 }; }) }; });
  };
  const planOf = async (bot, planId) => {
    const found = (await shopCatalog(pool, bot)).some(p => p.plans.some(pl => pl.id === planId));
    if (!found) throw new ApiError(404, 'This plan is not in your shop');
  };
  const productOf = async (bot, productId) => {
    if (!(await shopCatalog(pool, bot)).some(p => p.id === productId)) throw new ApiError(404, 'This product is not in your shop');
  };
  const botUser = async (bot, uid) => one(await pool.query('SELECT * FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, tgId.parse(uid)]));

  router.get('/info', (req, res) => { const b = req.bot; res.json({ id: b.id, shop_name: b.name, bot_username: b.bot_username, admin_tg_id: String(b.admin_telegram_id), running: b.running && new Date(b.expires_at) > new Date() }); });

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
    await transaction(pool, async client => {
      await client.query('DELETE FROM hosted_bots WHERE id=$1', [req.bot.id]);
      await audit(client, req, 'hosted_bot_delete', 'hosted_bot', req.bot.id, { name: req.bot.name });
    });
    res.status(204).end();
  });

  // ---- Sales ----
  router.get('/ctl/dashboard', async (req, res) => {
    const id = req.bot.id;
    const day = "(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";
    const month = "(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";
    const o = one(await pool.query(`SELECT count(*) AS orders,COALESCE(sum(price_paise),0) AS revenue,
      count(*) FILTER (WHERE created_at>=${day}) AS orders_today,COALESCE(sum(price_paise) FILTER (WHERE created_at>=${day}),0) AS revenue_today,
      count(*) FILTER (WHERE created_at>=${month}) AS orders_month,COALESCE(sum(price_paise) FILTER (WHERE created_at>=${month}),0) AS revenue_month
      FROM bot_orders WHERE bot_id=$1`, [id]));
    const u = one(await pool.query(`SELECT count(*) AS users,count(*) FILTER (WHERE is_reseller) AS resellers,count(*) FILTER (WHERE is_banned) AS banned,
      COALESCE(sum(wallet_paise),0) AS wallet FROM bot_users WHERE bot_id=$1`, [id]));
    const top = await pool.query('SELECT item,count(*) AS orders,sum(price_paise) AS revenue FROM bot_orders WHERE bot_id=$1 GROUP BY item ORDER BY count(*) DESC,item LIMIT 5', [id]);
    const recent = await pool.query('SELECT item,tg_user_id,price_paise,created_at FROM bot_orders WHERE bot_id=$1 ORDER BY created_at DESC,id LIMIT 10', [id]);
    const plans = (await shop(req.bot)).flatMap(p => p.plans);
    res.json({ revenue_inr: toRupees(o.revenue), revenue_today_inr: toRupees(o.revenue_today), orders_today: Number(o.orders_today),
      revenue_month_inr: toRupees(o.revenue_month), orders_month: Number(o.orders_month), orders: Number(o.orders),
      users: Number(u.users), resellers: Number(u.resellers), banned: Number(u.banned), wallet_inr: toRupees(u.wallet),
      plans_live: plans.filter(p => p.visible).length, plans_total: plans.length,
      top: top.rows.map(t => ({ item: t.item, orders: Number(t.orders), revenue_inr: toRupees(t.revenue) })),
      recent: recent.rows.map(r => ({ item: r.item, user_id: String(r.tg_user_id), date: stamp(r.created_at), price_inr: toRupees(r.price_paise) })) });
  });

  // ---- Products ----
  router.get('/ctl/products', async (req, res) => res.json({ products: await shop(req.bot) }));
  // Load products: every plan goes on sale at the price of the API in use, and a plan already on sale is moved to that price too.
  // Owner's rule: after Load the bot shows exactly the source's price (this shop's price with its margins, or the real shop's price).
  // Reseller prices and per-customer prices are the bot owner's own and stay.
  router.post('/ctl/products/load', async (req, res) => {
    const settings = await publicSettings(pool);
    // A bot on the real admin shop's API first reads that shop's catalogue with its owner's token; its price there is the real shop's price, with no margin of this shop.
    const direct = directOn(req.bot);
    // Owner's rule: products load only from an API whose key is set. Real Admin Shop token first, else this shop's API key, else nothing.
    if (!direct && !String(req.bot.settings?.store_api_key ?? '').trim()) throw new ApiError(400, req.bot.direct_api ? 'API key is not set, so products cannot be loaded. Add your Real Admin Shop API token or your Shop Collection API key in the Payment tab first.' : 'API key is not set, so products cannot be loaded. Add your Shop Collection API key in the Payment tab first.');
    if (direct) await loadDirect(pool, fetcher, req.bot);
    else await refreshMainShop(pool, fetcher);
    const catalog = await shopCatalog(pool, req.bot);
    const plans = catalog.flatMap(p => p.plans);
    let added = 0;
    for (const pl of plans) {
      const paise = toPaise(costRupees(pl.cost_cents, settings.inr_per_usd));
      if (paise <= 0) continue;
      const done = await pool.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,$3,0)
        ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise WHERE bot_plan_prices.price_paise IS DISTINCT FROM EXCLUDED.price_paise`, [req.bot.id, pl.id, paise]);
      added += done.rowCount;
    }
    if (added) await logEvent(pool, req.bot.id, `Products loaded from the shop: ${added} plan price(s) set`);
    res.json({ ok: true, products: catalog.length, plans: plans.length, added, source: direct ? 'real' : 'shop' });
  });
  // Launch plans are ordinary plans in this shop, so there is no separate launch price list.
  router.get('/ctl/glory', (req, res) => res.json({ plans: [] }));
  router.post('/ctl/plans/:planId', async (req, res) => {
    const planId = idSchema.parse(req.params.planId);
    const input = z.object({ price: rupeeInput, reseller_price: rupeeInput }).strict().parse(req.body);
    await planOf(req.bot, planId);
    await pool.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,$3,$4)
      ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise`,
      [req.bot.id, planId, toPaise(input.price), toPaise(input.reseller_price)]);
    res.json({ ok: true });
  });
  router.post('/ctl/products/:pid/emoji', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    const { emoji_id } = z.object({ emoji_id: emojiInput }).strict().parse(req.body);
    await productOf(req.bot, pid);
    await pool.query(`INSERT INTO bot_products(bot_id,product_id,emoji_id) VALUES ($1,$2,$3)
      ON CONFLICT(bot_id,product_id) DO UPDATE SET emoji_id=EXCLUDED.emoji_id`, [req.bot.id, pid, storedEmoji(emoji_id)]);
    res.json({ ok: true });
  });
  router.post('/ctl/products/:pid/flags', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    const input = z.object({ maintenance: z.boolean().optional(), stock_out: z.boolean().optional() }).strict().parse(req.body);
    await productOf(req.bot, pid);
    await pool.query(`INSERT INTO bot_products(bot_id,product_id,maintenance,stock_out) VALUES ($1,$2,COALESCE($3,false),COALESCE($4,false))
      ON CONFLICT(bot_id,product_id) DO UPDATE SET maintenance=COALESCE($3,bot_products.maintenance),stock_out=COALESCE($4,bot_products.stock_out)`,
      [req.bot.id, pid, input.maintenance ?? null, input.stock_out ?? null]);
    res.json({ ok: true });
  });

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
  router.get('/ctl/users', async (req, res) => {
    const input = z.object({ q: z.string().trim().max(100).default(''), filter: z.enum(['all', 'reseller', 'banned']).default('all') }).parse({ q: req.query.q, filter: req.query.filter });
    const where = input.filter === 'reseller' ? ' AND is_reseller' : input.filter === 'banned' ? ' AND is_banned' : '';
    const like = `%${input.q.replace(/^@/, '').replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await pool.query(`SELECT tg_user_id,name,username,wallet_paise,is_reseller,is_banned FROM bot_users
      WHERE bot_id=$1${where} AND ($2='' OR tg_user_id::text LIKE $3 OR username ILIKE $3 OR name ILIKE $3) ORDER BY created_at DESC,tg_user_id LIMIT 100`, [req.bot.id, input.q, like]);
    res.json({ users: rows.rows.map(u => ({ user_id: String(u.tg_user_id), name: u.name, username: u.username, wallet_inr: toRupees(u.wallet_paise), is_reseller: u.is_reseller, is_banned: u.is_banned })) });
  });
  router.post('/ctl/users/:uid/flags', async (req, res) => {
    const user = await botUser(req.bot, req.params.uid);
    const input = z.object({ is_banned: z.boolean().optional(), is_reseller: z.boolean().optional() }).strict().parse(req.body);
    await pool.query('UPDATE bot_users SET is_banned=COALESCE($3,is_banned),is_reseller=COALESCE($4,is_reseller) WHERE bot_id=$1 AND tg_user_id=$2',
      [req.bot.id, user.tg_user_id, input.is_banned ?? null, input.is_reseller ?? null]);
    res.json({ ok: true });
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
    await planOf(req.bot, input.plan_id);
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
  router.get('/ctl/settings', (req, res) => {
    const saved = req.bot.settings ?? {};
    const out = { payment_provider: saved.payment_provider === 'paytm' ? 'paytm' : 'fampay', store_display_name: saved.store_display_name ?? req.bot.name };
    for (const key of Object.keys(TEXT_KEYS)) if (key !== 'store_display_name') out[key] = saved[key] ?? '';
    for (const key of SWITCH_KEYS) out[key] = saved[key] === '1' ? '1' : '0';
    for (const key of SECRET_KEYS) out[key] = maskSecret(saved[key]);
    // The real admin shop box exists only on bots the admin opened it for.
    if (!req.bot.direct_api) delete out[DIRECT_KEY];
    res.json({ settings: out, api_auto: !saved.store_api_key, direct_allowed: Boolean(req.bot.direct_api), direct_on: directOn(req.bot) });
  });
  router.post('/ctl/settings', async (req, res) => {
    const { values } = z.object({ values: z.record(z.string(), z.string().max(300)) }).strict().parse(req.body);
    const next = {};
    for (const [key, raw] of Object.entries(values)) {
      const value = raw.trim();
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
    await pool.query('UPDATE hosted_bots SET settings=settings||$2::jsonb WHERE id=$1', [req.bot.id, JSON.stringify(next)]);
    res.json({ ok: true });
  });

  // ---- Broadcast ----
  const lastBroadcast = async id => (await pool.query('SELECT state,total,sent,failed,blocked FROM bot_broadcasts WHERE bot_id=$1 ORDER BY created_at DESC,id LIMIT 1', [id])).rows[0];
  router.get('/broadcast', async (req, res) => res.json((await lastBroadcast(req.bot.id)) ?? { state: 'idle', total: 0, sent: 0, failed: 0, blocked: 0 }));
  router.post('/broadcast', async (req, res) => {
    const { text } = z.object({ text: z.string().trim().min(1).max(3500) }).strict().parse(req.body);
    await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      if ((await client.query("SELECT 1 FROM bot_broadcasts WHERE bot_id=$1 AND state='running'", [req.bot.id])).rows.length) throw new ApiError(409, 'A broadcast is already being sent');
      const total = Number((await client.query('SELECT count(*) AS total FROM bot_users WHERE bot_id=$1 AND is_banned=false', [req.bot.id])).rows[0].total);
      // With nobody to send to there is nothing for the bot to do, so it is finished at once.
      await client.query('INSERT INTO bot_broadcasts(id,bot_id,body,state,total) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), req.bot.id, text, total ? 'running' : 'done', total]);
      await logEvent(client, req.bot.id, `Broadcast queued for ${total} users`);
    });
    res.status(201).json({ ok: true });
  });
  return router;
}
