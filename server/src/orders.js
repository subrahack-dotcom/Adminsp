import { randomUUID } from 'node:crypto';
import { tidyReply } from './supplier-reply.js';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { pricing } from './pricing.js';
import { upstreamCall, upstreamConfig } from './upstream.js';
import { BANTI, bantiBuy, bantiConfig, bantiConnected } from './banti.js';
import { audit, balanceAfter, heldFromSub, hiddenFrom, idSchema, one } from './validation.js';
import { systemNotice } from './notices.js';
import { drainPush } from './push.js';

export const orderInput = z.object({
  planId: idSchema.optional(),
  product_id: z.union([z.coerce.number().int().positive(), idSchema]).optional(),
  quantity: z.literal(1).optional(),
  idempotency_key: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  guild_id: z.string().regex(/^\d{1,30}$/).optional(),
}).strict().refine(v => Boolean(v.planId) !== Boolean(v.product_id), 'Choose exactly one product reference');

// Owner's rule (2026-12-20): when the supplier itself answers "out of stock" or "insufficient balance", the buyer's money goes back by itself.
// What the buyer may read stays neutral; the real reason is in upstream_state for the main admin (no_funds = top up the supplier account).
export const NO_STOCK = 'no_stock', NO_FUNDS = 'no_funds';
// Owner's rule (2026-12-23): the supplier's "Key service is temporarily unavailable" goes back by itself too.
export const NO_SERVICE = 'unavailable';
const AUTO_REFUND = { stock: { state: NO_STOCK, note: 'Refunded automatically: out of stock' }, balance: { state: NO_FUNDS, note: 'Refunded automatically: could not be delivered' },
  unavailable: { state: NO_SERVICE, note: 'Refunded automatically: the key service was temporarily unavailable' } };

/** Why an order is still waiting, in words the main admin can act on, with the supplier's own answer when it gave one. */
export function pendingReason(row) {
  const why = waitingWhy(row);
  // The full answer (supplier_reply) already holds the supplier's sentence.
  if (row.supplier_reply && String(row.upstream_state ?? '') === 'uncertain') return why;
  return why && row.supplier_message ? `${why} Supplier answered: "${row.supplier_message}"` : why;
}
function waitingWhy(row) {
  if (row.status !== 'pending') return '';
  const state = String(row.upstream_state ?? '');
  if (state === 'delivered') return 'Key received from the supplier, but finishing the order failed. Complete it with the saved key.';
  // Owner's rule (2026-12-26): the main admin reads what really came back, not a general "timeout". Orders from before 075 have none.
  if (state === 'uncertain' && row.supplier_reply) return `The supplier gave no key. What came back: ${row.supplier_reply} · Check the supplier account before settling.`;
  if (state === 'uncertain') return 'Supplier timeout or unclear answer (no clear reply within 60s). Check the supplier account before settling.';
  if (row.guild_id && row.upstream_launch_id) return `Glory launch awaiting confirmation (supplier state: ${state || 'unknown'})`;
  if (!state) return Date.now() - new Date(row.created_at).getTime() < 90000 ? 'The request to the supplier is still in flight.' : 'No answer was recorded from the supplier. Awaiting manual key assignment.';
  return `Supplier state: ${state}. Awaiting manual key assignment.`;
}

export function orderResult(row, balance) {
  const delivery = row.delivery ?? {};
  return { saleId: row.id, order_id: row.id, status: row.status, product: row.product_name, plan: row.plan_label,
    price_cents: Number(row.price_cents), balance_cents: String(balance), key: delivery.key ?? '',
    // The launch is shown under this shop's own order id; the supplier's id never leaves the server.
    ...(delivery.launch ? { launch: { id: row.id, state: delivery.launch.state, guild_id: delivery.launch.guild_id, refunded: Boolean(delivery.launch.refunded) } } : {}),
    message: row.status === 'pending' ? 'Order pending admin review. Do not place a new order or expect an automatic refund.'
      : row.status === 'refunded' ? (row.upstream_state === NO_STOCK ? 'Out of stock. The amount was returned to your balance.' : 'This order was not delivered. The amount was returned to your balance.') : '' };
}

// Reserve/debit durably BEFORE any upstream call. A crash or an ambiguous reply cannot undo the local order.
// `guard(db)` runs inside the reservation, before anything is charged; it throws to stop an order that is no longer wanted.
export async function placeOrder(pool, req, raw, fetcher = fetch, guard = null) {
  const input = orderInput.parse(raw);
  const idem = input.idempotency_key ?? randomUUID();
  const reserved = await transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${req.user.id}:${idem}`]);
    const old = (await db.query('SELECT * FROM purchase_orders WHERE user_id=$1 AND idempotency_key=$2', [req.user.id, idem])).rows[0];
    const ref = input.planId ?? input.product_id;
    if (old) {
      const match = one(await db.query(`SELECT id FROM product_plans WHERE ${typeof ref === 'number' ? 'number' : 'id'}=$1`, [ref]));
      if (match.id !== old.plan_id || (input.guild_id ?? null) !== old.guild_id) throw new ApiError(409, 'Idempotency key belongs to a different order');
      return { row: old, fresh: false };
    }
    if (guard) await guard(db);
    const plan = one(await db.query(`SELECT * FROM product_plans WHERE ${typeof ref === 'number' ? 'number' : 'id'}=$1 FOR UPDATE`, [ref]));
    const product = one(await db.query('SELECT * FROM products WHERE id=$1', [plan.product_id]));
    // A product hidden from a seller is hidden from that seller's sub-sellers too.
    const hidden = await db.query('SELECT 1 FROM hidden_products WHERE product_id=$1 AND user_id IN ' + hiddenFrom('$2'), [product.id, req.user.id]);
    // A product new in the shop cannot be bought by a sub-seller before their seller shows it to them.
    const held = await db.query(`SELECT 1 FROM products pr WHERE pr.id=$1 AND ${heldFromSub('$2', 'pr')}`, [product.id, req.user.id]);
    if (!product.active || hidden.rows[0] || held.rows[0]) throw new ApiError(404, 'Record not found');
    if (product.disabled || plan.disabled) throw new ApiError(409, 'This product is disabled');
    const ownStock = product.source === 'stock';
    // "Your stock" on a supplier product (owner's rule 2026-12-29): the main admin can add keys of their own to any plan that delivers a key.
    // A sale gives the oldest of those keys first and nothing is ordered from the supplier; only when none is left is the key ordered from
    // the supplier's API. A plan that takes a Guild ID delivers no key, so it never has local stock. On a supplier plan only keys added
    // as Your stock count (stock_keys.your_stock): keys left over from before the product was linked to a supplier stay unused.
    const stock = ownStock || !plan.needs_guild_id ? (await db.query(`SELECT * FROM stock_keys WHERE plan_id=$1 AND sale_id IS NULL AND ($2::boolean OR your_stock) ORDER BY created_at,id LIMIT 1 FOR UPDATE`, [plan.id, ownStock])).rows[0] ?? null : null;
    if (ownStock && !stock) throw new ApiError(409, 'Out of stock. Ask the admin to add more stock.');
    // local: this order is served from a key the admin added; the supplier is not asked and need not be connected.
    const local = Boolean(stock);
    // Bantibhaiya Shop products are bought by the supplier's product id and the plan's duration name.
    const banti = product.source === BANTI;
    if (!local && (banti ? !product.source_ref || !plan.source_plan_id : product.source !== 'upstream' || !/^\d+$/.test(plan.source_plan_id))) throw new ApiError(409, 'This product is temporarily unavailable. Ask the admin.');
    if (!ownStock && plan.needs_guild_id && !input.guild_id) throw new ApiError(400, 'Guild ID is required');
    if ((ownStock || !plan.needs_guild_id) && input.guild_id) throw new ApiError(400, 'This product does not use a Guild ID');
    const cfg = local ? null : banti ? await bantiConfig(db) : await upstreamConfig(db);
    if (!local && !(banti ? bantiConnected(cfg) : cfg.url && cfg.token)) throw new ApiError(409, 'This product is temporarily unavailable. Ask the admin.');
    const user = one(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.user.id]));
    const { parent, quote } = await pricing(db, user);
    const { price, bonus } = quote(plan);
    // Never sell below what the supplier charges the owner (a custom or reseller price can fall behind after a cost rise).
    if (!ownStock && Number(plan.cost_cents) > 0 && price - bonus < Number(plan.cost_cents)) throw new ApiError(409, 'This product is temporarily unavailable at your price. Ask the admin.');
    const after = balanceAfter(user.balance_cents, price, 'debit');
    const id = randomUUID();
    // cost_cents is what the supplier charges for this very key, for the profit figure: nothing for a key the admin added themselves.
    const row = one(await db.query(`INSERT INTO purchase_orders(id,user_id,product_id,plan_id,product_name,plan_label,upstream_product_id,guild_id,price_cents,bonus_user_id,bonus_cents,via,idempotency_key,cost_cents)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [id, user.id, product.id, plan.id, product.name, plan.label, local ? '' : banti ? product.source_ref : plan.source_plan_id, input.guild_id ?? null, price, parent?.id ?? null, bonus, req.portal ? 'dashboard' : 'api', idem, local ? 0 : Number(plan.cost_cents ?? 0)]));
    await db.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [user.id, after]);
    if (price) await db.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(), user.id, -price, after, `Order reserved: ${id} · ${product.name} ${plan.label}`]);
    if (stock) {
      const completed = await settleOrderInTransaction(db, row.id, { action: 'complete', key: stock.key_text }, null);
      await db.query('UPDATE stock_keys SET sale_id=$2 WHERE id=$1', [stock.id, row.id]);
      return { row: completed, fresh: false };
    }
    return { row, fresh: true, cfg, banti: banti ? { pid: product.source_ref, duration: plan.source_plan_id } : null };
  });
  let row = reserved.row;
  if (reserved.fresh) {
    try {
      // The supplier has no repeat-safe order id, so the call is made once; an unclear answer leaves the order waiting for the admin.
      const data = reserved.banti ? { keys: [await bantiBuy(reserved.cfg, reserved.banti, fetcher)] } : await upstreamCall(reserved.cfg, 'POST', '/generate', { product_id: Number(row.upstream_product_id), quantity: 1, idempotency_key: row.id,
        ...(row.guild_id ? { guild_id: row.guild_id } : {}) }, fetcher);
      const key = !row.guild_id && Array.isArray(data?.keys) && typeof data.keys[0] === 'string' ? data.keys[0] : null;
      if (key) {
        // The key is paid for at the supplier: save it first, so it survives even if finishing the order fails.
        await pool.query("UPDATE purchase_orders SET delivery=$2,upstream_state='delivered',updated_at=now() WHERE id=$1 AND status='pending'", [row.id, JSON.stringify({ key })]);
        row = await settleOrder(pool, row.id, { action: 'complete', key }, null);
      }
      else {
        // Glory remains pending even for upstream done/failed/refunded until the owner reviews it.
        const launch = data?.launch;
        // An answer that says yes but holds neither a key nor a launch: kept as it came, for the main admin.
        if (!launch) await pool.query('UPDATE purchase_orders SET supplier_reply=$2 WHERE id=$1', [row.id, tidyReply(`Answered OK, but no key was in it: ${JSON.stringify(data ?? null)}`, [reserved.cfg?.token, reserved.cfg?.apiKey, reserved.cfg?.masterKey])]).catch(() => {});
        await pool.query(`UPDATE purchase_orders SET delivery=$2,upstream_state=$3,upstream_launch_id=$4,updated_at=now() WHERE id=$1 AND status='pending'`,
          [row.id, JSON.stringify(launch ? { launch: { id: launch.id, state: launch.state, guild_id: row.guild_id, refunded: Boolean(launch.refunded), ...(typeof launch.detail === 'string' ? { detail: launch.detail.slice(0, 200) } : {}) } } : {}),
          String(launch?.state ?? 'uncertain').slice(0,30), launch?.id == null ? null : String(launch.id).slice(0,100)]);
      }
    } catch (error) {
      // The supplier itself said "out of stock", "insufficient balance" or "key service is temporarily unavailable": nothing was made or charged there, so the money goes back at once.
      const auto = AUTO_REFUND[error?.refusal];
      // Owner's rule (2026-12-23): the supplier's own sentence is kept with the order for the main admin and the bot owner only; buyers and bot
      // customers keep their usual message. upstream.js / banti.js leave it empty for "insufficient balance". Only that sentence: never a token or a raw body.
      const said = String(error?.said ?? '').slice(0, 300);
      if (said) await pool.query('UPDATE purchase_orders SET supplier_message=$2 WHERE id=$1', [row.id, said]).catch(() => {});
      // What really came back (HTTP status, time taken, the answer as sent, or no reply at all): main admin only, see supplier-reply.js.
      const reply = typeof error?.reply === 'string' && error.reply ? error.reply : tidyReply(`This server failed before a reply was read: ${error?.message ?? error}`);
      await pool.query('UPDATE purchase_orders SET supplier_reply=$2 WHERE id=$1', [row.id, reply.slice(0, 700)]).catch(() => {});
      const refunded = auto ? await settleOrder(pool, row.id, { action: 'refund', note: auto.note, auto: true }, null)
        .then(() => pool.query('UPDATE purchase_orders SET upstream_state=$2 WHERE id=$1', [row.id, auto.state])).then(() => true).catch(() => false) : false;
      // Anything else, and no answer at all: no rollback, refund or retry; the order waits for a person. A saved key ('delivered') is kept.
      if (!refunded) await pool.query("UPDATE purchase_orders SET upstream_state='uncertain',updated_at=now() WHERE id=$1 AND status='pending' AND upstream_state<>'delivered'", [row.id]).catch(() => {});
    }
    row = one(await pool.query('SELECT * FROM purchase_orders WHERE id=$1', [row.id]));
  }
  const user = one(await pool.query('SELECT balance_cents FROM users WHERE id=$1', [row.user_id]));
  return orderResult(row, user.balance_cents);
}

// Only explicit owner actions refund. Locks make repeat reviews safe; settled rows are immutable.
export async function settleOrder(pool, id, input, req) {
  const row = await transaction(pool, db => settleOrderInTransaction(db, id, input, req));
  // The buyer's notification was saved with the settlement; ring their browsers now instead of at the next timer round. Never awaited, never fatal.
  if (req && input.action !== 'pending') drainPush(pool).catch(error => console.error(`order_push_failed ${id} ${error.message}`));
  return row;
}

// The website wallet is kept in dollars (cents).
const dollars = cents => `$${(Number(cents ?? 0) / 100).toFixed(2)}`;
/** What the buyer is told when the admin settles their waiting order. */
export function settledNotice(row) {
  const what = `${row.product_name} (${row.plan_label})`;
  if (row.status === 'refunded') return { title: `Order Refunded — ${row.product_name}`, body: `Your pending order for ${what} was refunded. ${dollars(row.price_cents)} has been returned to your wallet.` };
  const key = typeof row.delivery?.key === 'string' ? row.delivery.key : '';
  return { title: `Key Delivered — ${row.product_name}`, body: `Your pending order for ${what} is complete!${key ? ` Key: ${key}` : ''}` };
}
/**
 * Puts that notification under the buyer's bell (the push follows from user_notices). It is written inside the settlement, behind
 * a savepoint: a notification that cannot be saved is logged and dropped, and never undoes the money or the key.
 */
async function tellBuyer(db, row) {
  try {
    await db.query('SAVEPOINT order_notice');
    await systemNotice(db, { userId: row.user_id, ...settledNotice(row) });
    await db.query('RELEASE SAVEPOINT order_notice');
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT order_notice').catch(() => {});
    console.error(`order_notice_failed ${row.id} ${error.message}`);
  }
}

// Local inventory consumption, wallet debit and settlement share the same transaction.
async function settleOrderInTransaction(db, id, input, req) {
    const row = one(await db.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [id]));
    if (row.status !== 'pending') throw new ApiError(409, 'This order is already settled');
    if (req && !row.upstream_state && Date.now() - new Date(row.created_at).getTime() < 30000) throw new ApiError(409, 'The API request may still be in flight. Wait before reviewing it.');
    if (input.action === 'pending') {
      const updated = one(await db.query('UPDATE purchase_orders SET review_note=$2,updated_at=now() WHERE id=$1 RETURNING *',[id,input.note ?? '']));
      if(req) await audit(db,req,'order_pending','order',id,{note:input.note});
      return updated;
    }
    // A key already generated for this order is delivered, never refunded: the owner has paid for it.
    const savedKey = row.upstream_state === 'delivered' && typeof row.delivery?.key === 'string' ? row.delivery.key : '';
    if (savedKey && !input.key?.trim()) input = { ...input, key: savedKey };
    if (input.action === 'refund') {
      if (savedKey) throw new ApiError(409, 'A key was already generated for this order. Complete it instead of refunding.');
      const user = one(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [row.user_id]));
      const after = balanceAfter(user.balance_cents, Number(row.price_cents), 'credit');
      await db.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [user.id, after]);
      if (Number(row.price_cents)) await db.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)',
        [randomUUID(), user.id, Number(row.price_cents), after, `${input.auto ? 'Automatic' : 'Manual'} order refund: ${row.id}`]);
    } else {
      if (!row.guild_id && !input.key?.trim()) throw new ApiError(400, 'Delivered key is required');
      if (!row.guild_id) await db.query(`INSERT INTO key_sales(id,user_id,product_id,plan_id,product_name,plan_label,key_text,price_cents,via,bonus_user_id,bonus_cents,cost_cents)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [row.id,row.user_id,row.product_id,row.plan_id,row.product_name,row.plan_label,input.key.trim(),row.price_cents,row.via,row.bonus_user_id,row.bonus_cents,row.cost_cents]);
      if (row.bonus_user_id && Number(row.bonus_cents)>0) {
        const earner = one(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [row.bonus_user_id]));
        const after = balanceAfter(earner.balance_cents, Number(row.bonus_cents), 'credit');
        await db.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [earner.id,after]);
        await db.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(),earner.id,Number(row.bonus_cents),after,`Sub-seller bonus: ${row.id}`]);
      }
    }
    const updated = one(await db.query(`UPDATE purchase_orders SET status=$2,delivery=$3,review_note=$4,updated_at=now() WHERE id=$1 RETURNING *`,
      [id, input.action === 'refund' ? 'refunded' : 'completed', JSON.stringify(input.key ? { key: input.key.trim() } : row.delivery), input.note ?? '']));
    if (req) await audit(db, req, `order_${input.action}`, 'order', id, { note: input.note });
    // Only an order a person settled is announced: one that finished by itself was answered to the buyer directly.
    if (req) await tellBuyer(db, updated);
    return updated;
}
