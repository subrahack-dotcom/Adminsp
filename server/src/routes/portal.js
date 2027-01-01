import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { tokenHash } from '../auth.js';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { hashPassword, newTotpSecret, totpUri, verifyPassword, verifyTotp } from '../security.js';
import { publicSettings } from '../settings.js';
import { BOT_GAIN, BOT_GAIN_JOINS } from '../bot/profit.js';
import { audit, idSchema, one, paged, pagination, passwordSchema } from '../validation.js';
import { resellerRouter } from './reseller.js';
import { paymentsRouter } from '../payments.js';
import { subSellersRouter } from './subsellers.js';
import { hostingRouter } from './hosting.js';
import { subPaymentsRouter, subStartCents } from '../sub-funds.js';
import { complaintsRouter } from '../complaints.js';
import { noticesRouter } from '../notices.js';

// The dashboard replaces its key, so a normal account has one or two.
const MAX_API_KEYS = 20;

// Browser dashboard for one shop user. Every record is scoped to the session's verified user id.
export function portalRouter(pool, { fetcher = fetch, env = process.env } = {}) {
  const router = Router();
  router.use((req, res, next) => {
    if (req.admin?.role !== 'user' || !req.admin.id) throw new ApiError(403, 'User account required');
    next();
  });

  router.get('/overview', async (req, res) => {
    const user = one(await pool.query(`SELECT id,username,name,status,balance_cents,parent_id,tier,can_add_funds,can_sub_sellers,
      api_enabled,api_rate_limit,deposit_rate_bp,totp_enabled AS two_factor,created_at FROM users WHERE id=$1`, [req.admin.id]));
    const settings = await publicSettings(pool);
    res.json({ ...user, settings: { shopName: settings.shop_name, inrPerUsd: settings.inr_per_usd,
      usdtToInr: settings.usdt_to_inr, proInrPerUsd: settings.pro_inr_per_usd, addFundsMap: settings.add_funds_map,
      subSellerStartBalance: subStartCents(settings) / 100, maintenanceOn: settings.maintenance_on,
      maintenanceMessage: settings.maintenance_message, apiDefaultLimit: settings.api_default_limit } });
  });
  // Read-only counters for the Statistics and API Access screens; scoped to the signed-in user.
  router.get('/stats', async (req, res) => {
    const id = req.admin.id;
    const sales = await pool.query('SELECT product_id,via FROM key_sales WHERE user_id=$1', [id]);
    const products = await pool.query('SELECT id,name FROM products WHERE active=true ORDER BY name,id');
    const usage = await pool.query('SELECT day,calls,limited,last_call_at,last_ip FROM api_usage WHERE user_id=$1 ORDER BY day DESC LIMIT 400', [id]);
    const counts = {}; let api = 0;
    for (const s of sales.rows) { counts[s.product_id] = (counts[s.product_id] ?? 0) + 1; if (s.via === 'api') api++; }
    const last = usage.rows.find(u => u.last_call_at);
    // What this user spent on their own purchases, and what they earned: the bonus on every purchase a sub-seller of theirs made. A Glory order delivers no key, so it is added from the orders (as on the admin's home).
    const money = one(await pool.query(`SELECT
      (SELECT count(*) FROM key_sales WHERE user_id=$1 AND created_at>=date_trunc('day',now())) AS keys_today,
      (SELECT COALESCE(sum(price_cents),0) FROM key_sales WHERE user_id=$1) AS key_spent,
      (SELECT COALESCE(sum(price_cents),0) FROM key_sales WHERE user_id=$1 AND created_at>=date_trunc('day',now())) AS key_spent_today,
      (SELECT COALESCE(sum(price_cents),0) FROM purchase_orders WHERE user_id=$1 AND guild_id IS NOT NULL AND status='completed') AS glory_spent,
      (SELECT COALESCE(sum(price_cents),0) FROM purchase_orders WHERE user_id=$1 AND guild_id IS NOT NULL AND status='completed' AND updated_at>=date_trunc('day',now())) AS glory_spent_today,
      (SELECT COALESCE(sum(bonus_cents),0) FROM key_sales WHERE bonus_user_id=$1) AS key_profit,
      (SELECT COALESCE(sum(bonus_cents),0) FROM key_sales WHERE bonus_user_id=$1 AND created_at>=date_trunc('day',now())) AS key_profit_today,
      (SELECT COALESCE(sum(bonus_cents),0) FROM purchase_orders WHERE bonus_user_id=$1 AND guild_id IS NOT NULL AND status='completed') AS glory_profit,
      (SELECT COALESCE(sum(bonus_cents),0) FROM purchase_orders WHERE bonus_user_id=$1 AND guild_id IS NOT NULL AND status='completed' AND updated_at>=date_trunc('day',now())) AS glory_profit_today`, [id]));
    // Profit (owner's rule 2026-12-26: the same for everyone, selling price - the price paid to the shop above). A seller sells in two ways:
    // to sub-sellers (the bonus is exactly their price - this seller's own price) and through their bots (customer's price - this seller's price).
    // Bot sales are in rupees; they are shown here in the wallet's currency at today's rate.
    const bots = one(await pool.query(`SELECT COALESCE(sum(${BOT_GAIN}),0) AS profit,COALESCE(sum(${BOT_GAIN}) FILTER (WHERE o.created_at>=date_trunc('day',now())),0) AS profit_today
      FROM bot_orders o JOIN hosted_bots hb ON hb.id=o.bot_id ${BOT_GAIN_JOINS} WHERE hb.user_id=$1`, [id]));
    const rate = Number((await publicSettings(pool)).inr_per_usd);
    const botCents = paise => (rate > 0 ? Math.round(Number(paise) / rate) : 0);
    const subProfit = Number(money.key_profit) + Number(money.glory_profit), subProfitToday = Number(money.key_profit_today) + Number(money.glory_profit_today);
    res.json({ totalKeys: sales.rows.length, apiKeys: api, dashboardKeys: sales.rows.length - api, keysToday: Number(money.keys_today),
      spentCents: String(Number(money.key_spent) + Number(money.glory_spent)), spentTodayCents: String(Number(money.key_spent_today) + Number(money.glory_spent_today)),
      profitCents: String(subProfit + botCents(bots.profit)), profitTodayCents: String(subProfitToday + botCents(bots.profit_today)),
      subProfitCents: String(subProfit), botProfitCents: String(botCents(bots.profit)),
      products: products.rows.map(p => ({ id: p.id, name: p.name, keys: counts[p.id] ?? 0 })),
      lastCall: last ? { at: new Date(last.last_call_at).toISOString(), ip: last.last_ip } : null,
      usage: usage.rows.map(u => ({ day: new Date(u.day).toISOString().slice(0, 10), calls: Number(u.calls), limited: Number(u.limited) })) });
  });
  router.get('/transactions', async (req, res) => {
    const p = pagination(req.query);
    const count = await pool.query('SELECT count(*) AS total FROM balance_transactions WHERE user_id=$1', [req.admin.id]);
    const result = await pool.query(`SELECT id,delta_cents,balance_after_cents,note,created_at FROM balance_transactions
      WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`, [req.admin.id, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.get('/deposits', async (req, res) => {
    const p = pagination(req.query);
    const count = await pool.query('SELECT count(*) AS total FROM deposits WHERE user_id=$1', [req.admin.id]);
    const result = await pool.query(`SELECT id,amount_cents,credited_cents,reference,method,status,created_at
      FROM deposits WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`, [req.admin.id, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/password', async (req, res) => {
    const input = z.object({ current: z.string().min(1).max(256), next: passwordSchema }).strict().parse(req.body);
    if (!req.admin.passwordHash || !verifyPassword(input.current, req.admin.passwordHash)) throw new ApiError(400, 'Current password is incorrect');
    const hash = hashPassword(input.next);
    const actor = `user:${req.admin.id}`;
    await transaction(pool, async client => {
      one(await client.query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1 RETURNING id', [req.admin.id, hash]));
      await client.query('DELETE FROM admin_sessions WHERE actor=$1 AND token_hash<>$2', [actor, req.admin.tokenHash]);
      await client.query('UPDATE admin_sessions SET credential_version=$2 WHERE token_hash=$1', [req.admin.tokenHash, tokenHash(hash)]);
      await audit(client, req, 'user_password_change', 'user', req.admin.id);
    });
    res.json({ ok: true });
  });
  // Logged-in devices: this user's own sign-ins that are still open. A session the admin opened with Secure Access
  // (via_admin) is never listed, counted or hinted at. The id is a short piece of the session's hash, useless on its own.
  router.get('/sessions', async (req, res) => {
    const rows = (await pool.query(`SELECT token_hash,user_agent,ip,city,country,created_at,last_seen_at FROM admin_sessions
      WHERE actor=$1 AND NOT via_admin AND expires_at>now() ORDER BY COALESCE(last_seen_at,created_at) DESC,created_at DESC LIMIT 30`, [`user:${req.admin.id}`])).rows;
    res.json({ data: rows.map(r => ({ id: r.token_hash.slice(0, 12), user_agent: r.user_agent, ip: r.ip, city: r.city, country: r.country,
      created_at: r.created_at, last_seen_at: r.last_seen_at ?? r.created_at, current: r.token_hash === req.admin.tokenHash })) });
  });
  // Two-step sign-in for the signed-in user only; the secret is shown once during setup and never read back.
  const saveTotp = (db, id, secret, enabled) => db.query('UPDATE users SET totp_secret=$2,totp_enabled=$3,updated_at=now() WHERE id=$1', [id, secret, enabled]);
  router.post('/2fa/setup', async (req, res) => {
    if (req.admin.totp?.enabled) throw new ApiError(409, '2FA is already on');
    const secret = newTotpSecret();
    await saveTotp(pool, req.admin.id, secret, false);
    res.json({ secret, uri: totpUri(secret, req.admin.username, (await publicSettings(pool)).shop_name || 'Admin Shops') });
  });
  router.post('/2fa/enable', async (req, res) => {
    const { code } = z.object({ code: z.string().min(1).max(10) }).strict().parse(req.body);
    const pending = req.admin.totp;
    if (!pending || pending.enabled) throw new ApiError(409, 'Start 2FA setup first');
    if (!verifyTotp(pending.secret, code.trim())) throw new ApiError(400, 'Incorrect authentication code');
    await transaction(pool, async client => { await saveTotp(client, req.admin.id, pending.secret, true); await audit(client, req, 'user_twofa_on', 'user', req.admin.id); });
    res.json({ ok: true });
  });
  router.post('/2fa/disable', async (req, res) => {
    const { password } = z.object({ password: z.string().min(1).max(256) }).strict().parse(req.body);
    if (!req.admin.passwordHash || !verifyPassword(password, req.admin.passwordHash)) throw new ApiError(400, 'Password is incorrect');
    await transaction(pool, async client => { await saveTotp(client, req.admin.id, null, false); await audit(client, req, 'user_twofa_off', 'user', req.admin.id); });
    res.json({ ok: true });
  });
  router.get('/keys', async (req, res) => {
    const result = await pool.query(`SELECT id,name,prefix,expires_at,revoked_at,created_at FROM api_keys
      WHERE user_id=$1 ORDER BY (revoked_at IS NULL AND expires_at>now()) DESC,created_at DESC,id LIMIT 100`, [req.admin.id]);
    res.json({ data: result.rows });
  });
  router.post('/keys', async (req, res) => {
    if (!req.admin.api_enabled) {
      const current = one(await pool.query('SELECT api_enabled FROM users WHERE id=$1', [req.admin.id]));
      if (!current.api_enabled) throw new ApiError(403, 'API access is switched off for this account');
    }
    const token = `ask_${randomBytes(32).toString('hex')}`;
    const id = randomUUID();
    const row = await transaction(pool, async client => {
      await client.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [req.admin.id]);
      const live = one(await client.query('SELECT count(*) AS total FROM api_keys WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now()', [req.admin.id]));
      if (Number(live.total) >= MAX_API_KEYS) throw new ApiError(409, `You can have at most ${MAX_API_KEYS} working API keys. Ask the admin to remove old ones.`);
      const made = one(await client.query(`INSERT INTO api_keys(id,user_id,name,token_hash,prefix,expires_at)
        VALUES ($1,$2,'Dashboard token',$3,$4,$5)
        RETURNING id,name,prefix,expires_at,revoked_at,created_at`, [id, req.admin.id, tokenHash(token), token.slice(0, 12), new Date(Date.now() + 90 * 86400000)]));
      await audit(client, req, 'user_api_key_create', 'api_key', id);
      return made;
    });
    res.status(201).json({ ...row, token });
  });
  router.delete('/keys/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      one(await client.query('UPDATE api_keys SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id', [id, req.admin.id]));
      await audit(client, req, 'user_api_key_revoke', 'api_key', id);
    });
    res.status(204).end();
  });

  // Catalog, purchases, sales, deposit submission and sub-seller creation are the same
  // transactional operations exposed to seller API tokens; portal mode changes only authentication.
  router.use('/payments', paymentsRouter(pool, { fetcher, env }));
  // Creating a sub-seller stays in the shared seller routes below; everything else about them is here.
  router.use('/sub-sellers', subSellersRouter(pool));
  router.use('/sub-payments', subPaymentsRouter(pool, { fetcher }));
  router.use('/hosting', hostingRouter(pool, { fetcher, env }));
  router.use('/complaints', complaintsRouter(pool));
  router.use('/notifications', noticesRouter(pool));
  router.use(resellerRouter(pool, { portal: true, fetcher }));
  return router;
}
