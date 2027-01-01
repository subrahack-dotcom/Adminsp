// Buying a key inside a hosted bot. Order of events, so money can never be lost or taken twice:
//  1. reserve: the customer's rupee wallet is debited and a 'pending' purchase is saved, in one committed step.
//  2. fulfil: a key the bot owner uploaded for the plan ("Your stock") is given first and nothing is ordered; otherwise the key is ordered through the account the bot's API key belongs to (shop-key.js; placeOrder: own stock or the API),
//     which debits that account's wallet at that account's price. The account is kept with the purchase (payer_id).
//  3. the purchase is completed with the key, or refunded to the customer when the owner's order was refused.
// A Guild Glory plan takes the same road with the customer's Guild ID and no key: it follows the real shop's states (pending, running,
// done, failed): done completes it, failed with the real shop's own refund gives the money back, anything unclear waits for the shop owner.
// An order the API left uncertain stays pending; reconcile() settles it when the shop owner completes or refunds it.
import { randomBytes, randomUUID } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { placeOrder, settleOrder } from '../orders.js';
import { logEvent } from '../routes/bot-shop.js';
import { publicSettings } from '../settings.js';
import { shownRefusal } from '../refusals.js';
import { SERVER_VERSION } from '../version.js';
import { upstreamCall, upstreamConfig } from '../upstream.js';
import { PENDING_REASON, queuePurchaseAlert } from './alerts.js';
import { findPlan } from './catalog.js';
import { directCall, directConfig, directOn } from './direct.js';
import { queueNotices } from './notify.js';
import { giveOwnKey, lockOwnKey, ownKeyOf } from './own-stock.js';
import { payReferral } from './rewards.js';
import { shopPayer } from './shop-key.js';

const WALLET_MAX = 99999999999;
/** The price after a coupon, never below `floor` (what the bot owner pays for the plan). */
export const couponPricePaise = (paise, percent, floor = 0) => Math.max(Math.min(Number(paise), Number(floor)), Math.round(Number(paise) * (100 - Math.max(0, Math.min(100, Number(percent)))) / 100));
/** The customer's best unused coupon; it is applied automatically to their next purchase. */
export const bestCoupon = async (db, botId, tgUserId) => (await db.query('SELECT code,percent FROM bot_coupons WHERE bot_id=$1 AND tg_user_id=$2 AND used_at IS NULL ORDER BY percent DESC,code LIMIT 1', [botId, tgUserId])).rows[0] ?? null;

/** A fresh one-time code for the Confirm & Buy button; showing a new confirmation cancels the previous one. */
export async function newBuyNonce(pool, botId, tgUserId) {
  const nonce = randomBytes(6).toString('hex');
  await pool.query('UPDATE bot_users SET buy_nonce=$3 WHERE bot_id=$1 AND tg_user_id=$2', [botId, tgUserId, nonce]);
  return nonce;
}

/**
 * Step 1. Returns { purchase, wallet } or { problem: 'stale' | 'gone' | 'stock' | 'short', price, wallet }.
 * Owner's rule (2026-12-18): a customer is never shown that something is out of stock before paying; 'stock' is the answer after they paid, and their money stays in the wallet.
 * `nonce` is the code from the Confirm button (null when the server itself buys after a UPI payment).
 * `guildId` is the Guild ID saved with a UPI payment; without it a Glory plan uses the one the customer typed for this plan ('guild' when there is none).
 */
export async function reservePurchase(pool, bot, tgUserId, planId, nonce, guildId = null) {
  const reserved = await transaction(pool, async client => {
    const user = (await client.query('SELECT * FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2 FOR UPDATE', [bot.id, tgUserId])).rows[0];
    if (!user || user.is_banned) return { problem: 'gone' };
    if (nonce !== null && (!user.buy_nonce || user.buy_nonce !== nonce)) return { problem: 'stale' };
    const found = await findPlan(client, bot, user, planId, { ended: true });
    if (!found || found.product.maintenance) return { problem: 'gone' };
    const noStock = async () => {
      await logEvent(client, bot.id, `Out of stock: user ${tgUserId} tried to buy ${found.product.name} — ${found.plan.label}. Nothing was taken from their wallet.`);
      return { problem: 'stock', price: found.plan.paise, wallet: Number(user.wallet_paise) };
    };
    const guild = !found.plan.guild ? '' : guildId ?? (user.glory_plan_id === found.plan.id ? user.glory_guild_id : '');
    if (found.plan.guild && !/^\d{1,30}$/.test(guild)) return { problem: 'guild' };
    if (!found.product.available) return noStock();
    // The bot owner's own stock: one unsold key is set aside in this same step, so the money is only taken when a key is really there.
    // "Your stock" (owner's rule 2026-12-21): a plan from the shop is served the same way first, from the keys its bot owner uploaded
    // for it; only when none is left is the key ordered from the shop. The customer sees no difference.
    const ownKey = found.plan.guild ? null : await lockOwnKey(client, bot.id, found.plan.id);
    if (found.plan.own && !ownKey) return noStock();
    // The account that will pay for a shop key: the one the plan's price came from just now.
    const payer = ownKey || found.plan.ref ? null : await shopPayer(client, bot);
    if (payer?.problem) return { problem: 'gone' };
    const coupon = await bestCoupon(client, bot.id, tgUserId);
    const price = coupon ? couponPricePaise(found.plan.paise, coupon.percent, found.plan.floor) : found.plan.paise;
    const wallet = Number(user.wallet_paise);
    if (wallet < price) return { problem: 'short', price, wallet };
    await client.query("UPDATE bot_users SET wallet_paise=$3,buy_nonce='',glory_plan_id=NULL,glory_guild_id='' WHERE bot_id=$1 AND tg_user_id=$2", [bot.id, tgUserId, wallet - price]);
    if (coupon) await client.query('UPDATE bot_coupons SET used_at=now() WHERE bot_id=$1 AND code=$2', [bot.id, coupon.code]);
    // nonce === null: the server buys right after a UPI payment made for this plan.
    const purchase = (await client.query('INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise,coupon_code,guild_id,direct_ref,paid_by,own_stock,cost_paise,payer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
      [randomUUID(), bot.id, tgUserId, found.plan.id, `${found.product.name} — ${found.plan.label}`.slice(0, 300), price, coupon?.code ?? '', guild, found.plan.ref ?? '', nonce === null ? 'upi' : 'wallet', Boolean(ownKey),
        // What this sale costs the bot owner, kept for the profit figure: nothing for a key of their own, else what this shop charges them.
        ownKey ? 0 : Number(found.plan.floor ?? 0), payer?.userId ?? null])).rows[0];
    if (ownKey) await giveOwnKey(client, ownKey.id, purchase.id);
    return { purchase, wallet: wallet - price };
  });
  if (reserved.purchase) await queuePurchaseAlert(pool, 'payment', reserved.purchase);
  return reserved;
}

const walletOf = async (db, p) => Number((await db.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [p.bot_id, p.tg_user_id])).rows[0]?.wallet_paise ?? 0);

// The bot's own running number of a delivered order (#1, #2 ...), given by the database when the sale is recorded.
const numbered = async (db, p) => (p ? { ...p, order_no: (await db.query('SELECT order_no FROM bot_orders WHERE id=$1', [p.id])).rows[0]?.order_no ?? null } : p);

/** Marks a pending purchase delivered: the sale is recorded and the buyer's referrer earns once. */
export async function completePurchase(pool, bot, id, sellerOrderId, key) {
  const done = await transaction(pool, async client => {
    const p = (await client.query('SELECT * FROM bot_purchases WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p || p.status !== 'pending') return { state: p?.status ?? 'refunded', purchase: await numbered(client, p), changed: false };
    let purchase = (await client.query("UPDATE bot_purchases SET status='completed',key_text=$2,seller_order_id=$3,settled_at=now(),served_by=$4 WHERE id=$1 RETURNING *", [id, key, sellerOrderId, SERVER_VERSION])).rows[0];
    await client.query('INSERT INTO bot_orders(id,bot_id,tg_user_id,plan_id,item,price_paise,cost_paise) VALUES ($1,$2,$3,$4,$5,$6,$7)', [p.id, p.bot_id, p.tg_user_id, p.plan_id, p.item, p.price_paise, p.cost_paise]);
    purchase = await numbered(client, purchase);
    await payReferral(client, bot, p.tg_user_id, p.id, p.price_paise);
    await logEvent(client, p.bot_id, `Sold ${p.item} to user ${p.tg_user_id} for ₹${(Number(p.price_paise) / 100).toFixed(2)}`);
    // Purchase notifications: only a purchase that delivered a key is announced (a Glory launch has no key).
    const note = key ? (await queueNotices(client, purchase)).why : 'A Guild Glory order delivers no key, so it is not announced.';
    if (note) await client.query('UPDATE bot_purchases SET notice_note=$2 WHERE id=$1', [id, note]);
    return { state: 'completed', purchase, wallet: await walletOf(client, p), changed: true };
  });
  if (done.changed) await queuePurchaseAlert(pool, 'purchase', done.purchase);
  return done;
}

/** Gives a pending purchase's money (and coupon) back to the customer, once. `said` is the supplier's exact answer, kept for the bot owner ('' = none). */
export async function refundPurchase(pool, id, reason, said = '') {
  const done = await transaction(pool, async client => {
    const p = (await client.query('SELECT * FROM bot_purchases WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p || p.status !== 'pending') return { state: p?.status ?? 'refunded', purchase: p, changed: false };
    const wallet = Number((await client.query('UPDATE bot_users SET wallet_paise=LEAST($4::bigint,wallet_paise+$3) WHERE bot_id=$1 AND tg_user_id=$2 RETURNING wallet_paise', [p.bot_id, p.tg_user_id, p.price_paise, WALLET_MAX])).rows[0]?.wallet_paise ?? 0);
    if (p.coupon_code) await client.query('UPDATE bot_coupons SET used_at=NULL WHERE bot_id=$1 AND code=$2', [p.bot_id, p.coupon_code]);
    const purchase = (await client.query("UPDATE bot_purchases SET status='refunded',settled_at=now(),supplier_message=$2 WHERE id=$1 RETURNING *", [id, String(said ?? '').slice(0, 300)])).rows[0];
    await logEvent(client, p.bot_id, `Order not delivered, ₹${(Number(p.price_paise) / 100).toFixed(2)} returned to user ${p.tg_user_id} (${p.item}): ${reason}`);
    return { state: 'refunded', purchase, wallet, changed: true };
  });
  if (done.changed) await queuePurchaseAlert(pool, 'refund', done.purchase, { reason });
  return done;
}

const sellerOrderKey = id => `bot-${id}`;
/** The account that pays this shop for a purchase; one from before migration 086 was always the bot owner's. */
const payerOf = (bot, purchase) => purchase.payer_id ?? bot.user_id;

/** A sale from the bot owner's own stock: the key set aside when the customer paid is delivered. Nothing is ordered from this shop and the owner's wallet here is not used. */
async function fulfilOwn(pool, bot, purchase) {
  const key = await ownKeyOf(pool, purchase.id);
  // The owner deleted the product in the same moment: the customer gets the money back.
  return key ? completePurchase(pool, bot, purchase.id, null, key) : refundPurchase(pool, purchase.id, 'The key is no longer in your own stock');
}

/**
 * Step 2 and 3. Returns { state: 'completed' | 'pending' | 'refunded', purchase, wallet }; a pending one also says why (`reason`).
 * Whenever the order is left waiting, the bot admin is alerted once (queueAlert keeps one alert per purchase), so nobody has to find it by chance.
 */
export async function fulfilPurchase(pool, fetcher, bot, purchase) {
  const outcome = await fulfil(pool, fetcher, bot, purchase);
  if (outcome.state === 'pending') await queuePurchaseAlert(pool, 'pending', outcome.purchase ?? purchase, { reason: outcome.reason ?? PENDING_REASON });
  return outcome;
}
async function fulfil(pool, fetcher, bot, purchase) {
  if (purchase.own_stock) return fulfilOwn(pool, bot, purchase);
  if (purchase.direct_ref) return fulfilDirect(pool, fetcher, bot, purchase);
  const seller = (await pool.query("SELECT * FROM users WHERE id=$1 AND status='active'", [payerOf(bot, purchase)])).rows[0];
  const own = payerOf(bot, purchase) === bot.user_id;
  if (!seller) return refundPurchase(pool, purchase.id, own ? 'The shop account is not active' : 'The account your API key belongs to is not active');
  if ((await publicSettings(pool)).maintenance_on) return refundPurchase(pool, purchase.id, 'The shop is under maintenance');
  let result;
  try {
    result = await placeOrder(pool, { user: seller }, { planId: purchase.plan_id, idempotency_key: sellerOrderKey(purchase.id),
      ...(purchase.guild_id ? { guild_id: purchase.guild_id } : {}) }, fetcher,
      // A purchase the customer was already refunded for must never be ordered afterwards.
      async db => { if ((await db.query('SELECT status FROM bot_purchases WHERE id=$1 FOR UPDATE', [purchase.id])).rows[0]?.status !== 'pending') throw new ApiError(409, 'This purchase is no longer waiting'); });
  } catch (error) {
    // placeOrder refuses before it takes anything from the paying wallet, so the customer simply gets their money back.
    if (error instanceof ApiError || error?.name === 'ZodError') {
      const low = error.message === 'Insufficient balance or balance limit exceeded';
      return refundPurchase(pool, purchase.id, !low ? error.message : own ? 'Your own shop wallet is too low to buy this key. Add balance to your wallet.'
        : 'The shop wallet of the account your API key belongs to is too low to buy this key. Balance has to be added to that account.');
    }
    console.error(`bot_purchase_unclear ${purchase.id} ${error.message}`);   // settled later by reconcile()
    return { state: 'pending', purchase, wallet: await walletOf(pool, purchase), reason: 'The shop gave no clear answer / manual review required' };
  }
  if (result.status === 'completed' && result.key) return completePurchase(pool, bot, purchase.id, result.order_id, result.key);
  // The shop gave the owner's money back by itself (out of stock there): the customer gets theirs back at once too.
  // The supplier's exact answer, for the bot owner's log and alert only (owner's rule 2026-12-23); the customer's message does not change.
  const said = String((await pool.query('SELECT supplier_message FROM purchase_orders WHERE id=$1', [result.order_id])).rows[0]?.supplier_message ?? '');
  if (result.status === 'refunded') return refundPurchase(pool, purchase.id, said ? `The shop answered: ${said} Nothing was taken from your shop wallet.` : 'The shop could not deliver this key right now (out of stock). Nothing was taken from your shop wallet.', said);
  await pool.query("UPDATE bot_purchases SET seller_order_id=$2,supplier_message=$3 WHERE id=$1 AND status='pending'", [purchase.id, result.order_id, said]);
  purchase = { ...purchase, supplier_message: said };
  if (said && !purchase.guild_id) await logEvent(pool, bot.id, `The shop answered for ${purchase.item} (user ${purchase.tg_user_id}): ${said} The customer's money is held; the order waits in Waiting orders.`.slice(0, 480));
  if (purchase.guild_id) {
    // The real shop may have finished the launch in its very first answer.
    const seen = await reconcilePurchase(pool, fetcher, bot, { ...purchase, seller_order_id: result.order_id });
    if (seen.changed) return seen;
  }
  return { state: 'pending', purchase, wallet: await walletOf(pool, purchase), reason: purchase.guild_id ? 'Guild Glory launch awaiting confirmation' : said ? `Shop answered: ${said}`.slice(0, 200) : 'Parent shop timeout / awaiting key delivery' };
}

const LAUNCH_RECHECK_MS = 15000;

/* ---- A bot on the real admin shop's API: the order goes straight there with the bot owner's token; the owner's wallet in this shop is not used. ---- */
const launchOf = found => ({ id: String(found.id).slice(0, 100), state: String(found.state ?? 'pending').slice(0, 30), refunded: found.refunded === true, detail: typeof found.detail === 'string' ? found.detail.slice(0, 200) : '' });
async function fulfilDirect(pool, fetcher, bot, purchase) {
  if (!directOn(bot)) return refundPurchase(pool, purchase.id, 'The real admin shop API is not connected for this bot');
  let answer;
  try {
    answer = await directCall(await directConfig(pool, bot), 'POST', '/generate', { product_id: Number(purchase.direct_ref), quantity: 1, idempotency_key: purchase.id,
      ...(purchase.guild_id ? { guild_id: purchase.guild_id } : {}) }, fetcher);
  } catch (error) {
    // No clear answer: the real shop may have made the key. Nothing is retried or refunded; the bot owner decides in Manage My Shop.
    console.error(`bot_direct_unclear ${purchase.id} ${error.message}`);
    const said = shownRefusal('', error?.said);
    if (said) await pool.query("UPDATE bot_purchases SET supplier_message=$2 WHERE id=$1 AND status='pending'", [purchase.id, said]);
    await logEvent(pool, bot.id, `The real admin shop gave no clear answer for ${purchase.item} (user ${purchase.tg_user_id})${said ? `: ${said}` : ''}. Check it in Products → Waiting orders.`.slice(0, 480));
    return { state: 'pending', purchase: { ...purchase, supplier_message: said }, wallet: await walletOf(pool, purchase), reason: said ? `Supplier answered: ${said}`.slice(0, 200) : 'Parent shop timeout / no clear answer' };
  }
  // Owner's rule (2026-12-20, widened 2026-12-23): money goes back by itself only when the real shop says out of stock, insufficient balance
  // or "Key service is temporarily unavailable" (or nothing was sent at all).
  const shown = answer.refused && !answer.unsent ? shownRefusal(answer.kind, answer.message) : '';
  if (answer.refused && (answer.unsent || answer.kind)) return refundPurchase(pool, purchase.id, `Real admin shop: ${answer.message}`, shown);
  if (answer.refused) {
    if (shown) await pool.query("UPDATE bot_purchases SET supplier_message=$2 WHERE id=$1 AND status='pending'", [purchase.id, shown]);
    purchase = { ...purchase, supplier_message: shown };
    // Any other refusal waits for the bot owner, like an unclear answer.
    await logEvent(pool, bot.id, `The real admin shop refused ${purchase.item} (user ${purchase.tg_user_id}): ${answer.message}. The customer's money is held; check it in Products → Waiting orders.`);
    return { state: 'pending', purchase, wallet: await walletOf(pool, purchase), reason: `Supplier refused: ${answer.message}` };
  }
  const data = answer.data;
  const key = !purchase.guild_id && Array.isArray(data?.keys) && typeof data.keys[0] === 'string' ? data.keys[0] : null;
  if (key) return completePurchase(pool, bot, purchase.id, null, key);
  if (purchase.guild_id && data?.launch?.id != null) {
    const launch = launchOf(data.launch);
    await pool.query("UPDATE bot_purchases SET launch=$2,checked_at=now() WHERE id=$1 AND status='pending'", [purchase.id, JSON.stringify(launch)]);
    const seen = await reconcileDirect(pool, fetcher, bot, { ...purchase, launch, checked_at: new Date() });
    if (seen.changed) return seen;
    return { state: 'pending', purchase, wallet: await walletOf(pool, purchase), reason: 'Guild Glory launch awaiting confirmation' };
  }
  await logEvent(pool, bot.id, `The real admin shop answered without a key for ${purchase.item} (user ${purchase.tg_user_id}). Check it in Products → Waiting orders.`);
  return { state: 'pending', purchase, wallet: await walletOf(pool, purchase), reason: 'Supplier answered without a key / awaiting key delivery' };
}
/** A direct order still pending. Only a Glory launch moves by itself, on the real shop's clear word; a key order waits for the bot owner. */
async function reconcileDirect(pool, fetcher, bot, purchase) {
  if (!purchase.guild_id || !purchase.launch?.id) return { state: 'pending', changed: false, purchase };
  let launch = purchase.launch; let step = null;
  const final = launch.state === 'done' || (launch.state === 'failed' && launch.refunded === true);
  if (!final) {
    if (!directOn(bot) || (purchase.checked_at && Date.now() - new Date(purchase.checked_at).getTime() < LAUNCH_RECHECK_MS)) return { state: 'pending', changed: false, purchase };
    try {
      const answer = await directCall(await directConfig(pool, bot), 'GET', `/glory?id=${encodeURIComponent(launch.id)}`, null, fetcher);
      const data = answer.data;
      const found = data?.launch ?? (Array.isArray(data?.launches) ? data.launches.find(item => String(item.id) === launch.id) : data);
      if (typeof found?.state === 'string') {
        const next = launchOf({ ...found, id: launch.id });
        if (next.state !== launch.state) step = next.state;
        launch = next;
      }
    } catch { /* asked again on the next round */ }
    await pool.query("UPDATE bot_purchases SET launch=$2,checked_at=now() WHERE id=$1 AND status='pending'", [purchase.id, JSON.stringify(launch)]);
  }
  if (launch.state === 'done' && !launch.refunded) return completePurchase(pool, bot, purchase.id, null, '');
  if (launch.state === 'failed' && launch.refunded) return refundPurchase(pool, purchase.id, 'The launch failed in the shop');
  return { state: 'pending', changed: false, step, purchase: { ...purchase, launch } };
}

/**
 * A Glory launch a bot ordered settles by itself from the real shop's states (pending, running, done, failed):
 * 'done' completes the owner's order; 'failed' with refunded: true refunds it. Anything unclear stays pending for the shop owner.
 */
/** Returns { order, step }: `step` is the launch's new state when the real shop moved it on since the last look. */
async function followLaunch(pool, fetcher, order) {
  let step = null;
  if (order.status !== 'pending' || !order.guild_id || !order.upstream_launch_id) return { order, step };
  const known = order.delivery?.launch;
  // The first answer may already be final; a final state is not asked for again.
  let launch = order.upstream_state === 'done' || (order.upstream_state === 'failed' && known?.refunded === true) ? { state: order.upstream_state, refunded: known?.refunded === true, detail: known?.detail ?? '' } : null;
  if (!launch) {
    if (Date.now() - new Date(order.updated_at).getTime() < LAUNCH_RECHECK_MS) return { order, step };   // asked a moment ago
    let state = order.upstream_state;
    try {
      const data = await upstreamCall(await upstreamConfig(pool), 'GET', `/glory?id=${encodeURIComponent(order.upstream_launch_id)}`, null, fetcher);
      const found = data?.launch ?? (Array.isArray(data?.launches) ? data.launches.find(item => String(item.id) === order.upstream_launch_id) : data);
      if (typeof found?.state === 'string') {
        launch = { state: found.state.slice(0, 30), refunded: found.refunded === true, detail: typeof found.detail === 'string' ? found.detail.slice(0, 200) : '' };
        state = launch.state;
      }
    } catch { /* asked again on the next round */ }
    await pool.query(`UPDATE purchase_orders SET upstream_state=$2,delivery=$3,updated_at=now() WHERE id=$1 AND status='pending'`,
      [order.id, state, JSON.stringify(launch ? { launch: { id: order.upstream_launch_id, state: launch.state, guild_id: order.guild_id, refunded: launch.refunded, detail: launch.detail } } : order.delivery ?? {})]);
    if (launch && launch.state !== order.upstream_state) step = launch.state;
  }
  // Money moves only on the real shop's clear word: done and not refunded completes; failed and refunded gives the money back.
  const action = launch?.state === 'done' && !launch.refunded ? 'complete' : launch?.state === 'failed' && launch.refunded ? 'refund' : null;
  if (!action) return { order, step };
  const note = action === 'complete' ? 'Completed automatically: the real shop reported the launch done' : 'Refunded automatically: the real shop reported the launch failed and refunded';
  try { return { order: await settleOrder(pool, order.id, { action, note }, null), step }; }
  catch (error) { if (!(error instanceof ApiError)) throw error; }   // settled by the owner in the same moment
  return { order: (await pool.query('SELECT * FROM purchase_orders WHERE id=$1', [order.id])).rows[0], step };
}

/** Looks again at a purchase that is still pending. `changed` is true when it was settled just now; `step` is a Glory launch's new state when it moved on without finishing. */
export async function reconcilePurchase(pool, fetcher, bot, purchase) {
  if (purchase.own_stock) return fulfilOwn(pool, bot, purchase);   // the server stopped between taking the money and giving the key
  if (purchase.direct_ref) return reconcileDirect(pool, fetcher, bot, purchase);
  let order = purchase.seller_order_id
    ? (await pool.query('SELECT * FROM purchase_orders WHERE id=$1', [purchase.seller_order_id])).rows[0]
    : (await pool.query('SELECT * FROM purchase_orders WHERE user_id=$1 AND idempotency_key=$2', [payerOf(bot, purchase), sellerOrderKey(purchase.id)])).rows[0];
  if (!order) {
    // Never reached the owner's account (the server stopped in between): after a safe wait the customer is refunded.
    if (Date.now() - new Date(purchase.created_at).getTime() < 2 * 60000) return { state: 'pending', changed: false };
    return refundPurchase(pool, purchase.id, 'The order was not placed');
  }
  let step = null;
  if (purchase.guild_id) ({ order, step } = await followLaunch(pool, fetcher, order));
  // A Glory launch has no key: it is done when the owner's order is completed.
  if (order.status === 'completed' && (order.delivery?.key || purchase.guild_id)) return completePurchase(pool, bot, purchase.id, order.id, order.delivery?.key ?? '');
  if (order.status === 'refunded') return refundPurchase(pool, purchase.id, purchase.guild_id && order.upstream_state === 'failed' ? 'The launch failed in the shop' : 'The order was refunded by the shop', purchase.guild_id ? '' : String(order.supplier_message ?? ''));
  if (!purchase.seller_order_id) await pool.query("UPDATE bot_purchases SET seller_order_id=$2 WHERE id=$1 AND status='pending'", [purchase.id, order.id]);
  return { state: 'pending', changed: false, step, purchase };
}

/** Buys a plan straight after a UPI payment for it arrived. Returns the outcome, or { state: 'kept', problem } when the money stays in the wallet. */
export async function buyAfterPayment(pool, fetcher, bot, tgUserId, planId, guildId = '') {
  const reserved = await reservePurchase(pool, bot, tgUserId, planId, null, guildId);
  if (reserved.problem) return { state: 'kept', problem: reserved.problem, wallet: reserved.wallet };
  return fulfilPurchase(pool, fetcher, bot, reserved.purchase);
}
