// Admin alerts. A second Telegram bot, the owner's own "alert bot", privately tells the bot admin (and the Telegram IDs the owner added)
// what happens in one hosted bot: a deposit opened, a wallet top-up received, a new user, a payment, a delivered purchase, a refund.
// Owner's rules: only the bot admin and the IDs set by the bot's owner ever receive them, and the whole feature stays closed for a bot
// until the shop admin opens it (hosted_bots.alerts_allowed). The shop bot itself never sends these; customers never see them.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { rupees } from './format.js';

export const ALERT_KINDS = [
  { id: 'deposit', label: 'New deposit (waiting for payment)' },
  { id: 'topup', label: 'Wallet top-up received' },
  { id: 'new_user', label: 'New user joined the bot' },
  { id: 'payment', label: 'Payment for an order' },
  { id: 'purchase', label: 'Purchase delivered (with the key)' },
  { id: 'refund', label: 'Order failed and refunded' },
  { id: 'pending', label: 'Order pending (awaiting key / delayed)' },
  { id: 'deposit_expired', label: 'Payment expired unpaid (QR ran out)' },
  { id: 'pay_error', label: 'Payment problem (gateway / API error)' },
];
const KIND_IDS = ALERT_KINDS.map(k => k.id);
export const MAX_ALERT_IDS = 5;
/** An alert that could not go out for this long is dropped: it is no longer news. */
export const ALERT_MAX_AGE_MS = 30 * 60000;
export const ALERT_LINE = '━━━━━━━━━━━━━━━━━━━━';

const TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const TG_ID = /^[1-9]\d{4,14}$/;
const alertsSchema = z.object({ on: z.boolean(), token: z.string().trim().max(120), send_admin: z.boolean(),
  extra_ids: z.array(z.string().trim()).max(MAX_ALERT_IDS, `At most ${MAX_ALERT_IDS} extra Telegram IDs`), events: z.record(z.string(), z.boolean()) }).strict();

/** What is saved for a bot, with every field present. Every kind of alert is on until the owner switches it off. */
export function savedAlerts(bot) {
  const a = bot?.alerts && typeof bot.alerts === 'object' ? bot.alerts : {};
  const events = a.events && typeof a.events === 'object' ? a.events : {};
  return { on: a.on === true, token: typeof a.token === 'string' ? a.token : '', bot_username: typeof a.bot_username === 'string' ? a.bot_username : '',
    send_admin: a.send_admin !== false, extra_ids: Array.isArray(a.extra_ids) ? a.extra_ids.map(String).filter(id => TG_ID.test(id)).slice(0, MAX_ALERT_IDS) : [],
    events: Object.fromEntries(KIND_IDS.map(id => [id, events[id] !== false])) };
}

/**
 * Checks what the bot owner typed. An empty token keeps the saved one. Returns the settings ready to save, without bot_username
 * (the caller asks Telegram for it when the token is new). Throws a 400 that says what to fix.
 */
export function cleanAlerts(input, bot) {
  const v = alertsSchema.parse(input);
  const old = savedAlerts(bot);
  if (v.token && !TOKEN.test(v.token)) throw new ApiError(400, 'Paste the alert bot token exactly as @BotFather sent it');
  if (v.token && v.token === bot.bot_token) throw new ApiError(400, 'The alert bot must be a different bot from your shop bot. Make a new bot in @BotFather and paste its token.');
  const extra = [...new Set(v.extra_ids.filter(Boolean))];
  for (const id of extra) if (!TG_ID.test(id)) throw new ApiError(400, `"${id.slice(0, 20)}" is not a Telegram ID. Enter numbers only, like 5400113187.`);
  const token = v.token || old.token;
  if (v.on && !token) throw new ApiError(400, 'Paste the alert bot token first');
  if (v.on && !v.send_admin && !extra.length) throw new ApiError(400, 'Choose who gets the alerts: the bot admin, or add a Telegram ID');
  return { on: v.on, token, tokenChanged: Boolean(v.token) && v.token !== old.token, bot_username: old.bot_username, send_admin: v.send_admin, extra_ids: extra,
    events: Object.fromEntries(KIND_IDS.map(id => [id, v.events[id] !== false])) };
}

/** The Telegram accounts that receive this bot's alerts, and nobody else. */
export function alertRecipients(bot, cfg = savedAlerts(bot)) {
  const ids = [...(cfg.send_admin && TG_ID.test(String(bot.admin_telegram_id)) ? [String(bot.admin_telegram_id)] : []), ...cfg.extra_ids];
  return [...new Set(ids)];
}

/** 13-Dec-2026 04:57:52 PM IST */
export function istStamp(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
    .formatToParts(new Date(date)).map(x => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}:${p.second} ${String(p.dayPeriod).toUpperCase()} IST`;
}
/** The order number shown in alerts, short enough to read out: ORD-4D5C5A391C90D9D5. */
export const orderRef = id => `ORD-${String(id).replaceAll('-', '').slice(0, 16).toUpperCase()}`;
const PAID_BY = { wallet: 'Wallet', upi: 'UPI' };
/** Why an order waits, when nothing more exact is known. */
export const PENDING_REASON = 'Supplier delayed / manual review required';

/**
 * The text of one alert. `d` holds what happened:
 * deposit/topup/deposit_expired { amount_paise, reference, note } · pay_error { amount_paise, problem, detail, reference, note } · new_user { total } · payment/purchase/refund/pending { item, price_paise, paid_by, id, order_no (delivered only), key, guild_id } · refund/pending also { reason } · payment also { note } for a payment that is not a plan.
 */
export function alertText(kind, user, d = {}, at = new Date()) {
  const who = [`👤 User Id: ${user?.tg_user_id ?? '-'}`, `👤 User Name: ${user?.username ? `@${user.username}` : '-'}`, `👤 Name: ${String(user?.name || '-').slice(0, 80)}`];
  const item = String(d.item ?? ''); const cut = item.lastIndexOf(' — ');
  const product = (cut < 0 ? item : item.slice(0, cut)).slice(0, 200); const plan = cut < 0 ? '' : item.slice(cut + 3).slice(0, 80);
  const paidBy = `🚫 Paid by: ${PAID_BY[d.paid_by] ?? 'Wallet'}`;
  // What a UPI payment is for: the plan being bought, or the customer's wallet.
  const what = `📝 For: ${String(d.note || 'Wallet top-up').slice(0, 120)}`;
  const wrap = (title, lines) => [title, ALERT_LINE, ...who, ...lines, `🕒 ${istStamp(at)}`, ALERT_LINE].join('\n').slice(0, 2000);
  switch (kind) {
    case 'deposit': return wrap('🚨 NEW DEPOSIT ALERT', [`💰 Amount: ${rupees(d.amount_paise)}`, '🚫 Paid by: UPI', `🆔 Reference: ${d.reference ?? '-'}`, what, '⏳ Status: Awaiting payment verification']);
    case 'topup': return wrap('🚨 NEW WALLET TOP-UP SUCCESS ALERT', [`💰 Amount: ${rupees(d.amount_paise)}`, '🚫 Paid by: UPI', `🆔 Reference: ${d.reference ?? '-'}`, what, '🎉 Status: Payment Verified']);
    case 'deposit_expired': return wrap('⌛ PAYMENT EXPIRED ALERT', [`💰 Amount: ${rupees(d.amount_paise)}`, '🚫 Paid by: UPI', `🆔 Reference: ${d.reference ?? '-'}`, what, '❌ Status: Not paid in time, nothing was charged']);
    case 'pay_error': return wrap('⚠️ PAYMENT PROBLEM ALERT', [`💰 Amount: ${rupees(d.amount_paise)}`, ...(d.reference ? [`🆔 Reference: ${d.reference}`] : []), what,
      `❌ Problem: ${String(d.problem || 'The payment could not be started').slice(0, 300)}`, ...(d.detail ? [`🔎 Details: ${String(d.detail).slice(0, 300)}`] : []),
      `⏳ Status: ${d.stopped ? 'Automatic checking stopped, settle by hand' : d.reference ? 'Payment still open, could not be checked' : 'Payment not started'}`]);
    case 'new_user': return wrap('🚨 NEW USER ALERT', ['', `✏️ Total Bot Users: ${Number(d.total ?? 0)}`]);
    case 'payment': return wrap('🚨 NEW PAYMENT SUCCESS ALERT', [`💰 Amount: ${rupees(d.price_paise)}`, paidBy, `🆔 Reference: ${orderRef(d.id)}`, ...(d.note ? [`📝 For: ${String(d.note).slice(0, 80)}`] : []), '🎉 Status: Payment Verified']);
    case 'purchase': return wrap('✉️ NEW PURCHASE SUCCESS ALERT', [`✅ Product: ${product.toUpperCase()}`, ...(plan ? [`⏱ Validity: ${plan}`] : []), `💰 Paid: ${rupees(d.price_paise)}`, paidBy,
      ...(d.guild_id ? [`🛡 Guild ID: ${d.guild_id}`] : [`🔑 Key Issued: ${String(d.key ?? '').slice(0, 600)}`]), ...(d.order_no ? [`🔢 Order No: #${d.order_no}`] : []), `🆔 Order ID: ${orderRef(d.id)}`]);
    case 'refund': return wrap('⚠️ ORDER REFUNDED ALERT', [`❌ Product: ${product.toUpperCase()}`, ...(plan ? [`⏱ Validity: ${plan}`] : []), `💰 Refunded: ${rupees(d.price_paise)}`, '↩️ Returned to: Wallet',
      `🆔 Order ID: ${orderRef(d.id)}`, ...(d.reason ? [`📝 Reason: ${String(d.reason).slice(0, 200)}`] : [])]);
    case 'pending': return wrap('⏳ ORDER PENDING ALERT', [`📦 Product: ${product.toUpperCase()}`, ...(plan ? [`⏱ Validity: ${plan}`] : []), `💰 Paid: ${rupees(d.price_paise)}`, paidBy,
      ...(d.guild_id ? [`🛡 Guild ID: ${d.guild_id}`] : []), `🆔 Order ID: ${orderRef(d.id)}`, `⚠️ Pending Reason: ${String(d.reason || PENDING_REASON).slice(0, 200)}`]);
    default: return '';
  }
}
/**
 * Why real events are not reported with these saved settings, in the owner's words, or '' when they are.
 * The Send test button works with the token alone, so a test that arrives does not show that alerts are switched on.
 */
export function alertsOffReason(bot, cfg = savedAlerts(bot)) {
  if (!cfg.on) return 'The test arrived, but "Send admin alerts" is switched off, so real deposits, payments and purchases are not reported. Turn it on and press Save.';
  if (!Object.values(cfg.events).some(Boolean)) return 'The test arrived, but every kind of alert is switched off under "Which alerts". Turn on the ones you want and press Save.';
  if (!alertRecipients(bot, cfg).length) return 'Nobody is set to receive the alerts. Choose the bot admin or add a Telegram ID, then press Save.';
  return '';
}
/** A made-up alert for the Send test button. */
export const sampleAlert = () => alertText('purchase', { tg_user_id: 5400113187, username: 'sample_user', name: 'Sample Buyer' },
  { item: 'Sample Product — 1 Day', price_paise: 2300, paid_by: 'wallet', id: '4d5c5a39-1c90-d9d5-0000-000000000000', key: 'SAMPLE-KEY-1234' });

/** Every kind of alert written out once, so the emojis alerts use can be read from the real texts. */
export const alertEmojis = () => KIND_IDS.flatMap(kind => [{}, { guild_id: '1' }].map(more => alertText(kind, { tg_user_id: 1, username: 'u', name: 'n' },
  { item: 'A — B', reference: 'r', note: 'n', detail: 'd', reason: 'r', order_no: 1, key: 'k', id: '0', stopped: true, ...more }))).join('\n');

/** A message as Telegram wants it: plain text, so nothing a customer typed in their name is read as formatting. */
export const alertMessage = (chatId, body) => ({ chat_id: Number(chatId), text: body, link_preview_options: { is_disabled: true } });

// Set when an alert was queued, so the runtime sends it right away instead of waiting for its next round.
let fresh = false;
export const takeFreshAlert = () => { const was = fresh; fresh = false; return was; };

/**
 * Queues one alert for a bot, when the admin opened alerts for it and its owner switched this kind on.
 * Call it after the event itself was saved. It never throws: an alert problem must never disturb a payment or a delivery.
 * `ref` names the event (a purchase or deposit id), so the same event is alerted once.
 */
export async function queueAlert(db, botId, kind, ref, tgUserId, data = {}) {
  try {
    const bot = (await db.query('SELECT id,admin_telegram_id,alerts_allowed,alerts FROM hosted_bots WHERE id=$1', [botId])).rows[0];
    if (!bot?.alerts_allowed) return 0;
    const cfg = savedAlerts(bot);
    if (!cfg.on || !cfg.token || !cfg.events[kind] || !alertRecipients(bot, cfg).length) return 0;
    const user = (await db.query('SELECT tg_user_id,name,username FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, tgUserId])).rows[0] ?? { tg_user_id: tgUserId };
    if (kind === 'new_user') data = { ...data, total: Number((await db.query('SELECT count(*) AS n FROM bot_users WHERE bot_id=$1', [bot.id])).rows[0].n) };
    const body = alertText(kind, user, data);
    if (!body) return 0;
    const added = (await db.query('INSERT INTO bot_admin_alerts(id,bot_id,kind,ref,body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(bot_id,kind,ref) DO NOTHING', [randomUUID(), bot.id, kind, String(ref), body])).rowCount;
    if (added) fresh = true;
    return added;
  } catch (error) {
    console.error(`bot_admin_alert_failed ${botId} ${kind} ${error.message}`);
    return 0;
  }
}
/** The same for a purchase row: what was bought, for how much and how it was paid. */
export const queuePurchaseAlert = (db, kind, p, extra = {}) => (p ? queueAlert(db, p.bot_id, kind, p.id, p.tg_user_id,
  { item: p.item, price_paise: p.price_paise, paid_by: p.paid_by, id: p.id, order_no: p.order_no, key: p.key_text, guild_id: p.guild_id, ...extra }) : 0);
