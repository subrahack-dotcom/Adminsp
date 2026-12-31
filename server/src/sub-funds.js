// Sub-seller money rules (owner, 2026-12-17):
// 1. A new sub-seller starts with the admin's starting balance ($10 unless the admin set another) from their seller's
//    wallet, and the seller can never take that first balance back.
// 2. A sub-seller's Add Funds is paid to their seller's own gateway account (PanelPay, or famgateway.in when the admin
//    switched it on for that seller); the balance it adds moves out of the seller's wallet.
// 3. (2026-12-18) The Add Funds boxes are exactly the shop's own (payments.js quote): paying $1 costs 100 rupees and
//    the rate decides the balance it adds - at 25, pay $1 and get $4.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { createFamGateway } from './famgateway.js';
import { createPanelPay, PanelPayError } from './panelpay.js';
import { DEFAULT_ADD_FUNDS_MAP, PAY_INR_PER_USD, quote } from './payments.js';
import { publicSettings } from './settings.js';
import { audit, idSchema, money, one } from './validation.js';

export const DEFAULT_SUB_START_CENTS = 1000;
/** What a new sub-seller starts with: the admin's "Sub-seller starting balance" setting, or $10 while the admin has not set one. */
export function subStartCents(settings) {
  const set = settings?.subseller_start_balance;
  return set === null || set === undefined ? DEFAULT_SUB_START_CENTS : Math.max(0, Math.round(Number(set) * 100) || 0);
}
/** The most a seller may take back: everything above the sub-seller's first balance. */
export const takeBackLimit = sub => Math.max(0, Number(sub.balance_cents) - Number(sub.locked_start_cents ?? 0));

const MAX_RATE = 100000;
const BUSY_TRIES = 15;
const ORDER_MINUTES = 15;
const KEY_OF = { panelpay: 'panelpay_api_key', famgateway: 'famgateway_api_key' };

/** The gateway a seller's sub-sellers pay through: famgateway.in while the admin's switch is on for that seller, else PanelPay. */
export const subGateway = seller => (seller?.sub_famgateway ? 'famgateway' : 'panelpay');
const hiddenSubKey = seller => KEY_OF[subGateway(seller) === 'famgateway' ? 'panelpay' : 'famgateway'];
/**
 * Owner's rule (2026-12-18): the hidden gateway does not work and nothing of it stays saved. Run inside the admin's
 * switch transaction: erases the hidden gateway's key and closes its unpaid payments ('held' ones are already paid and stay).
 */
export async function dropHiddenSubGateway(client, seller) {
  await client.query('UPDATE users SET sub_payment=sub_payment - $2::text WHERE id=$1', [seller.id, hiddenSubKey(seller)]);
  await client.query("UPDATE sub_deposits SET status='cancelled',checked_at=now() WHERE parent_id=$1 AND status='pending' AND gateway<>$2", [seller.id, subGateway(seller)]);
}
/**
 * Same rule for the own-rate access: once the admin takes it away, the seller's typed rate is erased, so giving the
 * access again never brings an old rate back. Run inside the admin's switch transaction.
 */
export async function dropOwnSubRate(client, sellerId) {
  await client.query("UPDATE users SET sub_payment=sub_payment - 'inr_per_usd' WHERE id=$1", [sellerId]);
}
const saved = seller => (seller?.sub_payment && typeof seller.sub_payment === 'object' ? seller.sub_payment : {});
const mask = value => (value ? '••••••••' + String(value).slice(-4) : '');
const validRate = value => { const rate = Number(value); return rate > 0 && rate <= MAX_RATE ? rate : 0; };
/** The seller's own typed rate; it counts only while the admin's "own rate" switch is on for that seller. */
export const ownSubRate = seller => (seller?.sub_own_rate ? validRate(saved(seller).inr_per_usd) : 0);
/**
 * Rupees a sub-seller pays for $1 of balance. Owner's rule (2026-12-18): the admin's own "rupees for $1 of balance"
 * setting, unless the admin gave this seller the own-rate access and the seller typed a rate. 0 = no rate anywhere.
 */
export const subRate = (seller, settings) => ownSubRate(seller) || validRate(settings?.inr_per_usd);
/** True once the seller has saved the key of the gateway in use and there is a rate to charge. */
export const subPaymentReady = (seller, settings) => Boolean(saved(seller)[KEY_OF[subGateway(seller)]] && subRate(seller, settings));

/** What the seller's Payment box may save. Only the gateway in use has a key box; a masked hint means "unchanged". */
export function cleanSubPayment(seller, input) {
  const { apiKey, rate } = z.object({ apiKey: z.string().max(300), rate: z.string().max(12).optional() }).strict().parse(input);
  const next = { ...saved(seller) };
  const key = apiKey.trim();
  if (!key.includes('•')) next[KEY_OF[subGateway(seller)]] = key;
  delete next[hiddenSubKey(seller)];
  // Without the admin's own-rate access the rate box is hidden: a rate is refused and the saved one is left alone.
  if (!seller?.sub_own_rate) {
    if (rate !== undefined && rate.trim() !== '') throw new ApiError(403, 'The rate is set by the admin for your account');
    return next;
  }
  const text = (rate ?? '').trim();
  if (text === '') delete next.inr_per_usd;
  else {
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(text) || !(Number(text) > 0)) throw new ApiError(400, 'Enter the rupees for $1 as a number, like 90');
    if (Number(text) > MAX_RATE) throw new ApiError(400, `That rate is too big (most ${MAX_RATE})`);
    next.inr_per_usd = Number(text);
  }
  return next;
}
const settingsView = (seller, settings) => ({ gateway: subGateway(seller), api_key: mask(saved(seller)[KEY_OF[subGateway(seller)]]),
  own_rate: Boolean(seller.sub_own_rate), rate: ownSubRate(seller) ? String(ownSubRate(seller)) : '',
  rate_in_use: subRate(seller, settings), admin_rate: validRate(settings?.inr_per_usd), ready: subPaymentReady(seller, settings) });

/** What one Add Funds box costs and adds for this seller's sub-sellers: the shop's own boxes, at the rate in use for the seller. */
export const subQuote = (seller, settings, amount) => quote({}, { ...settings, inr_per_usd: subRate(seller, settings) }, amount);
const gatewayFor = (kind, key, fetcher) => (kind === 'famgateway' ? createFamGateway(key, fetcher) : createPanelPay(key, fetcher));
const upiId = link => { try { return new URLSearchParams(String(link).split('?')[1] ?? '').get('pa') ?? ''; } catch { return ''; } };

async function view(o, balance) {
  let qr = '';
  if (o.upi_link && ['pending', 'cancelled'].includes(o.status)) { try { qr = await QRCode.toDataURL(o.upi_link, { width: 520, margin: 2, errorCorrectionLevel: 'M' }); } catch { qr = ''; } }
  return { id: o.id, status: o.status, pay_cents: String(Math.round(Number(o.amount_paise) / PAY_INR_PER_USD)), credit_cents: String(o.credit_cents), inr: (Number(o.amount_paise) / 100).toFixed(2),
    upi_id: upiId(o.upi_link).slice(0, 200), upi_intent: o.upi_link, qr_url: qr, pay_url: o.payment_url, expires_at: o.expires_at,
    ...(balance !== undefined ? { balance_cents: String(balance) } : {}) };
}

/**
 * Moves a paid deposit's balance from the seller's wallet to the sub-seller's, exactly once.
 * The customer's money already reached the seller, so when the seller's wallet cannot cover it the deposit is
 * kept as 'held' and tried again later instead of being lost.
 */
export async function settleSubDeposit(pool, id) {
  return transaction(pool, async client => {
    const d = (await client.query('SELECT * FROM sub_deposits WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!d) return { outcome: 'unknown' };
    if (d.status === 'paid') return { outcome: 'already', deposit: d };
    // Lock order is always sub-seller, then parent, matching purchases and balance moves.
    const sub = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [d.user_id]));
    const parent = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [d.parent_id]));
    const credit = Number(d.credit_cents);
    const mine = Number(parent.balance_cents) - credit; const theirs = Number(sub.balance_cents) + credit;
    if (mine < 0 || !Number.isSafeInteger(theirs) || theirs > 9999999999) {
      const held = (await client.query("UPDATE sub_deposits SET status='held',paid_at=COALESCE(paid_at,now()),checked_at=now() WHERE id=$1 RETURNING *", [id])).rows[0];
      return { outcome: 'held', deposit: held };
    }
    await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [parent.id, mine]);
    await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [sub.id, theirs]);
    const note = (userId, delta, after, text) => client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), userId, delta, after, text]);
    await note(parent.id, -credit, mine, `Sub-seller deposit: ${sub.username}`);
    await note(sub.id, credit, theirs, 'Deposit through your seller');
    const deposit = (await client.query("UPDATE sub_deposits SET status='paid',paid_at=COALESCE(paid_at,now()),checked_at=now() WHERE id=$1 RETURNING *", [id])).rows[0];
    await audit(client, { ip: null, admin: { username: 'gateway' } }, 'sub_deposit_paid', 'user', sub.id, { username: sub.username, seller: parent.username, creditedCents: credit, paise: Number(d.amount_paise) });
    return { outcome: 'paid', deposit };
  });
}
/** Tries again every paid deposit that was waiting for this seller's wallet. */
export async function settleHeld(pool, parentId) {
  const held = await pool.query("SELECT id FROM sub_deposits WHERE parent_id=$1 AND status='held' ORDER BY created_at LIMIT 20", [parentId]);
  for (const row of held.rows) { const done = await settleSubDeposit(pool, row.id); if (done.outcome === 'held') break; }
}

/** The seller's side: their gateway key and rate for sub-sellers, and the payments made through it. Mounted under /sub-sellers. */
export function subPaymentSettingsRoutes(router, pool) {
  const mine = async req => one(await pool.query('SELECT * FROM users WHERE id=$1', [req.me.id]));
  const answer = async req => {
    await settleHeld(pool, req.me.id);
    const rows = await pool.query(`SELECT d.id,d.credit_cents,d.amount_paise,d.status,d.created_at,u.username FROM sub_deposits d JOIN users u ON u.id=d.user_id
      WHERE d.parent_id=$1 AND d.status IN ('paid','held') ORDER BY d.created_at DESC,d.id LIMIT 20`, [req.me.id]);
    const me = await mine(req);
    return { ...settingsView(me, await publicSettings(pool)), balance_cents: String(me.balance_cents),
      payments: rows.rows.map(r => ({ id: r.id, username: r.username, credit_cents: String(r.credit_cents), inr: (Number(r.amount_paise) / 100).toFixed(2), status: r.status, created_at: r.created_at })) };
  };
  router.get('/payment', async (req, res) => res.json(await answer(req)));
  router.put('/payment', async (req, res) => {
    await transaction(pool, async client => {
      const me = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.me.id]));
      await client.query('UPDATE users SET sub_payment=$2,updated_at=now() WHERE id=$1', [me.id, JSON.stringify(cleanSubPayment(me, req.body))]);
      await audit(client, req, 'sub_payment_settings', 'user', me.id, { gateway: subGateway(me) });
    });
    res.json(await answer(req));
  });
}

const PROBLEM = {
  bad_key: [409, 'Your seller\'s payment details are not working. Ask your seller to check them.'],
  unreachable: [502, 'The payment service could not be reached. Try again.'],
};

/** The sub-seller's side: open a payment at their seller's gateway and watch it. Mounted at /api/me/sub-payments. */
export function subPaymentsRouter(pool, { fetcher = fetch } = {}) {
  const router = Router();
  const family = async req => {
    const user = (await pool.query("SELECT * FROM users WHERE id=$1 AND status='active'", [req.admin.id])).rows[0];
    if (!user) throw new ApiError(401, 'Sign in required');
    if (!user.parent_id) throw new ApiError(403, 'This is only for sub-sellers');
    return { user, parent: one(await pool.query('SELECT * FROM users WHERE id=$1', [user.parent_id])) };
  };
  // What the Add Funds page needs: whether the seller is ready, and the rupees for $1.
  router.get('/', async (req, res) => {
    const { user, parent } = await family(req);
    // A payment made after the pay screen was closed is still found here, the next time the page opens.
    const open = await pool.query(`SELECT * FROM sub_deposits WHERE user_id=$1 AND status<>'paid' AND created_at>now()-interval '24 hours' ORDER BY created_at DESC LIMIT 3`, [user.id]);
    for (const order of open.rows) { try { await refresh(order); } catch { /* looked at again next time */ } }
    const settings = await publicSettings(pool);
    res.json({ allowed: Boolean(user.can_add_funds), ready: subPaymentReady(parent, settings) && parent.status === 'active', rate: subRate(parent, settings),
      add_funds_map: settings.add_funds_map?.trim() || DEFAULT_ADD_FUNDS_MAP });
  });
  router.post('/', async (req, res) => {
    const { user, parent } = await family(req);
    if (!user.can_add_funds) throw new ApiError(403, 'Add Funds is switched off for this account');
    const input = z.object({ amount: money }).strict().parse(req.body);
    const settings = await publicSettings(pool);
    if (parent.status !== 'active' || !subPaymentReady(parent, settings)) throw new ApiError(409, 'Your seller has not set up payments yet. Ask your seller.');
    // The amount is what is paid ($1 = 100 rupees); the balance it adds comes from the rate, never from the browser.
    const q = subQuote(parent, settings, input.amount);
    const credit = q.creditCents;
    // Refused before any money is paid: the balance comes out of the seller's wallet.
    if (Number(parent.balance_cents) < credit) throw new ApiError(409, 'Your seller cannot add this amount right now. Choose a smaller amount or ask your seller.');
    const kind = subGateway(parent);
    const gateway = gatewayFor(kind, saved(parent)[KEY_OF[kind]], fetcher);
    const id = randomUUID();
    let paise = q.payCents * PAY_INR_PER_USD; let made;
    if (paise < 100) throw new ApiError(400, 'This amount is too small to pay');
    try {
      // PanelPay refuses a second unpaid order for the same amount (busy): the next free paisa is used instead.
      for (let tried = 1; ; tried += 1) {
        try { made = await gateway.create(paise, id); break; }
        catch (error) { if (!(error instanceof PanelPayError) || error.code !== 'busy' || tried >= BUSY_TRIES) throw error; paise += 1; }
      }
    } catch (error) {
      if (!(error instanceof PanelPayError)) throw error;
      const [status, message] = PROBLEM[error.code] ?? [502, 'The payment could not be started. Try again.'];
      throw new ApiError(status, message);
    }
    // famgateway.in names the exact rupees to pay itself.
    if (made.amountPaise) paise = made.amountPaise;
    // Only the newest order stays open; an older one that is paid late is still credited when it is checked.
    await pool.query("UPDATE sub_deposits SET status='cancelled' WHERE user_id=$1 AND status='pending'", [user.id]);
    const row = one(await pool.query(`INSERT INTO sub_deposits(id,user_id,parent_id,credit_cents,amount_paise,gateway,gateway_order_id,upi_link,payment_url,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+make_interval(mins => $10)) RETURNING *`,
      [id, user.id, parent.id, credit, paise, kind, made.orderId, made.upiLink ?? '', made.paymentUrl ?? '', made.minutes ?? ORDER_MINUTES]));
    res.status(201).json(await view(row));
  });
  const refresh = order => refreshSubDeposit(pool, fetcher, order);
  router.get('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const order = await refresh(one(await pool.query('SELECT * FROM sub_deposits WHERE id=$1 AND user_id=$2', [id, req.admin.id])));
    const balance = one(await pool.query('SELECT balance_cents FROM users WHERE id=$1', [req.admin.id])).balance_cents;
    res.json(await view(order, balance));
  });
  router.post('/:id/cancel', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await pool.query("UPDATE sub_deposits SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status='pending'", [id, req.admin.id]);
    res.json(await view(one(await pool.query('SELECT * FROM sub_deposits WHERE id=$1 AND user_id=$2', [id, req.admin.id]))));
  });
  return router;
}

// Asks the gateway about one unpaid order and settles it when the money has arrived.
export async function refreshSubDeposit(pool, fetcher, order) {
  if (order.status === 'held') return (await settleSubDeposit(pool, order.id)).deposit ?? order;
  const recent = Date.now() - new Date(order.created_at).getTime() < 24 * 3600000;
  const due = !order.checked_at || Date.now() - new Date(order.checked_at).getTime() > 3000;
  if (order.status === 'paid' || !recent || !due) return order;
  await pool.query('UPDATE sub_deposits SET checked_at=now() WHERE id=$1', [order.id]);
  const parent = one(await pool.query('SELECT * FROM users WHERE id=$1', [order.parent_id]));
  // A payment of the gateway that is hidden now is closed, never asked about: that gateway does not work here any more.
  if (order.gateway !== subGateway(parent)) {
    return (await pool.query("UPDATE sub_deposits SET status='cancelled' WHERE id=$1 AND status IN ('pending','cancelled','expired') RETURNING *", [order.id])).rows[0] ?? order;
  }
  const key = saved(parent)[KEY_OF[order.gateway]];
  let seen = 'unknown';
  if (key) {
    const gateway = gatewayFor(order.gateway, key, fetcher);
    try {
      const got = gateway.inspect ? await gateway.inspect(order.gateway_order_id, order.amount_paise) : { state: await gateway.check(order.gateway_order_id, order.amount_paise) };
      seen = got.state;
      // The gateway calls it paid and this server does not accept it: the reason is written down, and the payment is not closed as unpaid.
      if (got.why) { seen = 'unknown'; console.error(`sub_deposit_unmatched ${order.id} ${order.gateway_order_id} ${got.why}`); }
    } catch (error) { seen = 'unknown'; console.error(`sub_deposit_check_unanswered ${order.id} ${order.gateway_order_id} ${error?.code ?? ''} ${error?.detail ?? ''}`); }
  }
  if (seen === 'paid') return (await settleSubDeposit(pool, order.id)).deposit ?? order;
  // An unanswered check never closes a payment: the sub-seller may have paid.
  const late = Date.now() - new Date(order.expires_at).getTime();
  if (order.status === 'pending' && (seen === 'expired' || (seen === 'pending' && late > 3 * 60000))) {
    return (await pool.query("UPDATE sub_deposits SET status='expired' WHERE id=$1 AND status='pending' RETURNING *", [order.id])).rows[0] ?? order;
  }
  return order;
}

/**
 * The server's own round for sub-seller payments: every unpaid one of the last 45 minutes is asked about without the
 * sub-seller holding the pay screen open (waiting ones every 4 seconds, closed ones every 20).
 */
export async function checkOpenSubDeposits(pool, { fetcher = fetch } = {}) {
  const open = (await pool.query(`SELECT * FROM sub_deposits WHERE status IN ('pending','cancelled','expired') AND created_at > now() - interval '45 minutes'
    AND (checked_at IS NULL OR checked_at < now() - make_interval(secs => CASE WHEN status='pending' THEN 4 ELSE 20 END))
    ORDER BY checked_at NULLS FIRST LIMIT 20`)).rows;
  let credited = 0;
  // Already paid, but the seller's wallet was too low then: added as soon as it can cover it, without anyone opening a page.
  const held = (await pool.query(`SELECT d.id FROM sub_deposits d JOIN users p ON p.id=d.parent_id WHERE d.status='held' AND p.balance_cents>=d.credit_cents ORDER BY d.created_at,d.id LIMIT 20`)).rows;
  for (const row of held) {
    try { if ((await settleSubDeposit(pool, row.id)).outcome === 'paid') credited += 1; } catch (error) { console.error(`sub_deposit_held_failed ${row.id} ${error.message}`); }
  }
  for (let i = 0; i < open.length; i += 5) {
    const round = await Promise.allSettled(open.slice(i, i + 5).map(order => refreshSubDeposit(pool, fetcher, order)));
    credited += round.filter(r => r.status === 'fulfilled' && r.value.status === 'paid').length;
  }
  return credited;
}
