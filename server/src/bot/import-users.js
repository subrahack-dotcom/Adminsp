// Brings the customers of a seller's older, separately built Telegram bot into one hosted bot, with their orders, keys and payment history.
// The old database is only ever read. A customer the hosted bot already knows is left exactly as they are,
// so running an import twice can never add a balance twice.
import { createHash } from 'node:crypto';
import pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { describeDbError } from '../db/pool.js';

const MAX_PAISE = 99999999999, MAX_USERS = 50000, MAX_HISTORY = 200000, NO_PLAN = '00000000-0000-0000-0000-000000000000';
export const oldDatabaseUrl = z.string().trim().max(2000).regex(/^postgres(ql)?:\/\/\S+$/, 'Paste the PostgreSQL address of the old bot, starting with postgres://');

const tgId = value => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };

// One row of the old bot's `users` table as a hosted-bot customer, or null when the row has no usable Telegram ID.
// The old bot keeps the real balance in rupees in `wallet_balance`; its `wallet_paise` column is a leftover it never updates,
// so it is used only when `wallet_balance` does not exist at all. A balance that cannot be trusted comes in as 0 and is reported.
export function mapOldUser(row) {
  const id = tgId(row.user_id) ?? tgId(row.telegram_id);
  if (!id) return null;
  // A bot that keeps its data in a file names these columns `balance`, `first_name` and `joined_date`, and writes yes/no as 1/0.
  const money = row.wallet_balance ?? row.balance, on = value => value === true || value === 1 || value === '1';
  const raw = money != null ? Math.round(Number(money) * 100) : Number(row.wallet_paise ?? 0);
  const trusted = Number.isSafeInteger(raw) && raw >= 0 && raw <= MAX_PAISE;
  const referrer = tgId(row.referred_by), created = new Date(row.created_at ?? row.joined_date ?? NaN);
  return { tg_user_id: id, name: String(row.full_name ?? row.first_name ?? '').slice(0, 200), username: String(row.username ?? '').replace(/^@/, '').slice(0, 64),
    phone: String(row.phone ?? '').replace(/[^\d+]/g, '').slice(0, 30), wallet_paise: trusted ? raw : 0, balance_unclear: !trusted, is_reseller: on(row.is_reseller), is_banned: on(row.is_banned),
    created_at: Number.isNaN(created.getTime()) ? new Date() : created, referred_by: referrer && referrer !== id ? referrer : null };
}

// Reads the old bot's users, delivered orders and wallet payments inside one read-only transaction.
// Only `users` must exist; an old bot without an `orders` or `transactions` table simply has no history to bring.
export async function readOldBot(url) {
  let client, last;
  for (const ssl of [{ rejectUnauthorized: false }, false]) {
    const attempt = new pg.Client({ connectionString: url, ssl, connectionTimeoutMillis: 8000, statement_timeout: 20000, application_name: 'adminshops-import' });
    try { await attempt.connect(); client = attempt; break; } catch (error) { last = error; await attempt.end().catch(() => {}); }
  }
  if (!client) throw new ApiError(502, 'Could not connect to the old bot database. Check the address and try again. Nothing was changed.', `Old database: ${describeDbError(last)}`);
  const all = async (table, max, what) => {
    const rows = (await client.query(`SELECT * FROM ${table} LIMIT ${max + 1}`)).rows;
    if (rows.length > max) throw new ApiError(400, `The old bot has more than ${max} ${what}. Nothing was changed.`);
    return rows;
  };
  try {
    await client.query('BEGIN READ ONLY');
    const has = (await client.query("SELECT to_regclass('public.orders') IS NOT NULL AS orders, to_regclass('public.transactions') IS NOT NULL AS payments, to_regclass('public.products') IS NOT NULL AS products, to_regclass('public.wallet_transactions') IS NOT NULL AS wallet, to_regclass('public.admin_logs') IS NOT NULL AS log")).rows[0];
    const orders = has.orders ? await all('orders', MAX_HISTORY, 'orders') : [];
    // Some old bots keep only the product's number on an order; its name is then looked up in their `products` table.
    if (has.products && orders.some(o => o.product_name == null && o.product_id != null)) {
      const names = new Map((await client.query(`SELECT * FROM products LIMIT ${MAX_HISTORY}`)).rows.map(p => [String(p.id), p.panel_name ?? p.name]));
      for (const o of orders) if (o.product_name == null) o.product_name = names.get(String(o.product_id)) ?? null;
    }
    return { users: await all('users', MAX_USERS, 'users'), orders, payments: has.payments ? await all('transactions', MAX_HISTORY, 'payments') : [],
      wallet: has.wallet ? await all('wallet_transactions', MAX_HISTORY, 'wallet lines') : [],
      log: has.log ? await all('admin_logs', MAX_HISTORY, 'admin log lines') : [] };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'Could not read the old bot. Nothing was changed.', `Old database: ${describeDbError(error)}`);
  } finally { await client.end().catch(() => {}); }
}

// Adds the old bot's customers to one hosted bot, inside the caller's transaction.
export async function importUsers(client, botId, rows) {
  const users = new Map();
  let skipped = 0;
  for (const row of rows) { const user = mapOldUser(row); if (user) users.set(user.tg_user_id, user); else skipped += 1; }
  const list = [...users.values()], col = key => list.map(user => user[key]);
  const added = list.length ? (await client.query(`INSERT INTO bot_users(bot_id,tg_user_id,name,username,wallet_paise,is_reseller,is_banned,created_at,referred_by,phone)
    SELECT $1,* FROM unnest($2::bigint[],$3::text[],$4::text[],$5::bigint[],$6::boolean[],$7::boolean[],$8::timestamptz[],$9::bigint[],$10::text[])
    ON CONFLICT (bot_id,tg_user_id) DO NOTHING RETURNING tg_user_id,wallet_paise`,
    [botId, col('tg_user_id'), col('name'), col('username'), col('wallet_paise'), col('is_reseller'), col('is_banned'), col('created_at'), col('referred_by'), col('phone')])).rows : [];
  // A customer this bot already had gets only the phone number they have not given here yet and the old bot's reseller mark;
  // nothing about their money changes.
  if (list.length) await client.query(`UPDATE bot_users u SET phone=CASE WHEN u.phone='' THEN o.phone ELSE u.phone END,is_reseller=u.is_reseller OR o.reseller
    FROM unnest($2::bigint[],$3::text[],$4::boolean[]) AS o(tg,phone,reseller)
    WHERE u.bot_id=$1 AND u.tg_user_id=o.tg AND ((u.phone='' AND o.phone<>'') OR (o.reseller AND NOT u.is_reseller))`, [botId, col('tg_user_id'), col('phone'), col('is_reseller')]);
  const empty = new Set(list.length ? (await client.query('SELECT tg_user_id FROM bot_users WHERE bot_id=$1 AND tg_user_id=ANY($2::bigint[]) AND wallet_paise=0', [botId, col('tg_user_id')])).rows.map(row => Number(row.tg_user_id)) : []);
  const unclear = list.filter(user => user.balance_unclear).map(user => String(user.tg_user_id));
  // Customers this bot already had keep what they have here; the ones with an empty wallet here who still held money in the old bot are named, so the admin can add it by hand.
  const fresh = new Set(added.map(row => Number(row.tg_user_id)));
  const kept = list.filter(user => !fresh.has(user.tg_user_id) && empty.has(user.tg_user_id) && user.wallet_paise > 0).map(user => ({ id: String(user.tg_user_id), paise: String(user.wallet_paise) }));
  return { found: rows.length, added: added.length, already: list.length - added.length, skipped, kept_balance: kept.slice(0, 50), kept_balance_count: kept.length,
    balance_paise: String(added.reduce((sum, row) => sum + Number(row.wallet_paise), 0)), unclear: unclear.slice(0, 50), unclear_count: unclear.length };
}

const paise = value => { const n = Math.round(Number(value) * 100); return Number.isSafeInteger(n) && n >= 0 && n <= MAX_PAISE ? n : null; };
// Old bots keep dates as timestamps, as text or as seconds since 1970; anything unreadable becomes "now".
const when = (...values) => {
  for (const value of values) {
    if (value == null || value === '') continue;
    const n = Number(value), date = typeof value !== 'object' && Number.isFinite(n) && n > 0 ? new Date(n < 1e11 ? n * 1000 : n) : new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return new Date();
};
// The same old row always gets the same id here, so a second run finds it already saved and adds nothing.
const stableId = (...parts) => { const h = createHash('sha256').update(parts.join(':')).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// Some old bots keep a wallet top-up as an order whose payment method says so; it is a payment, never a purchase.
const isTopUp = row => /top.?up/i.test(String(row.payment_method ?? ''));

// An order the customer never paid for (expired, still pending, failed, cancelled).
const isUnpaid = row => /expire|pending|unpaid|fail|cancel|creat/.test(String(row.status ?? '').toLowerCase());

// Everything else the old bot kept on an order that a hosted bot has no column of its own for, so nothing about a customer's
// order is lost. Product and plan numbers are left out on purpose: nothing about the old bot's products comes over.
export function oldDetails(row) {
  const out = {}, text = (key, value) => { const v = String(value ?? '').trim().slice(0, 200); if (v) out[key] = v; };
  const date = (key, value) => { if (value == null || value === '') return; const d = when(value); out[key] = d.toISOString(); };
  text('gateway_ref', row.famgateway_order_id ?? row.gateway_order_id); text('request_token', row.request_token); text('adminshops_ref', row.adminshops_request_key);
  text('status', row.status); text('payment_method', row.payment_method); text('duration', row.duration);
  text('source', row.source); text('supplier_ref', row.api_order_id);
  if (Number(row.quantity) > 1) out.quantity = Number(row.quantity);
  date('created_at', row.created_at); date('paid_at', row.paid_at); date('expires_at', row.expires_at);
  return out;
}

// What the old bot's admin did to one customer by hand. Lines about products, stock and broadcasts are not brought.
// The second half are the lines a file-based old bot keeps about a customer's account (never its page views).
const USER_ACTIONS = /^(WALLET_(CREDIT|DEBIT)|RESELLER_TOGGLE|ADMINSHOPS_(REFUND|MANUAL_DELIVERY)|USER_\w+|BAN\w*|UNBAN\w*|UPGRADED_RESELLER|PERSONAL_DISCOUNT_SET|PROMO_REDEEMED|DEPOSIT_SUCCESS|MANUAL_\w+|REFERRAL_JOINED)$/;
// `owners` maps an old order number to its customer, for lines that name only the order.
export function mapOldAdminLog(row, owners = new Map()) {
  const key = String(row.id ?? '').trim(), action = String(row.action ?? '').trim().toUpperCase(), details = String(row.details ?? '').trim();
  if (!key || !USER_ACTIONS.test(action)) return null;
  const named = /(?:^|[\s,])user[= ](\d+)/.exec(details) ?? /^(\d+)\s*=/.exec(details);
  return { key, tg_user_id: (named ? tgId(named[1]) : null) ?? owners.get(details) ?? tgId(row.user_id), admin_id: tgId(row.admin_id), action: action.slice(0, 80), details: details.slice(0, 500),
    created_at: when(row.created_at, row.timestamp) };
}

// One row of the old bot's `orders` table as a purchase the customer paid for, or null when it was never paid.
// It is 'completed' when it carries a key or its status says delivered, and 'refunded' when the old bot gave the money back
// (that money is already in the old wallet balance, so a refunded order is history only).
export function mapOldOrder(row) {
  const id = tgId(row.user_id) ?? tgId(row.telegram_id), ref = String(row.id ?? row.order_id ?? '').trim(), status = String(row.status ?? '').toLowerCase();
  const key = String(row.key_text || row.delivered_key || '').trim();
  if (!id || !ref || isTopUp(row) || isUnpaid(row)) return null;
  const refunded = /refund/.test(status);
  if (!refunded && !key && !/deliver|complet|success|paid|done/.test(status)) return null;
  const name = String(row.product_name ?? '').trim(), duration = String(row.duration ?? '').trim();
  const many = Number(row.quantity) > 1 ? ` x${Number(row.quantity)}` : '';
  const item = `${duration && !name.toLowerCase().includes(duration.toLowerCase()) ? `${name} - ${duration}` : name}`.trim().slice(0, 290) + many || 'Old order';
  return { ref, tg_user_id: id, item, price_paise: paise(row.amount_inr ?? row.price_paid ?? 0) ?? 0, key_text: refunded ? '' : key, status: refunded ? 'refunded' : 'completed',
    paid_by: /wallet/i.test(String(row.payment_method ?? 'wallet')) ? 'wallet' : 'upi', note: String(row.adminshops_note ?? row.note ?? '').trim().slice(0, 300),
    created_at: when(row.created_at, row.paid_at, row.purchase_date), settled_at: when(row.paid_at, row.created_at, row.purchase_date), details: oldDetails(row) };
}

// One row of the old bot's `transactions` table, or a top-up kept in its `orders` table (an Add Balance payment), for the customer's
// history, or null when unusable.
// It is history only: the balance itself comes from the user row, so a payment brought in here never adds money.
export function mapOldPayment(row) {
  const id = tgId(row.user_id) ?? tgId(row.telegram_id), ref = String(row.order_id ?? row.id ?? '').trim(), amount = paise(row.amount_inr ?? row.amount);
  if (!id || !ref || amount == null || amount < 100 || amount > 10000000) return null;
  return { ref: `old-${ref}`.slice(0, 80), tg_user_id: id, amount_paise: amount, paid: /^(paid|success|successful|completed?|credited|approved|done|received)$/.test(String(row.status ?? '').toLowerCase().trim()),
    created_at: when(row.paid_at, row.timestamp, row.created_at), details: oldDetails(row) };
}

// One line of the old bot's wallet ledger (`wallet_transactions`). A debit is stored as a minus amount. Lines that only repeat
// a purchase or a top-up are kept but marked, so the customer's history does not show the same thing twice.
export function mapOldWalletLine(row) {
  const id = tgId(row.user_id) ?? tgId(row.telegram_id), key = String(row.id ?? '').trim(), amount = paise(Math.abs(Number(row.amount)));
  if (!id || !key || amount == null || amount === 0) return null;
  const ref = String(row.reference_id ?? '').trim().slice(0, 120), note = String(row.note ?? '').trim().slice(0, 300);
  const debit = /debit/i.test(String(row.kind ?? '')) || Number(row.amount) < 0;
  return { key, tg_user_id: id, delta_paise: debit ? -amount : amount, note, ref, by_admin: tgId(row.admin_id),
    in_history: !/^(order_debit|topup)/i.test(ref) && !(ref === '' && /^purchase |top.?up/i.test(note)), created_at: when(row.created_at, row.timestamp) };
}

const chunks = (list, size = 5000) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// Adds the old bot's paid orders (delivered ones with their keys, refunded ones as refunded), its payments (top-ups, and orders
// that were opened but never paid, as closed payments) and its wallet ledger to the history of customers this bot has.
// Run it after importUsers in the same transaction. Balances are never touched here.
export async function importHistory(client, botId, { orders = [], payments = [], wallet = [], log = [] } = {}) {
  const sold = new Map(), paid = new Map();
  for (const row of orders) { const o = mapOldOrder(row); if (o) sold.set(o.ref, o); }
  const asPayment = row => isTopUp(row) || isUnpaid(row);
  for (const row of [...payments, ...orders.filter(asPayment)]) { const p = mapOldPayment(row); if (p) paid.set(p.ref, p); }
  let ordersAdded = 0, paymentsAdded = 0, refundsAdded = 0, linesAdded = 0, logAdded = 0;
  const lines = new Map();
  for (const row of wallet) { const l = mapOldWalletLine(row); if (l) lines.set(l.key, l); }
  for (const part of chunks([...sold.values()])) {
    const col = key => part.map(o => o[key]);
    const args = [botId, part.map(o => stableId(botId, 'order', o.ref)), col('tg_user_id'), col('item'), col('price_paise'), col('key_text'), col('created_at'),
      col('status'), col('paid_by'), col('ref'), col('note'), col('settled_at'), part.map(o => JSON.stringify(o.details))];
    const from = `FROM unnest($2::uuid[],$3::bigint[],$4::text[],$5::bigint[],$6::text[],$7::timestamptz[],$8::text[],$9::text[],$10::text[],$11::text[],$12::timestamptz[],$13::text[])
      AS o(id,tg,item,price,key,at,status,paid_by,ref,note,settled,details)
      JOIN bot_users u ON u.bot_id=$1 AND u.tg_user_id=o.tg`;
    ordersAdded += (await client.query(`INSERT INTO bot_orders(id,bot_id,tg_user_id,item,price_paise,created_at) SELECT o.id,$1,o.tg,o.item,o.price,o.at ${from}
      WHERE o.status='completed' ORDER BY o.at,o.id ON CONFLICT (id) DO NOTHING RETURNING id`, args)).rows.length;
    // A purchase brought in before these details existed is given them now; its money, key and status are left alone.
    const saved = (await client.query(`INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise,status,key_text,created_at,settled_at,paid_by,old_ref,old_note,old_details)
      SELECT o.id,$1,o.tg,'${NO_PLAN}',o.item,o.price,o.status,o.key,o.at,o.settled,o.paid_by,left(o.ref,80),o.note,o.details::jsonb ${from} WHERE o.key<>'' OR o.status='refunded'
      ON CONFLICT (id) DO UPDATE SET old_ref=EXCLUDED.old_ref,old_note=EXCLUDED.old_note,paid_by=EXCLUDED.paid_by,old_details=EXCLUDED.old_details
        WHERE bot_purchases.old_ref='' OR bot_purchases.old_details='{}'::jsonb
      RETURNING status,(xmax=0) AS fresh`, args)).rows;
    refundsAdded += saved.filter(row => row.fresh && row.status === 'refunded').length;
  }
  for (const part of chunks([...paid.values()])) {
    const col = key => part.map(p => p[key]);
    paymentsAdded += (await client.query(`INSERT INTO bot_deposits(id,bot_id,tg_user_id,amount_paise,gateway_order_id,status,created_at,expires_at,checked_at,paid_at,old_details)
      SELECT gen_random_uuid(),$1,p.tg,p.amount,p.ref,CASE WHEN p.paid THEN 'paid' ELSE 'expired' END,p.at,p.at,now(),CASE WHEN p.paid THEN p.at END,p.details::jsonb
      FROM unnest($2::bigint[],$3::bigint[],$4::text[],$5::boolean[],$6::timestamptz[],$7::text[]) AS p(tg,amount,ref,paid,at,details)
      JOIN bot_users u ON u.bot_id=$1 AND u.tg_user_id=p.tg
      ON CONFLICT (bot_id,gateway_order_id) DO UPDATE SET old_details=EXCLUDED.old_details WHERE bot_deposits.old_details='{}'::jsonb AND bot_deposits.gateway_order_id LIKE 'old-%'
      RETURNING (xmax=0) AS fresh`, [botId, col('tg_user_id'), col('amount_paise'), col('ref'), col('paid'), col('created_at'), part.map(p => JSON.stringify(p.details))])).rows.filter(row => row.fresh).length;
  }
  for (const part of chunks([...lines.values()])) {
    const col = key => part.map(l => l[key]);
    linesAdded += (await client.query(`INSERT INTO bot_wallet_lines(id,bot_id,tg_user_id,delta_paise,note,ref,by_admin,in_history,created_at)
      SELECT l.id,$1,l.tg,l.delta,l.note,l.ref,l.by_admin,l.shown,l.at
      FROM unnest($2::uuid[],$3::bigint[],$4::bigint[],$5::text[],$6::text[],$7::bigint[],$8::boolean[],$9::timestamptz[]) AS l(id,tg,delta,note,ref,by_admin,shown,at)
      JOIN bot_users u ON u.bot_id=$1 AND u.tg_user_id=l.tg ON CONFLICT (id) DO NOTHING RETURNING id`,
      [botId, part.map(l => stableId(botId, 'wallet', l.key)), col('tg_user_id'), col('delta_paise'), col('note'), col('ref'), col('by_admin'), col('in_history'), col('created_at')])).rows.length;
  }
  // The old admin's own actions on a customer. A line whose customer this bot does not have is kept without one.
  const owners = new Map(orders.map(o => [String(o.order_id ?? o.id ?? '').trim(), tgId(o.user_id) ?? tgId(o.telegram_id)]).filter(([ref, id]) => ref && id));
  const acts = new Map();
  for (const row of log) { const a = mapOldAdminLog(row, owners); if (a) acts.set(a.key, a); }
  for (const part of chunks([...acts.values()])) {
    const col = key => part.map(a => a[key]);
    logAdded += (await client.query(`INSERT INTO bot_old_admin_log(id,bot_id,tg_user_id,admin_id,action,details,created_at)
      SELECT a.id,$1,u.tg_user_id,a.admin,a.action,a.details,a.at
      FROM unnest($2::uuid[],$3::bigint[],$4::bigint[],$5::text[],$6::text[],$7::timestamptz[]) AS a(id,tg,admin,action,details,at)
      LEFT JOIN bot_users u ON u.bot_id=$1 AND u.tg_user_id=a.tg ON CONFLICT (id) DO NOTHING RETURNING id`,
      [botId, part.map(a => stableId(botId, 'adminlog', a.key)), col('tg_user_id'), col('admin_id'), col('action'), col('details'), col('created_at')])).rows.length;
  }
  const extra = orders.filter(asPayment).length;
  return { orders_found: orders.length - extra, orders_added: ordersAdded, refunds_added: refundsAdded, payments_found: payments.length + extra, payments_added: paymentsAdded,
    wallet_lines_found: wallet.length, wallet_lines_added: linesAdded, admin_lines_found: acts.size, admin_lines_added: logAdded };
}
