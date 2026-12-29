// Add Balance for a hosted bot's customers. The money goes to the bot owner's own gateway account:
// the key they saved in Manage My Shop → Payment. Nothing here is shared between bots.
import { randomUUID } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { createFamGateway } from '../famgateway.js';
import { createPanelPay, PanelPayError } from '../panelpay.js';
import { queueAlert } from './alerts.js';

export const MIN_DEPOSIT_PAISE = 100;        // ₹1
export const MAX_DEPOSIT_PAISE = 10000000;   // ₹1,00,000
const OPEN_LIMIT = 3;                        // payments one customer may have open at a time
const ORDER_MINUTES = 15;                    // PanelPay orders expire after 15 minutes
// Owner's rule (2026-12-20): a QR is good for five minutes, then the customer is told it expired.
export const PAY_MINUTES = 5;
const CLOSE_AFTER_MS = 20000;                // a payment made in the last second still has time to show up
// Owner's rule (2026-12-29): a payment is asked about and credited by itself for eight minutes at most: the QR's five minutes
// plus these three. Money that reaches that very order in those three minutes is still added. After that nothing is asked and
// nothing is added by this server, for an unpaid QR and for one the gateway never answered about alike, so the owner can settle
// it by hand without the customer being paid twice.
export const LATE_MINUTES = 3;
const LATE_MS = LATE_MINUTES * 60000;
const WALLET_MAX = 99999999999;
const BUSY_TRIES = 15;                       // amounts tried when the gateway already has an unpaid order for one

/** True for a UPI payment link a phone's UPI app opens. */
export const isUpiLink = link => typeof link === 'string' && link.length <= 2000 && /^upi:\/\/pay\?/i.test(link);

/** A typed rupee amount in paise, or null when it is not an amount this bot accepts. */
export function parseAmountPaise(text) {
  const t = String(text ?? '').trim().replace(/^₹/, '');
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return null;
  const paise = Math.round(Number(t) * 100);
  return paise >= MIN_DEPOSIT_PAISE && paise <= MAX_DEPOSIT_PAISE ? paise : null;
}

/** The gateway a bot's new payments use: famgateway.in while the admin's switch is on for that bot, else PanelPay. */
export const depositGateway = bot => (bot?.famgateway ? 'famgateway' : 'panelpay');
// Owner's rule (2026-12-18): the hidden gateway does not work and nothing of it stays saved.
const GATEWAY_KEYS = { panelpay: ['fampay_api_key', 'paytm_gateway_api_key', 'payment_provider'], famgateway: ['famgateway_api_key'] };
/** The settings of the gateway this bot does not show: never listed, never saved, erased when the switch changes. */
export const hiddenPaymentKeys = bot => GATEWAY_KEYS[depositGateway(bot) === 'famgateway' ? 'panelpay' : 'famgateway'];
/** Run inside the switch's transaction: erases the hidden gateway's saved details and closes its unpaid payments. */
export async function dropHiddenGateway(client, bot) {
  await client.query('UPDATE hosted_bots SET settings=settings - $2::text[] WHERE id=$1', [bot.id, hiddenPaymentKeys(bot)]);
  await client.query("UPDATE bot_deposits SET status='expired',checked_at=now() WHERE bot_id=$1 AND status='pending' AND gateway<>$2", [bot.id, depositGateway(bot)]);
}
const gatewayKey = (settings, gateway) => (gateway === 'famgateway' ? settings?.famgateway_api_key : settings?.fampay_api_key);
const gatewayFor = (gateway, key, fetcher) => (gateway === 'famgateway' ? createFamGateway(key, fetcher) : createPanelPay(key, fetcher));

/** Why this bot cannot take a payment right now, or '' when it can. */
export function paymentBlock(settings, gateway = 'panelpay') {
  if (settings.payment_maintenance === '1') return 'maintenance';
  if (gateway === 'famgateway') return settings.famgateway_api_key ? '' : 'no_key';
  if (settings.payment_provider === 'paytm') return 'unsupported';
  return settings.fampay_api_key ? '' : 'no_key';
}

// Why a payment could not start, as the bot admin's alert says it. Problems that are the customer's own (a wrong amount, too many
// open payments) and the owner's own maintenance switch are not news, so they have no line here and make no alert.
const PROBLEM_LINES = {
  no_key: 'No payment gateway key is saved in Manage My Shop → Payment',
  unsupported: 'Paytm is selected in Payment, but it is not supported',
  bad_key: 'The payment gateway rejected your API key',
  unreachable: 'The payment gateway could not be reached',
  bad_reply: 'The payment gateway sent a reply that could not be read',
  busy: 'The payment gateway has too many unpaid orders for this amount',
};
// Why a waiting payment could not be confirmed, as the bot admin's alert says it.
const CHECK_LINES = {
  bad_key: 'The payment gateway rejected your API key when this payment was checked',
  bad_reply: 'The payment gateway refused the question about this payment',
  unreachable: 'The payment gateway could not be reached or did not answer when this payment was checked',
};
// Said once to the bot admin when a payment's eight minutes end without a clear answer from the gateway.
const STOPPED_LINE = `This payment could not be confirmed within ${PAY_MINUTES + LATE_MINUTES} minutes. Automatic checking has stopped and nothing will be added by itself. Check it in your gateway account; if it was paid, add the money by hand.`;
// One line in the server log per payment and reason, not one per check.
const logged = new Map();
function logOnce(id, line) {
  if (logged.get(id) === line) return;
  if (logged.size > 2000) logged.clear();
  logged.set(id, line); console.error(line);
}
// The same customer hitting the same problem again within five minutes is one alert, not one per tap.
const problemAlert = (pool, bot, user, amountPaise, problem, detail, note) => (PROBLEM_LINES[problem]
  ? queueAlert(pool, bot.id, 'pay_error', `${user.tg_user_id}:${problem}:${Math.floor(Date.now() / 300000)}`, user.tg_user_id, { amount_paise: amountPaise, problem: PROBLEM_LINES[problem], detail, note }) : 0);

/**
 * Opens one payment with the bot owner's gateway. Returns { deposit, paymentUrl, upiLink } or { problem }.
 * `note` says what the payment is for (the plan's name; empty for Add Balance); the bot admin's alerts carry it.
 * `hookBase` is this server's public address: the gateway is asked to call it the moment the payment arrives (payHook in runtime.js).
 */
export async function openDeposit(pool, fetcher, bot, user, amountPaise, note = '', hookBase = '') {
  const kind = depositGateway(bot);
  const block = paymentBlock(bot.settings ?? {}, kind);
  if (block) { await problemAlert(pool, bot, user, amountPaise, block, '', note); return { problem: block }; }
  if (!(amountPaise >= MIN_DEPOSIT_PAISE && amountPaise <= MAX_DEPOSIT_PAISE)) return { problem: 'amount' };
  const open = await pool.query("SELECT count(*) AS n FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='pending'", [bot.id, user.tg_user_id]);
  if (Number(open.rows[0].n) >= OPEN_LIMIT) return { problem: 'too_many' };
  const id = randomUUID();
  // The gateway tells payments apart by their exact amount, so it refuses a second unpaid order for the same one
  // (409). The next free amount a paisa higher is used instead, and the customer is credited what they really pay.
  const gateway = gatewayFor(kind, gatewayKey(bot.settings, kind), fetcher);
  let made; let paise = amountPaise;
  try {
    for (let tried = 1; ; tried += 1) {
      try { made = await gateway.create(paise, id, hookBase ? `${hookBase}/api/webhooks/bot-pay/${id}` : ''); break; }
      catch (error) {
        if (!(error instanceof PanelPayError) || error.code !== 'busy' || tried >= BUSY_TRIES || paise >= MAX_DEPOSIT_PAISE) throw error;
        paise += 1;
      }
    }
  } catch (error) {
    const failed = error instanceof PanelPayError ? { problem: error.code, detail: error.detail } : { problem: 'unreachable', detail: '' };
    await problemAlert(pool, bot, user, amountPaise, failed.problem, failed.detail, note);
    return failed;
  }
  // famgateway.in names the exact amount to pay itself; that amount is what gets credited.
  if (made.amountPaise) paise = made.amountPaise;
  if (!(paise >= MIN_DEPOSIT_PAISE && paise <= MAX_DEPOSIT_PAISE)) {
    const detail = 'the gateway asked for an amount this shop does not accept';
    await problemAlert(pool, bot, user, amountPaise, 'bad_reply', detail, note);
    return { problem: 'bad_reply', detail };
  }
  const minutes = Math.max(1, Math.min(PAY_MINUTES, made.minutes ?? ORDER_MINUTES));
  const deposit = (await pool.query(`INSERT INTO bot_deposits(id,bot_id,tg_user_id,amount_paise,gateway_order_id,expires_at,gateway,upi_link)
    VALUES ($1,$2,$3,$4,$5,now()+make_interval(mins => $6),$7,$8) RETURNING *`, [id, bot.id, user.tg_user_id, paise, made.orderId, minutes, kind, isUpiLink(made.upiLink) ? made.upiLink : null])).rows[0];
  await queueAlert(pool, bot.id, 'deposit', deposit.id, deposit.tg_user_id, { amount_paise: deposit.amount_paise, reference: deposit.gateway_order_id, note });
  // famgateway.in: the Pay by link button opens the gateway's own payment page, not a bare UPI link (UPI apps refuse those).
  return { deposit, paymentUrl: made.paymentUrl || made.pageUrl || '', upiLink: made.upiLink, note: made.note, minutes };
}

/**
 * Adds the money to the customer's wallet exactly once; a second confirmation changes nothing.
 * Nothing is added once the payment's eight minutes are over (the database's own clock, under the row's lock): an answer that
 * arrives after that, however slow the gateway was, is left for the owner to settle by hand. `over` is true then.
 */
export async function creditDeposit(pool, id) {
  const done = await transaction(pool, async client => {
    const d = (await client.query('SELECT *, now() > expires_at + make_interval(mins => $2) AS over FROM bot_deposits WHERE id=$1 FOR UPDATE', [id, LATE_MINUTES])).rows[0];
    if (!d || d.status === 'paid') return { credited: false, deposit: d };
    if (d.over) return { credited: false, deposit: d, over: true };
    const user = (await client.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2 FOR UPDATE', [d.bot_id, d.tg_user_id])).rows[0];
    const wallet = Math.min(WALLET_MAX, Number(user.wallet_paise) + Number(d.amount_paise));
    await client.query('UPDATE bot_users SET wallet_paise=$3 WHERE bot_id=$1 AND tg_user_id=$2', [d.bot_id, d.tg_user_id, wallet]);
    const deposit = (await client.query("UPDATE bot_deposits SET status='paid',paid_at=now(),checked_at=now() WHERE id=$1 RETURNING *", [id])).rows[0];
    return { credited: true, deposit, wallet };
  });
  if (done.credited) await queueAlert(pool, done.deposit.bot_id, 'topup', done.deposit.id, done.deposit.tg_user_id, { amount_paise: done.deposit.amount_paise, reference: done.deposit.gateway_order_id });
  return done;
}

/**
 * Asks the gateway about one payment. Returns { state: 'paid'|'pending'|'expired', credited, wallet, closed }.
 * Money is added only when the gateway reports this very order as paid with exactly this amount, and only once.
 * `closed` is true the one time a waiting payment runs out unpaid, so the customer is told exactly once.
 * An expired payment is still asked about for LATE_MINUTES: a customer who paid that QR in its last second is not left without money.
 * Owner's report (2026-12-27): a customer paid a QR and heard nothing. A payment the gateway could not confirm or deny by the
 * time its QR ran out is not closed as "unpaid" and not left silent: `stuck` is true once, so the customer is told it is
 * still being checked, the reason goes to the server log and the bot admin, and it keeps being asked about for LATE_MINUTES.
 * Owner's rule (2026-12-29): when those minutes end, every payment stops being asked about and can no longer be credited here.
 * One that never got a clear answer is closed with `unconfirmed` true (once): the customer is told to contact the shop, and the
 * bot admin is told to settle it by hand.
 * `limited` is true when the gateway asked for slower checks.
 */
export async function checkDeposit(pool, fetcher, bot, deposit) {
  if (deposit.status !== 'pending' && deposit.status !== 'expired') return { state: deposit.status, credited: false };
  const kind = deposit.gateway === 'famgateway' ? 'famgateway' : 'panelpay';
  const late = Date.now() - new Date(deposit.expires_at).getTime();
  const waiting = deposit.status === 'pending';
  const about = { amount_paise: deposit.amount_paise, reference: deposit.gateway_order_id };
  const note = deposit.plan_id ? 'Plan purchase' : '';
  const close = async () => {
    const done = await pool.query("UPDATE bot_deposits SET status='expired',checked_at=now() WHERE id=$1 AND status='pending' RETURNING id", [deposit.id]);
    if (done.rowCount) await queueAlert(pool, deposit.bot_id, 'deposit_expired', deposit.id, deposit.tg_user_id, { ...about, note });
    return { state: 'expired', credited: false, closed: done.rowCount > 0 };
  };
  // The eight minutes ended without a clear "not paid": closed without being called unpaid, and the bot admin is told once.
  const stop = async () => {
    const done = await pool.query("UPDATE bot_deposits SET status='expired',checked_at=now() WHERE id=$1 AND status='pending' RETURNING id", [deposit.id]);
    if (done.rowCount) {
      logOnce(deposit.id, `bot_deposit_check_stopped ${deposit.id} ${kind} ${deposit.gateway_order_id}`);
      await queueAlert(pool, deposit.bot_id, 'pay_error', `stopped:${deposit.id}`, deposit.tg_user_id, { ...about, problem: STOPPED_LINE, note, stopped: true });
    }
    return { state: 'expired', credited: false, unconfirmed: done.rowCount > 0 };
  };
  // A payment of the gateway that is hidden now is closed, never asked about: that gateway does not work here any more.
  if (kind !== depositGateway(bot)) return waiting ? close() : { state: 'expired', credited: false };
  // The eight minutes are over: the gateway is not asked again and nothing is added, whatever it would say now.
  if (!(late <= LATE_MS)) return waiting ? stop() : { state: 'expired', credited: false };
  const key = gatewayKey(bot.settings, kind);
  let seen = 'pending'; let why = ''; let failed = null;
  if (key) {
    const gateway = gatewayFor(kind, key, fetcher);
    try {
      const got = gateway.inspect ? await gateway.inspect(deposit.gateway_order_id, deposit.amount_paise) : { state: await gateway.check(deposit.gateway_order_id, deposit.amount_paise) };
      seen = got.state; why = got.why ?? '';
    } catch (error) { seen = 'unknown'; failed = error instanceof PanelPayError ? error : new PanelPayError('unreachable', 'the payment check failed on this server'); }
  }
  const limited = failed?.code === 'limited';
  if (failed) logOnce(deposit.id, `bot_deposit_check_unanswered ${deposit.id} ${kind} ${deposit.gateway_order_id} ${failed.code} ${failed.detail}`);
  // The gateway did not answer about a payment that is still waiting: the bot admin is told once for that payment, with the reason.
  if (failed && waiting && !limited) await queueAlert(pool, deposit.bot_id, 'pay_error', `check:${deposit.id}`, deposit.tg_user_id, { ...about, problem: CHECK_LINES[failed.code] ?? CHECK_LINES.unreachable, detail: failed.detail, note });
  // The gateway calls it paid and this server does not accept it: the reason is written down and the bot admin is told once.
  if (why) {
    logOnce(deposit.id, `bot_deposit_unmatched ${deposit.id} ${kind} ${deposit.gateway_order_id} ${why}`);
    await queueAlert(pool, deposit.bot_id, 'pay_error', `match:${deposit.id}`, deposit.tg_user_id, { ...about, problem: 'The gateway reports this payment as paid, but it could not be matched, so nothing was added. Check it in your gateway account.', detail: why, note });
  }
  if (seen === 'paid') {
    const done = await creditDeposit(pool, deposit.id);
    // The answer came after the eight minutes ended (a slow gateway): nothing was added, and it is left to the owner.
    if (done.over) return waiting ? stop() : { state: 'expired', credited: false };
    return { state: 'paid', credited: done.credited, wallet: done.wallet };
  }
  // A check that gave no clear "not paid" does not close a payment as unpaid: the customer may have paid.
  const unsure = seen === 'unknown' || Boolean(why);
  // Asking took time (a slow answer waits up to 25 seconds), so the clock is read again.
  const lateNow = Date.now() - new Date(deposit.expires_at).getTime();
  if (waiting && unsure && lateNow > LATE_MS) return stop();
  if (waiting && (seen === 'expired' || (!unsure && late > CLOSE_AFTER_MS))) return close();
  // The QR ran out and it is still not known whether it was paid: the customer is told once.
  if (waiting && unsure && late > CLOSE_AFTER_MS) {
    const told = await pool.query('UPDATE bot_deposits SET told_at=now(),checked_at=now() WHERE id=$1 AND told_at IS NULL RETURNING id', [deposit.id]);
    return { state: deposit.status, credited: false, stuck: told.rowCount > 0, limited };
  }
  await pool.query('UPDATE bot_deposits SET checked_at=now() WHERE id=$1', [deposit.id]);
  return { state: deposit.status, credited: false, limited };
}
