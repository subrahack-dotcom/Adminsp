import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { publicSettings } from '../settings.js';
import { audit, balanceAfter, idSchema, one, paged, pagination } from '../validation.js';
import { botShopRouter, logEvent } from './bot-shop.js';
import { defaultCategoryRoutes } from '../bot/default-categories.js';
import { defaultDesign, defaultDesignRoutes } from '../bot/design.js';
import { dropHiddenGateway } from '../bot/deposits.js';
import { redeemCreditCode } from '../bot-credit.js';
import { importHistory, importUsers, oldDatabaseUrl, readOldBot } from '../bot/import-users.js';
import { readOldFile } from '../bot/import-file.js';

export const botTokenSchema = z.string().trim().regex(/^\d{5,15}:[A-Za-z0-9_-]{30,64}$/, 'Paste the bot token exactly as @BotFather sent it');
const keySchema = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/);

// What a seller pays for a hosting plan: the plan price plus the admin's markup for their tier.
export function hostingPriceCents(plan, tier, settings) {
  const markup = tier === 'user' ? settings.hosting_markup_user : settings.hosting_markup_reseller;
  return Number(plan.price_cents) + Math.round(Number(markup ?? 0) * 100);
}
// Renewing adds days to the time still left; an expired bot starts again from now.
export function extendedExpiry(current, days, now = new Date()) {
  const from = current && new Date(current) > now ? new Date(current) : now;
  return new Date(from.getTime() + days * 86400000);
}

const BOT = 'id,name,bot_username,admin_telegram_id,running,expires_at,created_at,last_error,token_problem,admin_off';
const PAYMENT = 'id,bot_id,bot_name,plan_label,days,price_cents,credit_cents,kind,created_at';

// Asks Telegram who the token belongs to. Nothing is charged unless Telegram accepts it.
export async function telegramUsername(fetcher, token) {
  let answer;
  try {
    const response = await fetcher(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(8000) });
    answer = await response.json();
  } catch { throw new ApiError(502, 'Could not reach Telegram to check the bot token. Nothing was charged; try again.'); }
  if (!answer?.ok || !answer.result?.is_bot) throw new ApiError(400, 'Telegram did not accept this bot token. Nothing was charged.');
  return String(answer.result.username ?? '').slice(0, 64);
}

// How a hosting price is paid: bot credit first, the wallet pays what is left. Bot credit is never used for anything else.
export function splitHostingCharge(price, credit, wallet) {
  const fromCredit = Math.min(Number(credit), price), fromWallet = price - fromCredit;
  if (fromWallet > Number(wallet)) throw new ApiError(402, 'Not enough balance for this plan');
  return { fromCredit, fromWallet };
}
// Debits bot credit and the wallet and records the hosting payment inside the caller's transaction.
async function charge(client, user, plan, settings, bot, kind, key) {
  const price = hostingPriceCents(plan, user.tier, settings);
  const { fromCredit, fromWallet } = splitHostingCharge(price, user.bot_credit_cents ?? 0, user.balance_cents);
  const after = balanceAfter(user.balance_cents, fromWallet, 'debit'), creditAfter = Number(user.bot_credit_cents ?? 0) - fromCredit;
  const note = `Bot hosting ${kind === 'new' ? 'start' : 'renewal'}: ${bot.name} (${plan.label})`;
  await client.query('UPDATE users SET balance_cents=$2,bot_credit_cents=$3,updated_at=now() WHERE id=$1', [user.id, after, creditAfter]);
  if (fromWallet > 0) await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), user.id, -fromWallet, after, note]);
  if (fromCredit > 0) await client.query('INSERT INTO bot_credit_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), user.id, -fromCredit, creditAfter, note]);
  await client.query(`INSERT INTO hosting_payments(id,user_id,bot_id,bot_name,plan_label,days,price_cents,kind,idempotency_key,credit_cents)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [randomUUID(), user.id, bot.id, bot.name, plan.label, plan.days, price, kind, key, fromCredit]);
  return { balance_cents: String(after), bot_credit_cents: String(creditAfter) };
}
const paidBefore = async (client, userId, key) => (await client.query(
  `SELECT b.${BOT.replaceAll(',', ',b.')} FROM hosting_payments p JOIN hosted_bots b ON b.id=p.bot_id WHERE p.user_id=$1 AND p.idempotency_key=$2`, [userId, key])).rows[0];
const openPlan = async (client, planId) => {
  const plan = (await client.query('SELECT * FROM hosting_plans WHERE id=$1 AND enabled=true', [planId])).rows[0];
  if (!plan) throw new ApiError(404, 'This hosting plan is no longer available');
  return plan;
};

// A seller's own hosted bots. Every query is scoped to the signed-in user.
export function hostingRouter(pool, { fetcher = fetch, env = process.env } = {}) {
  const router = Router();
  router.get('/', async (req, res) => {
    const settings = await publicSettings(pool);
    const user = one(await pool.query('SELECT tier,bot_credit_cents FROM users WHERE id=$1', [req.admin.id]));
    const plans = await pool.query('SELECT id,label,days,price_cents FROM hosting_plans WHERE enabled=true ORDER BY days,created_at');
    const bots = await pool.query(`SELECT ${BOT} FROM hosted_bots WHERE user_id=$1 ORDER BY created_at DESC,id`, [req.admin.id]);
    const payments = await pool.query(`SELECT ${PAYMENT} FROM hosting_payments WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT 50`, [req.admin.id]);
    res.json({ enabled: Boolean(settings.hosting_enabled), maxBots: settings.hosting_max_bots, bot_credit_cents: String(user.bot_credit_cents),
      plans: plans.rows.map(p => ({ id: p.id, label: p.label, days: p.days, price_cents: String(hostingPriceCents(p, user.tier, settings)) })),
      bots: bots.rows, payments: payments.rows });
  });
  // Bot credit by redeem code: the admin makes the code, the seller types it here once.
  router.post('/redeem', async (req, res) => {
    const { code } = z.object({ code: z.string().trim().min(1).max(60) }).strict().parse(req.body);
    res.json(await transaction(pool, async client => {
      const out = await redeemCreditCode(client, req.admin.id, code);
      await audit(client, req, 'bot_credit_redeem', 'user', req.admin.id, { addedCents: Number(out.added_cents) });
      return out;
    }));
  });
  router.post('/bots', async (req, res) => {
    const input = z.object({ planId: idSchema, name: z.string().trim().min(1).max(60), token: botTokenSchema, adminId: z.string().regex(/^[1-9]\d{4,14}$/, 'Enter the numeric Telegram ID of the bot admin'), idempotencyKey: keySchema }).strict().parse(req.body);
    const settings = await publicSettings(pool);
    if (!settings.hosting_enabled) throw new ApiError(403, 'Bot hosting is not open yet');
    const repeat = await paidBefore(pool, req.admin.id, input.idempotencyKey);
    if (repeat) return res.json({ bot: repeat });
    const username = await telegramUsername(fetcher, input.token);
    const result = await transaction(pool, async client => {
      const user = one(await client.query("SELECT * FROM users WHERE id=$1 AND status='active' FOR UPDATE", [req.admin.id]));
      const again = await paidBefore(client, user.id, input.idempotencyKey);
      if (again) return { bot: again };
      const plan = await openPlan(client, input.planId);
      const live = await client.query('SELECT count(*) AS total FROM hosted_bots WHERE user_id=$1 AND expires_at>now()', [user.id]);
      if (Number(live.rows[0].total) >= settings.hosting_max_bots) throw new ApiError(409, `You can host at most ${settings.hosting_max_bots} bots`);
      if ((await client.query('SELECT 1 FROM hosted_bots WHERE bot_token=$1', [input.token])).rows.length) throw new ApiError(409, 'This bot is already hosted');
      // A new bot starts with the admin's default design (a copy: the owner can change it, and later changes to the default leave this bot alone).
      const design = await defaultDesign(client);
      const bot = one(await client.query(`INSERT INTO hosted_bots(id,user_id,name,bot_token,bot_username,expires_at,admin_telegram_id,design) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING ${BOT}`,
        [randomUUID(), user.id, input.name, input.token, username, extendedExpiry(null, plan.days), input.adminId, JSON.stringify(design)]));
      const balance = await charge(client, user, plan, settings, bot, 'new', input.idempotencyKey);
      await logEvent(client, bot.id, `Bot added on the ${plan.label} plan; waiting for the bot to start`);
      await audit(client, req, 'hosted_bot_create', 'hosted_bot', bot.id, { name: bot.name, plan: plan.label });
      return { bot, ...balance };
    });
    // Bring the new bot online right away so the page shows it running.
    if (result.balance_cents !== undefined) {
      await req.app.locals.botRuntime?.sync(result.bot.id);
      result.bot = one(await pool.query(`SELECT ${BOT} FROM hosted_bots WHERE id=$1`, [result.bot.id]));
    }
    res.status(201).json(result);
  });
  router.post('/bots/:id/renew', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ planId: idSchema, idempotencyKey: keySchema }).strict().parse(req.body);
    const settings = await publicSettings(pool);
    if (!settings.hosting_enabled) throw new ApiError(403, 'Bot hosting is not open yet');
    const result = await transaction(pool, async client => {
      const user = one(await client.query("SELECT * FROM users WHERE id=$1 AND status='active' FOR UPDATE", [req.admin.id]));
      const again = await paidBefore(client, user.id, input.idempotencyKey);
      if (again) return { bot: again };
      const old = one(await client.query('SELECT * FROM hosted_bots WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, user.id]));
      const plan = await openPlan(client, input.planId);
      const bot = one(await client.query(`UPDATE hosted_bots SET expires_at=$2 WHERE id=$1 RETURNING ${BOT}`, [id, extendedExpiry(old.expires_at, plan.days)]));
      const balance = await charge(client, user, plan, settings, bot, 'renew', input.idempotencyKey);
      await logEvent(client, id, `Renewed with the ${plan.label} plan`);
      await audit(client, req, 'hosted_bot_renew', 'hosted_bot', id, { name: bot.name, plan: plan.label });
      return { bot, ...balance };
    });
    // A bot that had expired comes back online with the renewal.
    await req.app.locals.botRuntime?.sync(id);
    res.json(result);
  });
  router.post('/bots/:id/running', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { running } = z.object({ running: z.boolean() }).strict().parse(req.body);
    const own = one(await pool.query('SELECT admin_off FROM hosted_bots WHERE id=$1 AND user_id=$2', [id, req.admin.id]));
    if (running && own.admin_off) throw new ApiError(409, 'The admin switched this bot off. Only the admin can switch it on again.');
    one(await pool.query('UPDATE hosted_bots SET stopped=$3,running=(running AND $3=false) WHERE id=$1 AND user_id=$2 RETURNING id', [id, req.admin.id, !running]));
    await req.app.locals.botRuntime?.sync(id);
    res.json({ bot: one(await pool.query(`SELECT ${BOT} FROM hosted_bots WHERE id=$1`, [id])) });
  });
  // Restart, token, log, delete and Manage My Shop for one bot.
  router.use('/bots/:id', botShopRouter(pool, { fetcher, checkToken: telegramUsername, env }));
  return router;
}

// Admin view of every hosted bot; the token is never listed.
export function adminHostedBotsRouter(pool, { readOld = readOldBot, fetcher = fetch } = {}) {
  const router = Router();
  defaultCategoryRoutes(router, pool);
  defaultDesignRoutes(router, pool, audit, fetcher);
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const count = await pool.query('SELECT count(*) AS total FROM hosted_bots');
    const result = await pool.query(`SELECT b.id,b.name,b.bot_username,b.running,b.expires_at,b.created_at,b.direct_api,b.notify_allowed,b.alerts_allowed,b.famgateway,b.admin_off,u.status<>'active' AS owner_banned,u.username
      FROM hosted_bots b JOIN users u ON u.id=b.user_id ORDER BY b.created_at DESC,b.id LIMIT $1 OFFSET $2`, [p.limit, p.offset]);
    res.json(paged(req.admin.role === 'admin' ? result.rows : result.rows.map(({ direct_api, notify_allowed, alerts_allowed, famgateway, admin_off, ...row }) => row), count, p));
  });
  // The main admin's own switch for any bot: off = the bot goes offline at once and its owner cannot start it; on = it comes back
  // when nothing else keeps it off (plan ended, owner banned, stopped by its owner).
  router.post('/:id/active', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    await transaction(pool, async client => {
      const before = one(await client.query('SELECT admin_off FROM hosted_bots WHERE id=$1 FOR UPDATE', [id]));
      if (before.admin_off === !on) return;
      await client.query('UPDATE hosted_bots SET admin_off=$2 WHERE id=$1', [id, !on]);
      if (on) await logEvent(client, id, 'The admin switched this bot on again');
      await audit(client, req, on ? 'hosted_bot_on' : 'hosted_bot_off', 'hosted_bot', id, {});
    });
    await req.app.locals.botRuntime?.sync(id);
    res.json({ ok: true });
  });
  // The admin's own switch: opens (or closes) the "Real Admin Shop API" box in that bot's Manage My Shop. Only the bot's owner can then paste a token.
  router.post('/:id/direct', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    await transaction(pool, async client => {
      one(await client.query('UPDATE hosted_bots SET direct_api=$2 WHERE id=$1 RETURNING id', [id, on]));
      await logEvent(client, id, on ? 'The admin opened the Real Admin Shop API for this bot' : 'The admin closed the Real Admin Shop API for this bot');
      await audit(client, req, on ? 'hosted_bot_direct_on' : 'hosted_bot_direct_off', 'hosted_bot', id, {});
    });
    res.json({ ok: true });
  });
  // The admin's own switch for purchase notifications: until it is on, the bot's owner cannot set them and nothing is announced.
  router.post('/:id/notify', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    await transaction(pool, async client => {
      one(await client.query('UPDATE hosted_bots SET notify_allowed=$2 WHERE id=$1 RETURNING id', [id, on]));
      await logEvent(client, id, on ? 'The admin opened purchase notifications for this bot' : 'The admin closed purchase notifications for this bot');
      await audit(client, req, on ? 'hosted_bot_notify_on' : 'hosted_bot_notify_off', 'hosted_bot', id, {});
    });
    res.json({ ok: true });
  });
  // The admin's own switch for admin alerts (the owner's second bot that reports deposits, payments and purchases to the bot admin):
  // until it is on, the bot's owner does not see the Alerts screen and nothing is sent.
  router.post('/:id/alerts', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    await transaction(pool, async client => {
      one(await client.query('UPDATE hosted_bots SET alerts_allowed=$2 WHERE id=$1 RETURNING id', [id, on]));
      await logEvent(client, id, on ? 'The admin opened admin alerts for this bot' : 'The admin closed admin alerts for this bot');
      await audit(client, req, on ? 'hosted_bot_alerts_on' : 'hosted_bot_alerts_off', 'hosted_bot', id, {});
    });
    res.json({ ok: true });
  });
  // Brings the customers of the owner's older, separately built bot into this hosted bot. The old database is only read and its
  // address is never saved or logged; a customer this bot already has is left untouched, so a second run adds nothing twice.
  const bring = async (req, id, read, source) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    one(await pool.query('SELECT id FROM hosted_bots WHERE id=$1', [id]));
    const old = await read();
    return transaction(pool, async client => {
      one(await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [id]));
      const done = { ...await importUsers(client, id, old.users), ...await importHistory(client, id, old) };
      await logEvent(client, id, `The admin brought in ${done.added} users, ${done.orders_added} orders, ${done.payments_added} payments and ${done.wallet_lines_added} wallet lines from your old bot`);
      await audit(client, req, 'hosted_bot_import_users', 'hosted_bot', id, { source, found: done.found, added: done.added, already: done.already, skipped: done.skipped, balance_paise: done.balance_paise, orders_added: done.orders_added, refunds_added: done.refunds_added, payments_added: done.payments_added, wallet_lines_added: done.wallet_lines_added });
      return done;
    });
  };
  router.post('/:id/import-users', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { databaseUrl } = z.object({ databaseUrl: oldDatabaseUrl }).strict().parse(req.body);
    res.json(await bring(req, id, () => readOld(databaseUrl), 'database'));
  });
  // The same, from the old bot's backup file (.db) instead of a live database. The file is read once and never kept.
  router.post('/:id/import-file', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { file } = z.object({ file: z.string().min(100).max(11500000).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Choose the backup file (.db) of the old bot') }).strict().parse(req.body);
    res.json(await bring(req, id, () => readOldFile(Buffer.from(file, 'base64')), 'file'));
  });
  // The admin's own switch for the payment gateway of one bot: on = famgateway.in (PanelPay hidden), off = PanelPay.
  // The gateway that becomes hidden stops working at once: its saved details are erased and its unpaid payments closed.
  router.post('/:id/famgateway', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change this');
    await transaction(pool, async client => {
      const before = one(await client.query('SELECT id,famgateway FROM hosted_bots WHERE id=$1 FOR UPDATE', [id]));
      if (before.famgateway === on) return;
      await client.query('UPDATE hosted_bots SET famgateway=$2 WHERE id=$1', [id, on]);
      await dropHiddenGateway(client, { id, famgateway: on });
      await logEvent(client, id, on ? 'The admin switched this bot to FamGateway. Your PanelPay details were removed. Add your FamGateway API key in Payment.' : 'The admin switched this bot back to PanelPay. Your FamGateway key was removed. Add your PanelPay details in Payment.');
      await audit(client, req, on ? 'hosted_bot_famgateway_on' : 'hosted_bot_famgateway_off', 'hosted_bot', id, {});
    });
    res.json({ ok: true });
  });
  return router;
}
