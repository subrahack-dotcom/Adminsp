import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { addedByHand, GATEWAY_NOTE, lockReferences } from './deposit-refs.js';
import { ApiError } from './errors.js';
import { publicSettings } from './settings.js';
import { audit, balanceAfter, idSchema, money, one, toCents } from './validation.js';
import { readFamOrder } from './famgateway.js';
import { readFetch } from './net.js';
import { systemNotice } from './notices.js';

const GATEWAY = 'https://famgateway.in';
// Paying $1 always costs this many rupees; the admin only sets how many rupees buy $1 of balance.
export const PAY_INR_PER_USD = 100;
// Offered until the admin saves an Add Funds map of their own.
export const DEFAULT_ADD_FUNDS_MAP = '1, 3, 5, 10, 20, 30, 50=0.5, 100=0.5';

/** "50=0.5" offers a $50 box with 0.5% extra balance on top; a bare "3" offers $3 with no extra. */
export function parseOffers(map) {
  return String(map ?? '').split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const [pay, bonus = '0'] = part.split('=').map(v => v.trim());
    return { payCents: Math.round(Number(pay) * 100), bonusPct: Number(bonus) };
  }).filter(o => Number.isSafeInteger(o.payCents) && o.payCents > 0 && Number.isFinite(o.bonusPct) && o.bonusPct >= 0);
}
/** What one Add Balance box costs in rupees and adds in dollars, from the admin's settings only. */
export function quote(user, settings, amount) {
  const payCents = toCents(amount);
  const offer = parseOffers(settings.add_funds_map?.trim() || DEFAULT_ADD_FUNDS_MAP).find(o => o.payCents === payCents);
  if (!offer) throw new ApiError(400, 'Choose one of the listed amounts');
  // Rupees that buy $1 of balance: at 25, the 100 rupees paid for $1 add $4.
  const rate = Number((user.tier === 'pro' ? settings.pro_inr_per_usd : null) ?? settings.inr_per_usd ?? 0);
  if (!(rate > 0)) throw new ApiError(409, 'UPI payments are not set up yet');
  const creditCents = Math.round(payCents * PAY_INR_PER_USD * (100 + offer.bonusPct) / (rate * 100));
  if (!Number.isSafeInteger(creditCents) || creditCents < 1 || creditCents > 9999999999) throw new ApiError(400, 'Amount is not available');
  return { payCents, creditCents, inr: (payCents * PAY_INR_PER_USD / 100).toFixed(2) };
}

function gatewayTime(text) {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(text ?? ''));
  const date = m ? new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`) : null;
  return date && date.getTime() > Date.now() ? date : new Date(Date.now() + 10 * 60000);
}
export function createGateway(env, fetcher) {
  const key = env.FAMGATEWAY_API_KEY;
  async function call(url, init, expiredOk = false) {
    let response;
    // A question about an order (GET) goes down the kept-open connection; creating an order never does.
    try { response = await (init.method === 'GET' ? readFetch(fetcher, url, { ...init, signal: AbortSignal.timeout(15000) }) : fetcher(url, { ...init, signal: AbortSignal.timeout(15000) })); }
    catch { throw new ApiError(502, 'The payment service could not be reached. Try again.'); }
    // The gateway answers 408 for an order whose time to pay ran out.
    if (expiredOk && response.status === 408) { const gone = new ApiError(502, 'The payment has expired.'); gone.expired = true; throw gone; }
    let body = null; try { body = await response.json(); } catch { /* handled below */ }
    if (!response.ok || !body || typeof body !== 'object') throw new ApiError(502, 'The payment service could not be reached. Try again.');
    return body;
  }
  return {
    ready: Boolean(key),
    key,
    async create(inr, webhookUrl) {
      const body = await call(`${GATEWAY}/api/create-order`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': key },
        body: JSON.stringify({ amount: Number(inr), ...(webhookUrl ? { webhook_url: webhookUrl } : {}) }) });
      const d = body.data;
      if (body.status !== 'success' || !d || !/^[A-Za-z0-9_-]{4,64}$/.test(String(d.order_id ?? '')) || !(Number(d.payable_amount ?? d.amount) > 0)) {
        throw new ApiError(502, 'The payment could not be started. Try again.');
      }
      return { orderId: String(d.order_id), payable: Number(d.payable_amount ?? d.amount).toFixed(2), upiId: String(d.upi_id ?? '').slice(0, 200),
        upiIntent: String(d.upi_intent ?? '').slice(0, 1000), expiresAt: gatewayTime(d.expires_at_ist) };
    },
    // Paid only when the gateway reports this very order as paid (readFamOrder in famgateway.js).
    async verify(orderId) {
      let body;
      try { body = await call(`${GATEWAY}/api/verify-order.php?api_key=${encodeURIComponent(key)}&order_id=${encodeURIComponent(orderId)}`, { method: 'GET', headers: { 'X-Api-Key': key } }, true); }
      catch (error) { if (error instanceof ApiError && error.expired) return { state: 'expired' }; throw error; }
      const seen = readFamOrder(body, orderId);
      // No amount in the answer is refused as "not paid yet": the wallet is only credited for the exact amount asked.
      if (seen.state === 'paid') return seen.amounts.length ? { state: 'paid', amount: seen.amounts[0] / 100, utr: seen.utr } : { state: 'pending', why: 'the gateway says paid but names no amount' };
      return { state: seen.state, ...(seen.why ? { why: seen.why } : {}) };
    },
  };
}

/** True when `amount` is a real number of rupees equal to what the order asked for. A missing or unreadable amount is never equal. */
export function amountAgrees(amount, payableInr) {
  if (amount === undefined || amount === null || (typeof amount !== 'number' && typeof amount !== 'string') || String(amount).trim() === '') return false;
  const paid = Number(amount), asked = Number(payableInr);
  return Number.isFinite(paid) && Number.isFinite(asked) && asked > 0 && Math.abs(paid - asked) <= 0.005;
}

/**
 * Credits the wallet for one gateway order exactly once; repeated confirmations change nothing.
 * Owner's rule (2026-12-21): nothing is credited without the gateway's own amount, and only when it is exactly the amount asked
 * ('unverified' = no readable amount, 'mismatch' = another amount).
 */
export async function settle(pool, { gatewayOrderId, amount, utr }) {
  return transaction(pool, async client => {
    const order = (await client.query('SELECT * FROM payment_orders WHERE gateway_order_id=$1 FOR UPDATE', [gatewayOrderId])).rows[0];
    if (!order) return { outcome: 'unknown' };
    if (order.status === 'paid') return { outcome: 'already', order };
    if (!amountAgrees(amount, order.payable_inr)) return { outcome: Number.isFinite(Number.parseFloat(String(amount ?? ''))) ? 'mismatch' : 'unverified', order };
    const names = [gatewayOrderId, ...(utr ? [utr] : [])];
    await lockReferences(client, names);
    const user = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [order.user_id]));
    // The admin may already have added this payment by hand: then only what is still missing is added.
    let byHand;
    for (const name of names) byHand ??= await addedByHand(client, user.id, name);
    const credited = Number(order.credit_cents) - Number(byHand?.credited_cents ?? 0);
    if (credited <= 0) {
      const row = one(await client.query("UPDATE payment_orders SET status='paid',utr=$2,deposit_id=$3,paid_at=now() WHERE id=$1 RETURNING *", [order.id, utr || null, byHand.id]));
      return { outcome: 'paid', order: row };
    }
    const after = balanceAfter(user.balance_cents, credited, 'credit');
    const depositId = randomUUID();
    const reference = `UPI ${utr || gatewayOrderId}`.slice(0, 100);
    await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [user.id, after]);
    await client.query(`INSERT INTO deposits(id,user_id,amount_cents,reference,note,method,status,reviewed_at,credited_cents)
      VALUES ($1,$2,$3,$4,$5,'upi','approved',now(),$6)`, [depositId, user.id, order.pay_cents, reference, `${GATEWAY_NOTE}${gatewayOrderId}`, credited]);
    await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,deposit_id,note) VALUES ($1,$2,$3,$4,$5,$6)',
      [randomUUID(), user.id, credited, after, depositId, `Deposit: ${reference}`]);
    const row = one(await client.query("UPDATE payment_orders SET status='paid',utr=$2,deposit_id=$3,paid_at=now() WHERE id=$1 RETURNING *", [order.id, utr || null, depositId]));
    await audit(client, { ip: null, admin: { username: 'gateway' } }, 'deposit_auto_approve', 'deposit', depositId, { username: user.username, amountCents: Number(order.pay_cents), creditedCents: credited });
    return { outcome: 'paid', order: row };
  });
}

// The gateway calls an order paid and this server does not accept it: the reason is in the server log, one line per order and reason.
const logged = new Map();
function logOnce(id, line) {
  if (logged.get(id) === line) return;
  if (logged.size > 2000) logged.clear();
  logged.set(id, line); console.error(line);
}

/**
 * Asks the gateway about one unpaid order and credits it when the money has arrived. Shared by the pay screen (GET /:id)
 * and the server's own timer (checkOpenPayments), so a payment is found whether or not the user kept the screen open.
 */
export async function checkOrder(pool, gateway, order) {
  await pool.query('UPDATE payment_orders SET checked_at=now() WHERE id=$1', [order.id]);
  const seen = await gateway.verify(order.gateway_order_id);
  if (seen.state === 'paid') {
    const done = await settle(pool, { gatewayOrderId: order.gateway_order_id, amount: seen.amount, utr: seen.utr });
    if (done.outcome === 'mismatch' || done.outcome === 'unverified') await amountProblem(pool, done.outcome, order.gateway_order_id, seen.amount);
    return done.order ?? order;
  }
  if (seen.why) logOnce(order.gateway_order_id, `payment_unmatched order=${order.gateway_order_id} ${seen.why}`);
  if (seen.state === 'expired' && order.status === 'pending') {
    return (await pool.query("UPDATE payment_orders SET status='expired' WHERE id=$1 AND status='pending' RETURNING *", [order.id])).rows[0] ?? order;
  }
  return order;
}

/** Money arrived but nothing was credited (another amount, or no amount named): the main admin is told once per order, so nobody's payment sits unseen. */
async function amountProblem(pool, outcome, gatewayOrderId, amount) {
  const id = String(gatewayOrderId).slice(0, 64);
  console.error(`payment_amount_${outcome} order=${id}`);
  try {
    const order = (await pool.query('SELECT o.payable_inr,u.username FROM payment_orders o JOIN users u ON u.id=o.user_id WHERE o.gateway_order_id=$1', [id])).rows[0];
    if (!order) return;
    const tag = `Order ${id}`;
    if ((await pool.query("SELECT 1 FROM notices WHERE auto AND title='Payment needs a look' AND position($1::text in body)>0 LIMIT 1", [tag])).rowCount) return;
    const paid = outcome === 'mismatch' ? `the gateway reports ₹${String(amount).slice(0, 20)}` : 'the gateway did not name the amount paid';
    await systemNotice(pool, { title: 'Payment needs a look', body: `${tag}: ${order.username} was asked to pay ₹${order.payable_inr}, but ${paid}. Nothing was added to the balance. Check it at the gateway and add the balance by hand if the money arrived.` });
  } catch (error) { console.error(`payment_alert_failed order=${id} (${error.message})`); }
}

// How long after it was opened an order is still asked about by the server's own timer (a QR lives about 10 minutes; late payers get the rest).
const WATCH_MINUTES = 45;
/**
 * The server's own round for website Add Funds: every unpaid order of the last WATCH_MINUTES is asked about without anyone
 * holding the pay screen open - also one the user cancelled or replaced, because they may have paid that QR already.
 * A waiting order is asked about every 4 seconds, a closed one every 20.
 */
export async function checkOpenPayments(pool, { fetcher = fetch, env = process.env } = {}) {
  const gateway = createGateway(env, fetcher);
  if (!gateway.ready) return 0;
  const open = (await pool.query(`SELECT * FROM payment_orders WHERE status IN ('pending','cancelled','expired') AND created_at > now() - make_interval(mins => $1)
    AND (checked_at IS NULL OR checked_at < now() - make_interval(secs => CASE WHEN status='pending' THEN 4 ELSE 20 END))
    ORDER BY checked_at NULLS FIRST LIMIT 20`, [WATCH_MINUTES])).rows;
  let credited = 0;
  for (let i = 0; i < open.length; i += 5) {
    const round = await Promise.allSettled(open.slice(i, i + 5).map(order => checkOrder(pool, gateway, order)));
    credited += round.filter(r => r.status === 'fulfilled' && r.value.status === 'paid').length;
  }
  return credited;
}

const view = (o, balance) => ({ id: o.id, status: o.status, pay_cents: String(o.pay_cents), credit_cents: String(o.credit_cents), inr: String(o.payable_inr),
  upi_id: o.upi_id, upi_intent: o.upi_intent, qr_url: `${GATEWAY}/api/qr-image.php?order_id=${encodeURIComponent(o.gateway_order_id)}`,
  expires_at: o.expires_at, ...(balance !== undefined ? { balance_cents: String(balance) } : {}) });

/** The signed-in shop user's own UPI orders. Amounts come from the admin's settings, never from the browser. */
export function paymentsRouter(pool, { fetcher = fetch, env = process.env } = {}) {
  const router = Router();
  const gateway = createGateway(env, fetcher);
  const domain = env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : null);
  const activeUser = async req => {
    const user = (await pool.query("SELECT * FROM users WHERE id=$1 AND status='active'", [req.admin.id])).rows[0];
    if (!user) throw new ApiError(401, 'Sign in required');
    return user;
  };
  router.post('/', async (req, res) => {
    const user = await activeUser(req);
    if (!user.can_add_funds) throw new ApiError(403, 'Add Funds is switched off for this account');
    // A sub-seller's money goes to their seller's gateway (sub-funds.js), never to the shop's.
    if (user.parent_id) throw new ApiError(403, 'Add funds through your seller');
    const input = z.object({ amount: money }).strict().parse(req.body);
    const q = quote(user, await publicSettings(pool), input.amount);
    if (!gateway.ready) throw new ApiError(503, 'UPI payments are not connected yet');
    const made = await gateway.create(q.inr, domain ? `${domain}/api/webhooks/famgateway` : null);
    // Only the newest order stays open; an older one that is paid late is still credited when the gateway confirms it.
    await pool.query("UPDATE payment_orders SET status='cancelled' WHERE user_id=$1 AND status='pending'", [user.id]);
    const row = one(await pool.query(`INSERT INTO payment_orders(id,user_id,pay_cents,credit_cents,payable_inr,gateway_order_id,upi_id,upi_intent,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [randomUUID(), user.id, q.payCents, q.creditCents, made.payable, made.orderId, made.upiId, made.upiIntent, made.expiresAt]));
    res.status(201).json(view(row));
  });
  router.get('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    let order = one(await pool.query('SELECT * FROM payment_orders WHERE id=$1 AND user_id=$2', [id, req.admin.id]));
    const recent = Date.now() - new Date(order.created_at).getTime() < 24 * 3600000;
    // The gateway's own rule: an order is asked about at most every 3 seconds (faster asking is answered 429), however often the pay screen asks us.
    const due = !order.checked_at || Date.now() - new Date(order.checked_at).getTime() > 3000;
    if (order.status !== 'paid' && gateway.ready && recent && due) order = await checkOrder(pool, gateway, order);
    const balance = one(await pool.query('SELECT balance_cents FROM users WHERE id=$1', [req.admin.id])).balance_cents;
    res.json(view(order, balance));
  });
  router.post('/:id/cancel', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await pool.query("UPDATE payment_orders SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status='pending'", [id, req.admin.id]);
    res.json(view(one(await pool.query('SELECT * FROM payment_orders WHERE id=$1 AND user_id=$2', [id, req.admin.id]))));
  });
  return router;
}

/** Gateway callback. Mounted before the JSON parser because the signature covers the exact bytes received. */
export function paymentWebhook(pool, env = process.env) {
  return [express.raw({ type: () => true, limit: '64kb' }), async (req, res) => {
    const key = env.FAMGATEWAY_API_KEY;
    if (!key) throw new ApiError(503, 'UPI payments are not connected yet');
    const given = String(req.get('X-FamGateway-Signature') ?? '');
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const expected = createHmac('sha256', key).update(raw).digest();
    const supplied = /^[a-f0-9]{64}$/i.test(given) ? Buffer.from(given, 'hex') : Buffer.alloc(0);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ApiError(401, 'Invalid signature');
    let event; try { event = JSON.parse(raw.toString('utf8')); } catch { throw new ApiError(400, 'Invalid JSON'); }
    if (event?.status !== 'success' || typeof event.order_id !== 'string') return res.json({ ok: true, ignored: true });
    const done = await settle(pool, { gatewayOrderId: event.order_id, amount: event.payable_amount ?? event.amount, utr: event.utr || event.transaction_id });
    // A callback without a readable amount credits nothing; the order is still credited when the gateway itself confirms the amount (GET /:id).
    if (done.outcome === 'mismatch' || done.outcome === 'unverified') await amountProblem(pool, done.outcome, event.order_id, event.payable_amount ?? event.amount);
    res.json({ ok: true, outcome: done.outcome });
  }];
}
