// Keeps every hosted bot online: registers each bot's own webhook with Telegram, receives its updates,
// stops bots whose plan ended, and sends queued broadcasts. One process serves all bots.
import { randomUUID } from 'node:crypto';
import { BOT_WITH_OWNER, OFF_SQL, offReason } from './online.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { logEvent } from '../routes/bot-shop.js';
import { idSchema } from '../validation.js';
import { ALERT_MAX_AGE_MS, alertMessage, alertRecipients, savedAlerts, takeFreshAlert } from './alerts.js';
import { checkDeposit, LATE_MINUTES } from './deposits.js';
import { NOTICE_MAX_AGE_MS, channelHint, groupHint, noticeMessage, sendToGroup, takeFresh } from './notify.js';
import { loadNoticeImage, sendNoticeMessage } from './notice-image.js';
import { cloudinary } from '../cloudinary.js';
import { buyAfterPayment, reconcilePurchase } from './purchases.js';
import { tgPremium } from './auto-emojis.js';
import { fontButtons } from './fonts.js';
import { createGuard } from '../guard.js';
import { wideMessage } from './layout.js';
import { depositCheckingMessage, depositExpiredMessage, depositPaidText, depositUnconfirmedMessage, handleUpdate, launchStepMessage, paidPlanMessage, purchaseMessage, tellResult } from './screens.js';
import { tg, TelegramError } from './telegram.js';

// Where Telegram can reach this server. Railway provides RAILWAY_PUBLIC_DOMAIN by itself; PUBLIC_URL overrides it.
export function publicUrl(env) {
  const raw = String(env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/.test(raw) ? raw : '';
}
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHECKS_AT_ONCE = 10;   // payments asked about at the same time
// A broadcast goes out this many messages at the same time, once a second: Telegram lets one bot send about 30 messages a second,
// and the rest is left for the bot's own answers to customers. Each bot has this speed for itself.
const BROADCAST_AT_ONCE = 25;
/** How long a copy of the server may be silent on a message it took before another copy may take it over. */
export const CLAIM_MINUTES = 3;
const BROADCAST_TRIES = 4;   // a message Telegram put off ("too many requests") is sent again after the rest it asked for
const restSeconds = error => { const m = /retry after (\d+)/i.exec(error.description); return m ? Math.min(Number(m[1]), 60) : 1; };
const NO_ADDRESS = 'The server has no public address yet; ask the admin';
/** A sender for one long list, used by many messages at once. Telegram saying "too many requests" rests the whole list until then,
 *  and the message it refused is sent again. Gives back 'sent', 'blocked' (the customer blocked the bot) or 'failed'. */
function paced(send) {
  let hold = 0;
  return async user => {
    for (let tries = 1; ; tries++) {
      if (hold > Date.now()) await wait(hold - Date.now());
      try { await send(user); return 'sent'; }
      catch (error) {
        if (error instanceof TelegramError && error.status === 403) return 'blocked';
        if (!(error instanceof TelegramError && error.status === 429) || tries >= BROADCAST_TRIES) return 'failed';
        hold = Math.max(hold, Date.now() + restSeconds(error) * 1000);
      }
    }
  };
}

export function createBotRuntime({ pool, fetcher = fetch, env = process.env, pause = 1000, guard = createGuard() }) {
  const cloud = cloudinary(env, fetcher);   // where purchase-message pictures are kept (null until CLOUDINARY_URL is set)
  const spinDelay = Number(env.SPIN_DELAY_MS ?? 2000) || 0;   // how long "Spinning...." stays on screen
  const base = publicUrl(env);
  const urlFor = bot => (base ? `${base}/api/telegram/${bot.id}` : '');
  // Every message of a bot goes through here, so its owner's button style and message width (Design) reach everything the bot shows.
  // Premium emojis are put in last (auto-emojis.js): every normal emoji that has one saved shows as it, the others stay normal.
  const call = async (bot, method, body) => {
    const plain = wideMessage(method, fontButtons(body, bot.button_font), bot.wide_messages === true);
    return tgPremium(pool, fetcher, bot.bot_token, method, plain, { botId: bot.id });
  };
  // One result message to a customer; a message without buttons (the key) is sent with nothing under it.
  const say = (bot, chatId) => done => call(bot, 'sendMessage', { chat_id: Number(chatId), text: done.text, parse_mode: 'HTML', ...(done.keyboard?.length ? { reply_markup: { inline_keyboard: done.keyboard } } : {}) });
  const sending = new Set();

  const fail = async (bot, text, tokenProblem) => {
    await pool.query('UPDATE hosted_bots SET running=false,last_error=$2,token_problem=$3 WHERE id=$1', [bot.id, text, tokenProblem]);
    if (bot.last_error !== text) await logEvent(pool, bot.id, `Could not start: ${text}`);
  };
  async function start(bot) {
    const url = urlFor(bot);
    if (!url) return fail(bot, NO_ADDRESS, false);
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
  // Brings one bot to the state it should be in: online unless offReason (online.js) says it must be off.
  async function sync(id) {
    const bot = (await pool.query(`${BOT_WITH_OWNER} WHERE b.id=$1`, [id])).rows[0];
    if (!bot) return;
    const off = offReason(bot);
    if (off) {
      if (bot.running || bot.webhook_url) await stop(bot, off);
      return;
    }
    if (bot.token_problem) return;
    if (!bot.running || bot.restart_requested_at || bot.webhook_url !== urlFor(bot)) { await noteTakeover(bot); await start(bot); }
  }

  // Two copies of this server on one database (an old deployment left running beside the new one) keep undoing each other: each
  // re-registers every bot to its own address, so part of the customers' messages land on the other copy. A purchase handled by an
  // older copy sends no purchase message and no admin alert, while every test from the website still works. Nothing here can stop
  // the other copy, so the bot's log says it plainly. Once is normal (the server moved or got its address); three times in a row is not.
  const takeovers = new Map();   // bot id -> { at: [times this server found the bot taken away], told }
  async function noteTakeover(bot) {
    if (!base || bot.restart_requested_at) return;
    const elsewhere = bot.running && bot.webhook_url && bot.webhook_url !== urlFor(bot);   // registered to another address
    const switchedOff = !bot.running && bot.last_error === NO_ADDRESS;                      // marked offline by a copy that has no address
    if (!elsewhere && !switchedOff) return;
    const now = Date.now();
    const seen = takeovers.get(bot.id) ?? { at: [], told: 0 };
    seen.at = [...seen.at.filter(t => now - t < 15 * 60000), now];
    takeovers.set(bot.id, seen);
    if (seen.at.length < 3 || now - seen.told < 30 * 60000) return;
    seen.told = now;
    console.error(`bot_taken_over ${bot.id} another server on this database keeps re-registering this bot`);
    await logEvent(pool, bot.id, 'Another copy of the shop server keeps taking this bot over, so some purchases send no purchase message and no admin alert. Tell the admin: an old server is still running on the same database and must be stopped.');
  }

  // Sent once (owner's report 2027-01-02: the same purchase message arrived twice). While Railway redeploys, two copies of this
  // server run on one database for a short time, and each has its own timers. A waiting purchase message, admin alert or broadcast is
  // therefore taken in the database before anything is sent: one UPDATE that only one copy can win. The other copy leaves the row alone
  // until this one finished it, let it go (`release`: it is tried again on a later round) or went silent for CLAIM_MINUTES (it was
  // stopped in the middle; a long list goes on from its saved place). A long list keeps its claim fresh with every group it sends.
  const me = randomUUID();
  const FREE = `(claimed_by IS NULL OR claimed_by=$2 OR claimed_at<now()-interval '${CLAIM_MINUTES} minutes')`;
  const claim = async (table, id, state) => (await pool.query(`UPDATE ${table} SET claimed_by=$2,claimed_at=now() WHERE id=$1 AND state=$3 AND ${FREE} RETURNING *`, [id, me, state])).rows[0];
  const release = (table, id) => pool.query(`UPDATE ${table} SET claimed_by=NULL,claimed_at=NULL WHERE id=$1 AND claimed_by=$2`, [id, me]).catch(() => {});

  async function broadcast(waiting) {
    if (sending.has(waiting.id)) return;
    sending.add(waiting.id);
    let job = null;
    try {
      job = await claim('bot_broadcasts', waiting.id, 'running');
      if (!job) return;   // another copy of the server is sending it
      const bot = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1 AND running=true', [job.bot_id])).rows[0];
      if (!bot) return;
      let cursor = job.cursor_id;
      const sendTo = paced(u => (job.copy_message_id
        // A photo, video or file broadcast is a copy of the message the bot admin sent; a text broadcast is sent as text.
        ? call(bot, 'copyMessage', { chat_id: Number(u.tg_user_id), from_chat_id: Number(job.copy_chat_id), message_id: Number(job.copy_message_id) })
        : call(bot, 'sendMessage', { chat_id: Number(u.tg_user_id), text: job.body, ...(job.buttons?.length ? { reply_markup: { inline_keyboard: [job.buttons] } } : {}) })));
      for (;;) {
        const started = Date.now();
        const users = (await pool.query('SELECT tg_user_id FROM bot_users WHERE bot_id=$1 AND is_banned=false AND tg_user_id>$2 ORDER BY tg_user_id LIMIT $3', [bot.id, cursor, BROADCAST_AT_ONCE])).rows;
        if (!users.length) break;
        // The whole group goes out together instead of one after another: that is what makes a big list take minutes, not half an hour.
        const done = await Promise.all(users.map(sendTo));
        const count = what => done.filter(d => d === what).length;
        cursor = users.at(-1).tg_user_id;
        const mine = await pool.query('UPDATE bot_broadcasts SET sent=sent+$2,failed=failed+$3,blocked=blocked+$4,cursor_id=$5,claimed_at=now() WHERE id=$1 AND claimed_by=$6', [job.id, count('sent'), count('failed'), count('blocked'), cursor, me]);
        if (!mine.rowCount) return;   // taken over by another copy after a long silence here: it goes on from the saved place
        if (users.length < BROADCAST_AT_ONCE) break;
        await wait(Math.max(0, pause - (Date.now() - started)));   // one group a second: stays under Telegram's sending limit
      }
      await pool.query("UPDATE bot_broadcasts SET state='done' WHERE id=$1", [job.id]);
      await logEvent(pool, bot.id, 'Broadcast finished');
    } finally { sending.delete(waiting.id); if (job) await release('bot_broadcasts', job.id); }
  }

  // famgateway.in's own rule (its documentation): an order is asked about at most every 3 seconds, and faster asking is answered 429.
  // Its payments are asked about every 3 seconds (its own call, payHook, makes a paid one known at once), and after a 429 they rest.
  // Only the bot it answered 429 rests: every bot asks with its owner's own key, and one must not hold up the others.
  const famHold = new Map();   // bot id -> until when
  const FAM_REST_MS = 5000;
  const resting = () => { for (const [id, until] of famHold) if (until <= Date.now()) famHold.delete(id); return [...famHold.keys()]; };
  // Asks each bot owner's gateway about payments still open, and tells the customer the moment money is added.
  // A waiting QR is asked about every second for its first two minutes (when nearly everybody pays), then every few seconds; one that ran out is asked about quietly for
  // LATE_MINUTES more (see checkDeposit), so money paid in that QR's last second still reaches the customer. After that nothing is asked and nothing is added.
  async function deposits() {
    const open = await pool.query(`SELECT d.* FROM bot_deposits d JOIN hosted_bots b ON b.id=d.bot_id
      WHERE b.running AND (
        (d.status='pending' AND (d.checked_at IS NULL OR d.checked_at<now()-(CASE WHEN d.created_at>now()-interval '2 minutes' THEN (CASE WHEN d.gateway='famgateway' THEN interval '3 seconds' ELSE interval '900 milliseconds' END) WHEN d.expires_at>now()-interval '1 minute' THEN interval '3 seconds' ELSE interval '30 seconds' END)))
        OR (d.status='expired' AND d.gateway_order_id<>'' AND d.created_at>now()-interval '2 hours' AND d.expires_at>now()-make_interval(mins => $1)
          AND (d.checked_at IS NULL OR d.checked_at<now()-interval '30 seconds')))
        AND NOT (d.gateway='famgateway' AND d.bot_id = ANY($2::uuid[]))
      ORDER BY d.checked_at NULLS FIRST LIMIT 80`, [LATE_MINUTES, resting()]);
    // Owner's report (2026-12-23): a payment took 10-12 seconds to be seen, and some were never told. The payments are asked about
    // several at a time, so one slow gateway or one slow key cannot hold up everybody else's payment.
    const bots = new Map();
    const botOf = id => { if (!bots.has(id)) bots.set(id, pool.query('SELECT * FROM hosted_bots WHERE id=$1', [id]).then(r => r.rows[0])); return bots.get(id); };
    const queue = [...open.rows];
    const worker = async () => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        try { await checkOne(await botOf(d.bot_id), d); } catch (error) { console.error(`bot_deposit_check_failed ${d.id} ${error.message}`); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHECKS_AT_ONCE, queue.length) }, worker));
  }
  // One payment: the gateway is asked, and the customer is told what changed.
  async function checkOne(bot, d) {
    const seen = await checkDeposit(pool, fetcher, bot, d);
    if (seen.limited) famHold.set(bot.id, Date.now() + FAM_REST_MS);
    // The payment was for a plan: it is bought from the wallet and the key sent, without making other payments wait for it.
    if (seen.credited && d.plan_id) deliver(bot, d, seen.wallet);
    else if (seen.credited) await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: depositPaidText(d.amount_paise, seen.wallet), parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'menu', style: 'danger' }]] } }).catch(() => {});
    else if (seen.closed) {
      // Five minutes passed unpaid: the QR is taken away and the customer is told once.
      if (d.message_id) await call(bot, 'deleteMessage', { chat_id: Number(d.tg_user_id), message_id: Number(d.message_id) }).catch(() => {});
      const gone = depositExpiredMessage(d);
      await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: gone.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: gone.keyboard } }).catch(() => {});
    } else if (seen.unconfirmed) {
      // The eight minutes ended and the gateway never said whether it was paid: nothing arrives by itself now, and the customer is told so.
      if (d.message_id && !d.told_at) await call(bot, 'deleteMessage', { chat_id: Number(d.tg_user_id), message_id: Number(d.message_id) }).catch(() => {});
      const unconfirmed = depositUnconfirmedMessage(d);
      await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: unconfirmed.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: unconfirmed.keyboard } }).catch(() => {});
    } else if (seen.stuck) {
      // The QR ran out and the gateway could not say whether it was paid: the customer is not left without a word.
      if (d.message_id) await call(bot, 'deleteMessage', { chat_id: Number(d.tg_user_id), message_id: Number(d.message_id) }).catch(() => {});
      const checking = depositCheckingMessage(d);
      await call(bot, 'sendMessage', { chat_id: Number(d.tg_user_id), text: checking.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: checking.keyboard } }).catch(() => {});
    }
  }
  // Keys being bought right now for payments that just arrived. Each runs by itself; `payments()` waits for them, the quick timer does not.
  const delivering = new Set();
  function deliver(bot, d, wallet) {
    const job = (async () => {
      try {
        const outcome = await buyAfterPayment(pool, fetcher, bot, d.tg_user_id, d.plan_id, d.guild_id);
        await tellResult(pool, bot, design => paidPlanMessage(d, outcome, bot.settings, design), say(bot, d.tg_user_id)).catch(() => {});
      } catch (error) {
        // The money is in the wallet already; a customer who paid is never left without a word.
        console.error(`bot_paid_plan_failed ${d.id} ${error.message}`);
        await say(bot, d.tg_user_id)(paidPlanMessage(d, { state: 'kept', problem: 'failed', wallet }, bot.settings)).catch(() => {});
      }
      if (takeFresh()) kickNotices();
      if (takeFreshAlert()) kickAlerts();
    })();
    delivering.add(job);
    job.finally(() => delivering.delete(job));
  }
  // The gateway's own call the moment a payment arrives (famgateway.in, see openDeposit). Its words are never trusted and nothing is read
  // from it: it only makes this server ask the gateway about that one payment now instead of at the next round.
  // An order asked about less than 3 seconds ago is left to the next round: asking famgateway.in again now would be answered 429 and take longer.
  const hooked = new Set();
  async function payHook(req, res) {
    const id = idSchema.safeParse(req.params.id);
    // Anyone can reach this address, so only so many calls a minute look anything up; a real payment that is skipped is found by the ordinary check.
    if (id.success && !hooked.has(id.data) && !guard.payHook()) {
      hooked.add(id.data);
      try {
        const d = (await pool.query(`SELECT d.* FROM bot_deposits d JOIN hosted_bots b ON b.id=d.bot_id WHERE d.id=$1 AND b.running AND d.status IN ('pending','expired')
          AND d.created_at>now()-interval '2 hours' AND (d.checked_at IS NULL OR d.checked_at<now()-(CASE WHEN d.gateway='famgateway' THEN interval '3 seconds' ELSE interval '1 second' END))`, [id.data])).rows[0];
        if (d) { await checkOne((await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [d.bot_id])).rows[0], d); if (takeFreshAlert()) kickAlerts(); }
      } catch (error) { console.error(`bot_pay_hook_failed ${id.data} ${error.message}`); } finally { hooked.delete(id.data); }
    }
    res.json({ ok: true });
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
        if (seen.changed) { await tellResult(pool, bot, design => purchaseMessage(seen, bot.settings, design), say(bot, p.tg_user_id)).catch(() => {}); continue; }
        const done = launchStepMessage(seen.purchase, seen.step);
        if (!done) continue;
        await say(bot, p.tg_user_id)(done).catch(() => {});
      } catch (error) { console.error(`bot_purchase_check_failed ${p.id} ${error.message}`); }
    }
  }

  // Purchase notifications queued when a key was delivered: one message to a group or a channel, or the same message to every other customer of the bot.
  async function sendNotice(waiting) {
    const n = await claim('bot_purchase_notices', waiting.id, 'queued');
    if (!n) return;   // another copy of the server has it
    try { await deliverNotice(n); } finally { await release('bot_purchase_notices', n.id); }
  }
  async function deliverNotice(n) {
    const bot = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [n.bot_id])).rows[0];
    const finish = state => pool.query('UPDATE bot_purchase_notices SET state=$2 WHERE id=$1', [n.id, state]);
    // Closed by the admin in the meantime, or too old to still be news: dropped without sending, and shown as not delivered.
    if (!bot || !bot.notify_allowed || Date.now() - new Date(n.created_at).getTime() > NOTICE_MAX_AGE_MS) return finish('failed');
    if (!bot.running) return;   // tried again on a later round
    // The owner's picture, when one is saved: read once here and shared by every message of this announcement.
    const picture = await loadNoticeImage(pool, cloud, bot.id);
    const send = (id, topic) => sendNoticeMessage(pool, (method, body) => call(bot, method, body), noticeMessage(id, n.body, n.buttons, topic), picture);
    if (n.kind !== 'broadcast') {
      const channel = n.kind === 'channel';
      try { await sendToGroup(id => send(id, n.topic), n.chat); await finish('done'); }
      catch (error) {
        // Telegram was not reached, or asks to go slower (many sales at once): tried again on a later round.
        if (!(error instanceof TelegramError) || !error.status || error.status === 429) return;
        await finish('failed');
        await logEvent(pool, bot.id, `Purchase notification could not be sent to the ${channel ? 'channel' : 'group'}: Telegram answered "${error.description.replace(/\s+/g, ' ').slice(0, 150)}". ${(channel ? channelHint : groupHint)(error.description)}`);
      }
      return;
    }
    let cursor = n.cursor_id;
    // Goes out at a broadcast's speed (owner's rule: never slow).
    const sendTo = paced(u => send(Number(u.tg_user_id)));
    for (;;) {
      const started = Date.now();
      const users = (await pool.query('SELECT tg_user_id FROM bot_users WHERE bot_id=$1 AND is_banned=false AND tg_user_id<>$3 AND tg_user_id>$2 ORDER BY tg_user_id LIMIT $4', [bot.id, cursor, n.buyer, BROADCAST_AT_ONCE])).rows;
      if (!users.length) break;
      await Promise.all(users.map(sendTo));
      cursor = users.at(-1).tg_user_id;
      const mine = await pool.query('UPDATE bot_purchase_notices SET cursor_id=$2,claimed_at=now() WHERE id=$1 AND claimed_by=$3', [n.id, cursor, me]);
      if (!mine.rowCount) return;
      if (users.length < BROADCAST_AT_ONCE) break;
      await wait(Math.max(0, pause - (Date.now() - started)));   // stay under Telegram's sending limit
    }
    await finish('done');
  }
  // Sends everything waiting, group and channel messages first. One run at a time; a call while it runs joins that run.
  let noticing = null;
  async function drainNotices() {
    const seen = [];
    for (;;) {
      const open = (await pool.query(`SELECT * FROM bot_purchase_notices WHERE state='queued' AND NOT (id = ANY($1::uuid[])) AND ${FREE} ORDER BY (kind='broadcast'),created_at LIMIT 20`, [seen, me])).rows;
      if (!open.length) break;
      for (const n of open) { seen.push(n.id); await sendNotice(n).catch(error => console.error(`bot_notice_failed ${n.id} ${error.message}`)); }
    }
  }
  const notices = () => (noticing ??= drainNotices().finally(() => { noticing = null; }));
  // Never awaited by a customer's request or by the periodic round: a long customer list must not hold up payments and keys.
  const kickNotices = () => { notices().catch(error => console.error(`bot_notices_failed ${error.message}`)); };

  // Admin alerts queued by the bots: sent through the owner's own alert bot to the bot admin and the Telegram IDs the owner added, nobody else.
  const alertLogged = new Map();   // bot + recipient -> when the owner's log last said this one cannot be reached
  async function sendAlert(waiting) {
    const a = await claim('bot_admin_alerts', waiting.id, 'queued');
    if (!a) return;   // another copy of the server has it
    try { await deliverAlert(a); } finally { await release('bot_admin_alerts', a.id); }
  }
  async function deliverAlert(a) {
    const bot = (await pool.query('SELECT id,admin_telegram_id,alerts_allowed,alerts FROM hosted_bots WHERE id=$1', [a.bot_id])).rows[0];
    const finish = state => pool.query("UPDATE bot_admin_alerts SET state=$2,body='' WHERE id=$1", [a.id, state]);
    const cfg = savedAlerts(bot);
    const to = bot ? alertRecipients(bot, cfg) : [];
    // Closed by the admin or switched off by the owner in the meantime, or too old to still be news: dropped without sending, and shown as not delivered.
    if (!bot?.alerts_allowed || !cfg.on || !cfg.token || !to.length || Date.now() - new Date(a.created_at).getTime() > ALERT_MAX_AGE_MS) return finish('failed');
    let sent = 0; let unreachable = false;
    for (const id of to) {
      try { await tgPremium(pool, fetcher, cfg.token, 'sendMessage', alertMessage(id, a.body)); sent += 1; }
      catch (error) {
        if (!(error instanceof TelegramError) || !error.status) { unreachable = true; continue; }
        const key = `${bot.id}:${id}`;
        if (Date.now() - (alertLogged.get(key) ?? 0) > 10 * 60000) {
          alertLogged.set(key, Date.now());
          const why = error.status === 401 || error.status === 404 ? 'Telegram rejected the alert bot token. Paste it again in Alerts.'
            : `Telegram answered "${error.description.replace(/\s+/g, ' ').slice(0, 120)}". That account must open your alert bot and press Start once.`;
          await logEvent(pool, bot.id, `Admin alert could not be sent to ${id}: ${why}`);
        }
      }
    }
    if (!sent && unreachable) return;   // Telegram was not reached at all: tried again on a later round
    await finish(sent ? 'done' : 'failed');
  }
  let alerting = null;
  async function drainAlerts() {
    const seen = [];
    for (;;) {
      const open = (await pool.query(`SELECT * FROM bot_admin_alerts WHERE state='queued' AND NOT (id = ANY($1::uuid[])) AND ${FREE} ORDER BY created_at LIMIT 20`, [seen, me])).rows;
      if (!open.length) break;
      for (const a of open) { seen.push(a.id); await sendAlert(a).catch(error => console.error(`bot_alert_failed ${a.id} ${error.message}`)); }
    }
  }
  const alerts = () => (alerting ??= drainAlerts().finally(() => { alerting = null; }));
  const kickAlerts = () => { takeFreshAlert(); alerts().catch(error => console.error(`bot_alerts_failed ${error.message}`)); };

  // One pass at a time: the quick payment timer and the sweep share it.
  let paying = null;
  // An alert made by a payment check (expired, gateway silent, money received) goes out at once, not on the next sweep.
  const paymentChecks = () => (paying ??= deposits().finally(() => { paying = null; if (takeFreshAlert()) kickAlerts(); }));
  // The same round, and the keys it started as well: for the sweep and for tests.
  const payments = async () => { await paymentChecks(); while (delivering.size) await Promise.allSettled([...delivering]); };

  // Every waiting broadcast, each bot's own at the same time: one bot's long list never holds another bot's message back.
  // A broadcast that is already going out is left alone, so this is safe to call every few seconds.
  async function broadcasts() {
    const jobs = await pool.query(`SELECT * FROM bot_broadcasts WHERE state='running' AND (claimed_by IS NULL OR claimed_by=$1 OR claimed_at<now()-interval '${CLAIM_MINUTES} minutes') ORDER BY created_at LIMIT 50`, [me]);
    await Promise.all(jobs.rows.map(job => broadcast(job).catch(error => console.error(`bot_broadcast_failed ${job.id} ${error.message}`))));
  }

  // Runs at startup and every few seconds: starts, restarts and stops bots, then sends waiting broadcasts.
  // The running server does not wait for the broadcasts (waitBroadcasts: false), so a long one never delays the next check.
  async function sweep({ waitBroadcasts = true } = {}) {
    const due = await pool.query(`SELECT b.id FROM hosted_bots b JOIN users u ON u.id=b.user_id WHERE
      ((b.running OR b.webhook_url<>'') AND ${OFF_SQL})
      OR (NOT ${OFF_SQL} AND NOT b.token_problem AND (NOT b.running OR b.restart_requested_at IS NOT NULL OR b.webhook_url<>$1 || b.id::text))`, [base ? `${base}/api/telegram/` : '']);
    for (const row of due.rows) await once(row.id).catch(error => console.error(`bot_sync_failed ${row.id} ${error.message}`));
    const out = broadcasts().catch(error => console.error(`bot_broadcasts_failed ${error.message}`));
    if (waitBroadcasts) await out;
    await payments().catch(error => console.error(`bot_deposits_failed ${error.message}`));
    await purchases().catch(error => console.error(`bot_purchases_failed ${error.message}`));
    await pool.query("DELETE FROM bot_updates WHERE created_at<now()-interval '2 days'");
    await pool.query("DELETE FROM bot_purchase_notices WHERE created_at<now()-interval '2 days'");
    await pool.query("DELETE FROM bot_admin_alerts WHERE created_at<now()-interval '2 days'");
    kickNotices();
    kickAlerts();
  }

  // Telegram posts every message and button press of a bot here. Only Telegram knows that bot's secret.
  async function webhook(req, res) {
    const id = idSchema.safeParse(req.params.botId);
    const given = req.get('X-Telegram-Bot-Api-Secret-Token');
    // A call that cannot be Telegram's (no bot id or no secret of the kind start() makes) is refused without asking the database.
    if (!id.success || !/^[0-9a-f]{48}$/.test(given ?? '')) return res.status(401).json({ error: 'Unauthorized' });
    guard.beforeLookUp(req, res, `${id.data}:${given}`);
    const bot = (await pool.query(`${BOT_WITH_OWNER} WHERE b.id=$1`, [id.data])).rows[0];
    if (!bot || !bot.webhook_secret || !safeEqual(given, bot.webhook_secret)) { guard.failed(req); return res.status(401).json({ error: 'Unauthorized' }); }
    guard.remember(`${id.data}:${given}`);
    // A bot that must be off answers nobody, even when Telegram still holds its address (the owner was banned a moment ago).
    if (!offReason(bot)) {
      // Answer 200 even on failure: Telegram would otherwise resend the same update for hours.
      try { await handleUpdate(pool, bot, req.body, (method, body) => call(bot, method, body), fetcher, { spinDelay, payBase: base }); }
      catch (error) { console.error(`bot_update_failed ${bot.id} ${error.message}`); }
      if (takeFresh()) kickNotices();   // a key was just delivered: announce it now
      if (takeFreshAlert()) kickAlerts();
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
    await tellResult(pool, bot, design => purchaseMessage(outcome, bot.settings, design), say(bot, outcome.purchase.tg_user_id)).catch(() => {});
    if (takeFresh()) kickNotices();
    if (takeFreshAlert()) kickAlerts();
  };
  return { sync: refresh, stop, sweep, broadcasts, payments, paymentChecks, payHook, webhook, tellPurchase, notices, alerts, enabled: Boolean(base) };
}
