// Admin alerts. A second Telegram bot, the owner's own "alert bot", privately tells the bot admin (and the Telegram IDs the owner added)
// what happens in one hosted bot: a deposit opened, a wallet top-up received, a new user, a payment, a delivered purchase, a refund.
// Owner's rules: only the bot admin and the IDs set by the bot's owner ever receive them, and the whole feature stays closed for a bot
// until the shop admin opens it (hosted_bots.alerts_allowed). The shop bot itself never sends these; customers never see them.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { rupees } from './format.js';
import { plainValue, tagsOf } from './rich-text.js';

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
export function alertText(kind, user, d = {}, at = new Date(), design = null) {
  const own = design?.[kind];
  if (typeof own === 'string' && own.trim()) return renderAlert(own, alertValues(kind, user, d, at));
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

// Owner's rule (2026-12-30): the main admin designs each alert's message himself (Admin → Telegram bots → Alert design): the words,
// the emojis and, as {e<n>}, the saved premium emoji he wants at a place. An alert he did not design goes out exactly as written above.
const DESIGN_KEY = 'alert_design';
export const MAX_ALERT_TEXT = 1500;
const UPI_KINDS = ['deposit', 'topup', 'deposit_expired'];
const WHO = ['user_id', 'username', 'name'];
const ORDER = ['product', 'validity', 'amount', 'paid_by'];
/** The {words} the admin may write in each alert; each is replaced with the real value when the alert is made. */
export const ALERT_FIELDS = {
  deposit: [...WHO, 'amount', 'reference', 'for', 'time'], topup: [...WHO, 'amount', 'reference', 'for', 'time'], deposit_expired: [...WHO, 'amount', 'reference', 'for', 'time'],
  pay_error: [...WHO, 'amount', 'reference', 'for', 'problem', 'details', 'status', 'time'], new_user: [...WHO, 'total', 'time'],
  payment: [...WHO, 'amount', 'paid_by', 'reference', 'for', 'time'], purchase: [...WHO, ...ORDER, 'key', 'guild_id', 'order_no', 'order_id', 'time'],
  refund: [...WHO, 'product', 'validity', 'amount', 'order_id', 'reason', 'time'], pending: [...WHO, ...ORDER, 'guild_id', 'order_id', 'reason', 'time'],
};
export const ALERT_FIELD_HELP = { user_id: "the customer's Telegram ID", username: "the customer's @username", name: "the customer's name", amount: 'the amount of money', reference: 'the payment reference',
  for: 'what the payment is for', problem: 'what went wrong', details: 'what the gateway answered', status: 'what happens with the payment now', total: 'how many users the bot has', paid_by: 'Wallet or UPI',
  product: 'the product', validity: 'the plan', key: 'the key that was delivered', guild_id: 'the Guild ID of a guild order', order_no: 'the order number', order_id: 'the order ID', reason: 'why it is waiting or was refunded', time: 'date and time' };
/** The real values of one alert. A value that does not apply is '', and a line that names it is left out. */
export function alertValues(kind, user, d = {}, at = new Date()) {
  const item = String(d.item ?? ''); const cut = item.lastIndexOf(' — ');
  const upi = UPI_KINDS.includes(kind);
  return {
    user_id: String(user?.tg_user_id ?? '-'), username: user?.username ? `@${user.username}` : '-', name: String(user?.name || '-').slice(0, 80),
    amount: rupees(upi || kind === 'pay_error' ? d.amount_paise : d.price_paise), paid_by: upi ? 'UPI' : PAID_BY[d.paid_by] ?? 'Wallet',
    reference: kind === 'payment' ? orderRef(d.id) : kind === 'pay_error' ? String(d.reference || '') : String(d.reference ?? '-'),
    for: kind === 'payment' ? String(d.note || '').slice(0, 80) : String(d.note || 'Wallet top-up').slice(0, 120),
    problem: String(d.problem || 'The payment could not be started').slice(0, 300), details: String(d.detail || '').slice(0, 300),
    status: d.stopped ? 'Automatic checking stopped, settle by hand' : d.reference ? 'Payment still open, could not be checked' : 'Payment not started',
    total: String(Number(d.total ?? 0)), product: (cut < 0 ? item : item.slice(0, cut)).slice(0, 200).toUpperCase(), validity: cut < 0 ? '' : item.slice(cut + 3).slice(0, 80),
    key: d.guild_id ? '' : String(d.key ?? '').slice(0, 600), guild_id: String(d.guild_id || ''), order_no: d.order_no ? `#${d.order_no}` : '', order_id: orderRef(d.id),
    reason: String(d.reason || (kind === 'pending' ? PENDING_REASON : '')).slice(0, 200), time: istStamp(at),
  };
}
/**
 * The admin's text with the real values in it. A line that names a value this event does not have is left out; another {word} stays as typed.
 * A text style that such a line opened or closed (rich-text.js) still opens or closes: its tags move to the next line that stays.
 */
export function renderAlert(template, values) {
  const kept = []; let carry = '';
  for (const line of String(template).split('\n')) {
    let empty = false;
    const filled = line.replace(/\{(\w+)\}/g, (all, key) => { if (!Object.hasOwn(values, key)) return all; if (values[key] === '') empty = true; return plainValue(values[key]); });
    if (empty) carry += tagsOf(line); else { kept.push(carry + filled); carry = ''; }
  }
  if (carry && kept.length) kept[kept.length - 1] += carry;
  return kept.join('\n').slice(0, 2500);
}
const HEAD = ['👤 User Id: {user_id}', '👤 User Name: {username}', '👤 Name: {name}'];
const page = (title, lines) => [title, ALERT_LINE, ...HEAD, ...lines, '🕒 {time}', ALERT_LINE].join('\n');
const UPI_LINES = ['💰 Amount: {amount}', '🚫 Paid by: UPI', '🆔 Reference: {reference}', '📝 For: {for}'];
const STANDARD = {
  deposit: page('🚨 NEW DEPOSIT ALERT', [...UPI_LINES, '⏳ Status: Awaiting payment verification']),
  topup: page('🚨 NEW WALLET TOP-UP SUCCESS ALERT', [...UPI_LINES, '🎉 Status: Payment Verified']),
  deposit_expired: page('⌛ PAYMENT EXPIRED ALERT', [...UPI_LINES, '❌ Status: Not paid in time, nothing was charged']),
  pay_error: page('⚠️ PAYMENT PROBLEM ALERT', ['💰 Amount: {amount}', '🆔 Reference: {reference}', '📝 For: {for}', '❌ Problem: {problem}', '🔎 Details: {details}', '⏳ Status: {status}']),
  new_user: page('🚨 NEW USER ALERT', ['', '✏️ Total Bot Users: {total}']),
  payment: page('🚨 NEW PAYMENT SUCCESS ALERT', ['💰 Amount: {amount}', '🚫 Paid by: {paid_by}', '🆔 Reference: {reference}', '📝 For: {for}', '🎉 Status: Payment Verified']),
  purchase: page('✉️ NEW PURCHASE SUCCESS ALERT', ['✅ Product: {product}', '⏱ Validity: {validity}', '💰 Paid: {amount}', '🚫 Paid by: {paid_by}', '🛡 Guild ID: {guild_id}', '🔑 Key Issued: {key}', '🔢 Order No: {order_no}', '🆔 Order ID: {order_id}']),
  refund: page('⚠️ ORDER REFUNDED ALERT', ['❌ Product: {product}', '⏱ Validity: {validity}', '💰 Refunded: {amount}', '↩️ Returned to: Wallet', '🆔 Order ID: {order_id}', '📝 Reason: {reason}']),
  pending: page('⏳ ORDER PENDING ALERT', ['📦 Product: {product}', '⏱ Validity: {validity}', '💰 Paid: {amount}', '🚫 Paid by: {paid_by}', '🛡 Guild ID: {guild_id}', '🆔 Order ID: {order_id}', '⚠️ Pending Reason: {reason}']),
};
/** The standard message of one alert, written the way the admin edits it. */
export const standardAlertText = kind => STANDARD[kind] ?? '';
// A made-up event of each kind, for the preview on the website.
const SAMPLE_USER = { tg_user_id: 5400113187, username: 'sample_user', name: 'Sample Buyer' };
const SAMPLE_ORDER = { item: 'Sample Product — 1 Day', price_paise: 2300, paid_by: 'wallet', id: '4d5c5a39-1c90-d9d5-0000-000000000000' };
const SAMPLE_PAY = { amount_paise: 9600, reference: 'ord_SAMPLE1', note: 'Wallet top-up' };
const SAMPLES = { deposit: SAMPLE_PAY, topup: SAMPLE_PAY, deposit_expired: SAMPLE_PAY, pay_error: { ...SAMPLE_PAY, problem: 'The gateway did not answer', detail: 'timeout' }, new_user: { total: 128 },
  payment: { ...SAMPLE_ORDER, paid_by: 'upi', note: 'Sample Product — 1 Day' }, purchase: { ...SAMPLE_ORDER, key: 'SAMPLE-KEY-1234', order_no: 57 }, refund: { ...SAMPLE_ORDER, reason: 'Supplier had no key' }, pending: SAMPLE_ORDER };

/** The alerts the main admin designed: { <kind>: text }. Empty when none, and when it cannot be read: an alert must still go out. */
export async function alertDesign(db) {
  try {
    const row = (await db.query('SELECT value FROM settings WHERE key=$1', [DESIGN_KEY])).rows[0];
    const saved = (typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value)?.v;
    return saved && typeof saved === 'object' ? Object.fromEntries(KIND_IDS.filter(id => typeof saved[id] === 'string' && saved[id].trim()).map(id => [id, saved[id]])) : {};
  } catch { return {}; }
}
/** Everything the Alert design page shows: each alert as it is sent now, its standard text, its {words} and a made-up value for each. */
export function alertDesignView(design) {
  return { max_text: MAX_ALERT_TEXT, emoji_tokens: true, text_styles: true, kinds: ALERT_KINDS.map(k => {
    const sample = alertValues(k.id, SAMPLE_USER, SAMPLES[k.id]);
    return { id: k.id, label: k.label, text: design[k.id] ?? STANDARD[k.id], custom: Boolean(design[k.id]), default_text: STANDARD[k.id],
      fields: ALERT_FIELDS[k.id].map(key => ({ key, help: ALERT_FIELD_HELP[key], sample: sample[key] })) };
  }) };
}
/** Checks one alert the admin wrote and returns the whole design with it in; `text` null puts the standard alert back. */
export function withAlertDesign(design, input) {
  const { kind, text } = z.object({ kind: z.enum(KIND_IDS), text: z.string().max(MAX_ALERT_TEXT * 2).nullable() }).strict().parse(input);
  const next = { ...design }; delete next[kind];
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (text === null || clean === STANDARD[kind]) return { kind, design: next };
  if (!clean) throw new ApiError(400, 'Write the alert message first, or press Back to standard');
  if (clean.length > MAX_ALERT_TEXT) throw new ApiError(400, `An alert can have at most ${MAX_ALERT_TEXT} characters`);
  return { kind, design: { ...next, [kind]: clean } };
}
export const ALERT_DESIGN_KEY = DESIGN_KEY;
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
export const sampleAlert = (design = null) => alertText('purchase', { tg_user_id: 5400113187, username: 'sample_user', name: 'Sample Buyer' },
  { item: 'Sample Product — 1 Day', price_paise: 2300, paid_by: 'wallet', id: '4d5c5a39-1c90-d9d5-0000-000000000000', key: 'SAMPLE-KEY-1234' }, new Date(), design);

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
    const body = alertText(kind, user, data, new Date(), await alertDesign(db));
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
