// Keeps every hosted bot online: registers each bot's own webhook with Telegram, receives its updates,
// stops bots whose plan ended, and sends queued broadcasts. One process serves all bots.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { logEvent } from '../routes/bot-shop.js';
import { idSchema } from '../validation.js';
import { checkDeposit } from './deposits.js';
import { buyAfterPayment, reconcilePurchase } from './purchases.js';
import { depositPaidText, handleUpdate, launchStepMessage, paidPlanMessage, purchaseMessage } from './screens.js';
import { tg, TelegramError } from './telegram.js';

// Where Telegram can reach this server. Railway provides RAILWAY_PUBLIC_DOMAIN by itself; PUBLIC_URL overrides it.
export function publicUrl(env) {
  const raw = String(env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/.test(raw) ? raw : '';
}
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createBotRuntime({ pool, fetcher = fetch, env = process.env, pause = 1100 }) {
  const spinDelay = Number(env.SPIN_DELAY_MS ?? 2000) || 0;   // how long "Spinning...." stays on screen
  const base = publicUrl(env);
  const urlFor = bot => (base ? `${base}/api/telegram/${bot.id}` : '');
  const call = (bot, method, body) => tg(fetcher, bot.bot_token, method, body);
  const sending = new Set();

  const fail = async (bot, text, tokenProblem) => {
    await pool.query('UPDATE hosted_bots SET running=false,last_error=$2,token_problem=$3 WHERE id=$1', [bot.id, text, tokenProblem]);
    if (bot.last_error !== text) await logEvent(pool, bot.id, `Could not start: ${text}`);
  };
  async function start(bot) {
    const url = urlFor(bot);
    if (!url) return fail(bot, 'The server has no public address yet; ask the admin', false);
    const secret = bot.webhook_secret || randomBytes(24).toString('hex');
    try {
      const hook = { url, secret_token: secret, allowed_updates: ['message', 'callback_query'] };
      // setWebhook is safe to repeat, so a brief network blip gets two more quick tries before the bot is marked offline.
      for (let tries = 1; ; tries++) {
        try { await call(bot, 'setWebhook', hook); break; }
        catch (error) { if (tries >= 3 || !(error instanceof TelegramError) || error.status) throw error; await wait(pause * 2); }
      }
    } catch (error) {
      const rejected = error instanceof TelegramError && (error.status === 401 || error.status === 404);
      // Telegram's own words when it answered (they never contain the token), so the owner's log shows the real reason.
      const said = error instanceof TelegramError && error.status ? `Telegram answered "${error.description.replace(/\s+/g, ' ').slice(0, 150)}"; trying again shortly` : 'Telegram could not be reached; trying again shortly';
      return fail(bot, rejected ? 'Telegram rejected the bot token. Change the token.' : said, rejected);
    }
    await pool.query("UPDATE hosted_bots SET running=true,webhook_url=$2,webhook_secret=$3,last_error='',token_problem=false,restart_requested_at=NULL WHERE id=$1", [bot.id, url, secret]);
    await logEvent(pool, bot.id, `Bot is online${bot.bot_username ? ` as @${bot.bot_username}` : ''}`);
    call(bot, 'setMyCommands', { commands: [{ command: 'start', description: 'Open the shop' }] }).catch(() => {});
  }
  async function stop(bot, reason) {
    await call(bot, 'deleteWebhook', {}).catch(() => {});
    await pool.query("UPDATE hosted_bots SET running=false,webhook_url='',restart_requested_at=NULL WHERE id=$1", [bot.id]);
    if (reason) await logEvent(pool, bot.id, reason);
  }
  // Brings one bot to the state it should be in: online while its plan is live and it is not switched off.
  async function sync(id) {
    const bot = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [id])).rows[0];
    if (!bot) return;
    const live = new Date(bot.expires_at) > new Date();
    if (bot.stopped || !live) {
      if (bot.running || bot.webhook_url) await stop(bot, live ? 'Bot stopped by its owner' : 'Bot stopped: the hosting plan ended');
      return;
    }
    if (bot.token_problem) return;
    if (!bot.running || bot.restart_requested_at || bot.webhook_url !== urlFor(bot)) await start(bot);
  }

  async function broadcast(job) {
    if (sending.has(job.id)) return;
    sending.add(job.id);
    try {
      const bot = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1 AND running=true', [job.bot_id])).rows[0];
      if (!bot) return;
      let cursor = job.cursor_id;
      for (;;) {
        const users = (await pool.query('SELECT tg_user_id FROM bot_users WHERE bot_id=$1 AND is_banned=false AND tg_user_id>$2 ORDER BY tg_user_id LIMIT 25', [bot.id, cursor])).rows;
        if (!users.length) break;
        let sent = 0; let failed = 0; let blocked = 0;
        for (const u of users) {
          try { await call(bot, 'sendMessage', { chat_id: Number(u.tg_user_id), text: job.body }); sent += 1; }
          catch (error) { if (error instanceof TelegramError && error.status === 403) blocked += 1; else failed += 1; }
        }
        cursor = users.at(-1).tg_user_id;
        await pool.query('UPDATE bot_broadcasts SET sent=sent+$2,failed=failed+$3,blocked=blocked+$4,cursor_id=$5 WHERE id=$1', [job.id, sent, failed, blocked, cursor]);
        if (users.length < 25) break;
        await wait(pause);   // stay under Telegram's sending limit
      }
      await pool.query("UPDATE bot_broadcasts SET state='done' WHERE id=$1", [job.id]);
      await logEvent(pool, bot.id, 'Broadcast finished');
    } finally { sending.delete(job.id); }
  }

  // Asks each bot owner's gateway about payments still open, and tells the customer the moment money is added.
  async function deposits() {
    const open = await pool.query(`SELECT d.* FROM bot_deposits d JOIN hosted_bots b ON b.id=d.bot_id
      WHERE d.status='pending' AND b.running AND (d.checked_at IS NULL OR d.checked_at<now()-interval '15 seconds') ORDER BY d.checked_at NULLS FIRST LIMIT 40`);
    const bots = new Map();
    for (const d of open.rows) {
      if (!bots.has(d.bot_id)) bots.set(d.bot_id, (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [d.bot_id])).rows[0]);
      const bot = bots.get(d.bot_id);
      try {
        const seen = await checkDeposit(pool, fetcher, bot, d);
        if (seen.credited && d.plan_id) {
          // The payment was for a plan: buy it from the wallet now and send the key.
          const done = paidPlanMessage(d, await buyAfterPayment(pool, fetcher, bot, d.tg_user_id, d.plan_id, d.guild_id));
          await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: done.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: done.keyboard } }).catch(() => {});
        } else if (seen.credited) await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: depositPaidText(d.amount_paise, seen.wallet), parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'menu', style: 'danger' }]] } }).catch(() => {});
      } catch (error) { console.error(`bot_deposit_check_failed ${d.id} ${error.message}`); }
    }
  }

  // Orders the API left unfinished: when the shop owner completes or refunds one, or the real shop finishes a Glory launch, the customer is told.
  async function purchases() {
    const open = await pool.query(`SELECT p.* FROM bot_purchases p WHERE p.status='pending'
      AND (p.direct_ref='' OR p.launch IS NOT NULL)   -- a key ordered straight from the real shop waits for the bot owner, not for this sweep
      AND (p.seller_order_id IS NOT NULL OR p.launch IS NOT NULL OR p.created_at<now()-interval '2 minutes') ORDER BY p.created_at LIMIT 40`);
    const bots = new Map();
    for (const p of open.rows) {
      if (!bots.has(p.bot_id)) bots.set(p.bot_id, (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [p.bot_id])).rows[0]);
      const bot = bots.get(p.bot_id);
      try {
        const seen = await reconcilePurchase(pool, fetcher, bot, p);
        if (!seen.changed && !seen.step) continue;
        const done = seen.changed ? purchaseMessage(seen) : launchStepMessage(seen.purchase, seen.step);
        if (!done) continue;
        await call(bot, 'sendMessage', { chat_id: Number(p.tg_user_id), text: done.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: done.keyboard } }).catch(() => {});
      } catch (error) { console.error(`bot_purchase_check_failed ${p.id} ${error.message}`); }
    }
  }

  // Runs at startup and every few seconds: starts, restarts and stops bots, then sends waiting broadcasts.
  async function sweep() {
    const due = await pool.query(`SELECT id FROM hosted_bots WHERE
      ((running OR webhook_url<>'') AND (stopped OR expires_at<=now()))
      OR (NOT stopped AND expires_at>now() AND NOT token_problem AND (NOT running OR restart_requested_at IS NOT NULL OR webhook_url<>$1 || id::text))`, [base ? `${base}/api/telegram/` : '']);
    for (const row of due.rows) await once(row.id).catch(error => console.error(`bot_sync_failed ${row.id} ${error.message}`));
    const jobs = await pool.query("SELECT * FROM bot_broadcasts WHERE state='running' ORDER BY created_at LIMIT 20");
    for (const job of jobs.rows) await broadcast(job).catch(error => console.error(`bot_broadcast_failed ${job.id} ${error.message}`));
    await deposits().catch(error => console.error(`bot_deposits_failed ${error.message}`));
    await purchases().catch(error => console.error(`bot_purchases_failed ${error.message}`));
    await pool.query("DELETE FROM bot_updates WHERE created_at<now()-interval '2 days'");
  }

  // Telegram posts every message and button press of a bot here. Only Telegram knows that bot's secret.
  async function webhook(req, res) {
    const id = idSchema.safeParse(req.params.botId);
    const bot = id.success ? (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [id.data])).rows[0] : null;
    const given = req.get('X-Telegram-Bot-Api-Secret-Token');
    if (!bot || !bot.webhook_secret || typeof given !== 'string' || !safeEqual(given, bot.webhook_secret)) return res.status(401).json({ error: 'Unauthorized' });
    if (!bot.stopped && new Date(bot.expires_at) > new Date()) {
      // Answer 200 even on failure: Telegram would otherwise resend the same update for hours.
      try { await handleUpdate(pool, bot, req.body, (method, body) => call(bot, method, body), fetcher, { spinDelay }); }
      catch (error) { console.error(`bot_update_failed ${bot.id} ${error.message}`); }
    }
    res.json({ ok: true });
  }
  // Never throws: a Telegram hiccup must not fail the request that changed the bot.
  // One at a time per bot: a button on the website and the periodic sweep must not both register the webhook at
  // the same moment, because Telegram refuses the second call ("Too Many Requests") and the bot would look offline.
  const syncing = new Map();
  const once = id => {
    if (!syncing.has(id)) syncing.set(id, sync(id).finally(() => syncing.delete(id)));
    return syncing.get(id);
  };
  const refresh = id => once(id).catch(error => console.error(`bot_sync_failed ${id} ${error.message}`));
  // Tells a customer how their order ended after the bot owner settled it on the website.
  const tellPurchase = async (bot, outcome) => {
    const done = purchaseMessage(outcome);
    await call(bot, 'sendMessage', { chat_id: Number(outcome.purchase.tg_user_id), text: done.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: done.keyboard } }).catch(() => {});
  };
  return { sync: refresh, stop, sweep, webhook, tellPurchase, enabled: Boolean(base) };
}
