// Referral, Lucky Spin and Unlock Reseller for a hosted bot. Every number here is set by that bot's owner
// in Manage My Shop; rules follow the owner's demo bot (docs/handoff/demo-bot/bot-logic.ts).
import { randomBytes, randomUUID } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { queueAlert } from './alerts.js';

const WALLET_MAX = 99999999999;
const num = (value, fallback, max) => { const v = Number(value); return value !== '' && value != null && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : fallback; };

/** Today's date in IST as YYYY-MM-DD. */
export const istDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
export const progressBar = pct => { const filled = Math.max(0, Math.min(10, Math.round(pct / 10))); return '▓'.repeat(filled) + '░'.repeat(10 - filled); };

/* ───────────── referral ───────────── */

/** The commission percent a referrer earns on each purchase of the people they invited (demo default 1%). */
export const referralPct = settings => num(settings?.referral_pct, 1, 50);
export const commissionPaise = (pricePaise, pct) => Math.round(Number(pricePaise) * pct / 100);

/** Pays the buyer's referrer their commission for one order, once, straight into their wallet (owner's rule 2026-12-31).
 *  ref_balance_paise only keeps what was earned before that rule; the bot owner settles it by hand.
 *  Call inside the transaction that records the order. */
export async function payReferral(client, bot, buyerId, orderId, pricePaise) {
  const buyer = (await client.query('SELECT referred_by FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, buyerId])).rows[0];
  const amount = commissionPaise(pricePaise, referralPct(bot.settings));
  if (!buyer?.referred_by || amount <= 0) return 0;
  const added = await client.query('INSERT INTO bot_referral_earnings(bot_id,referrer_id,order_id,amount_paise) VALUES ($1,$2,$3,$4) ON CONFLICT (bot_id,order_id) DO NOTHING', [bot.id, buyer.referred_by, orderId, amount]);
  if (!added.rowCount) return 0;
  await client.query('UPDATE bot_users SET wallet_paise=LEAST($4::bigint,wallet_paise+$3) WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, buyer.referred_by, amount, WALLET_MAX]);
  await client.query('INSERT INTO bot_wallet_lines(id,bot_id,tg_user_id,delta_paise,note,created_at) VALUES ($1,$2,$3,$4,$5,now())', [randomUUID(), bot.id, buyer.referred_by, amount, 'Referral commission']);
  return amount;
}

/* ───────────── lucky spin ───────────── */

export const spinOpen = settings => settings?.spin_enabled === '1';
/** The owner's prize odds; anything not set falls back to the demo bot's odds. Balance prizes are whole rupees. */
export function parseOdds(settings) {
  const s = settings ?? {};
  return { balance_pct: num(s.spin_balance_pct, 20, 100), coupon_pct: num(s.spin_coupon_pct, 15, 100), balance_min: num(s.spin_balance_min, 1, 1000),
    balance_max: num(s.spin_balance_max, 10, 1000), coupon_min: num(s.spin_coupon_min, 5, 100), coupon_max: num(s.spin_coupon_max, 15, 100) };
}
/** roll and size are random numbers in [0, 1): roll picks the kind of prize, size its amount. */
export function pickPrize(odds, roll, size) {
  const r = roll * 100;
  const between = (min, max) => Math.round(Math.min(min, max) + size * Math.abs(max - min));
  if (r < odds.balance_pct) { const value = between(odds.balance_min, odds.balance_max); return value > 0 ? { type: 'balance', value } : { type: 'none', value: 0 }; }
  if (r < odds.balance_pct + odds.coupon_pct) { const value = Math.min(100, between(odds.coupon_min, odds.coupon_max)); return value > 0 ? { type: 'coupon', value } : { type: 'none', value: 0 }; }
  return { type: 'none', value: 0 };
}
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = len => [...randomBytes(len)].map(b => ALPHABET[b % ALPHABET.length]).join('');

/** Uses today's free spin. Returns { used: true } when it was already taken, else the prize (balance is added to the wallet here). */
export async function spinOnce(pool, bot, user, prize, day = istDate()) {
  return transaction(pool, async client => {
    const value = prize.type === 'balance' ? prize.value * 100 : prize.value;
    const first = await client.query('INSERT INTO bot_spins(bot_id,tg_user_id,spin_day,prize_type,prize_value) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [bot.id, user.tg_user_id, day, prize.type, value]);
    if (!first.rowCount) return { used: true };
    if (prize.type === 'balance') {
      const wallet = (await client.query('UPDATE bot_users SET wallet_paise=LEAST($4::bigint,wallet_paise+$3) WHERE bot_id=$1 AND tg_user_id=$2 RETURNING wallet_paise', [bot.id, user.tg_user_id, value, WALLET_MAX])).rows[0].wallet_paise;
      return { used: false, type: 'balance', paise: value, wallet };
    }
    if (prize.type === 'coupon') {
      const code = `SPIN-${randomCode(6)}`;
      await client.query('INSERT INTO bot_coupons(bot_id,code,tg_user_id,percent) VALUES ($1,$2,$3,$4)', [bot.id, code, user.tg_user_id, prize.value]);
      return { used: false, type: 'coupon', percent: prize.value, code };
    }
    return { used: false, type: 'none' };
  });
}

/* ───────────── unlock reseller ───────────── */

/** The one-time price (paise) a customer pays from their wallet to become a reseller, or 0 when the owner has not opened the program. */
export function resellerFeePaise(settings) {
  if (settings?.reseller_enabled !== '1') return 0;
  return Math.round(num(settings.reseller_upgrade_price, 0, 99999999) * 100);
}
/**
 * Takes the upgrade price from the customer's wallet and makes them a reseller, in one step so it can never charge twice.
 * Returns { ok, wallet, fee } or { problem: 'closed' | 'already' | 'short', fee, wallet }.
 */
export async function buyReseller(pool, botId, tgUserId) {
  const done = await transaction(pool, async client => {
    const bot = (await client.query('SELECT settings FROM hosted_bots WHERE id=$1', [botId])).rows[0];
    const user = (await client.query('SELECT wallet_paise,is_reseller,was_reseller FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2 FOR UPDATE', [botId, tgUserId])).rows[0];
    const fee = resellerFeePaise(bot?.settings); const wallet = Number(user?.wallet_paise ?? 0);
    if (!user || user.is_reseller) return { problem: 'already', fee, wallet };
    if (fee <= 0) return { problem: 'closed', fee, wallet };
    if (wallet < fee) return { problem: 'short', fee, wallet };
    await client.query('UPDATE bot_users SET wallet_paise=wallet_paise-$3,is_reseller=true,was_reseller=true WHERE bot_id=$1 AND tg_user_id=$2', [botId, tgUserId, fee]);
    // Kept with the customer's other purchases, so it shows in their history and in the owner's sales.
    const orderId = randomUUID();
    await client.query('INSERT INTO bot_orders(id,bot_id,tg_user_id,item,price_paise,cost_paise) VALUES ($1,$2,$3,$4,$5,0)', [orderId, botId, tgUserId, 'Reseller upgrade', fee]);
    await client.query('INSERT INTO bot_events(bot_id,line) VALUES ($1,$2)', [botId, `User ${tgUserId} unlocked reseller for ₹${(fee / 100).toFixed(2)}`]);
    return { ok: true, fee, wallet: wallet - fee, orderId, event: user.was_reseller ? 'reactivated' : 'upgraded' };
  });
  // A payment like any other: the bot admin is told, after the upgrade itself is saved.
  if (done.ok) await queueAlert(pool, botId, 'payment', done.orderId, tgUserId, { price_paise: done.fee, paid_by: 'wallet', id: done.orderId, note: 'Reseller upgrade' });
  return done;
}
