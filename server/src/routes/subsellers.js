import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { pricing } from '../pricing.js';
import { hashPassword } from '../security.js';
import { subPaymentSettingsRoutes, takeBackLimit } from '../sub-funds.js';
import { audit, balanceAfter, banReason, idSchema, money, nextBanReason, one, paged, pagination, passwordSchema, toCents } from '../validation.js';

export const MAX_SUB_SELLERS = 50;
const pricesSchema = z.object({ prices: z.array(z.object({ planId: idSchema, price: money.nullable() }).strict()).min(1).max(1000) }).strict();
const move = (client, userId, delta, after, note) => client.query(
  'INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), userId, delta, after, note]);

// A seller's control over the sub-sellers they created. Every query is scoped to parent_id = the signed-in seller.
export function subSellersRouter(pool) {
  const router = Router();
  router.use(async (req, res, next) => {
    const me = (await pool.query("SELECT * FROM users WHERE id=$1 AND status='active'", [req.admin.id])).rows[0];
    if (!me) throw new ApiError(401, 'Sign in required');
    if ((req.method !== 'GET' || req.path !== '/') && (!me.can_sub_sellers || me.parent_id)) throw new ApiError(403, 'Sub-Sellers is switched off for this account');
    req.me = me; next();
  });
  const subOf = async (db, req, lock = '') => one(await db.query(`SELECT * FROM users WHERE id=$1 AND parent_id=$2 ${lock}`, [idSchema.parse(req.params.id), req.me.id]));
  // Plans the seller can buy, each with the seller's own price (the lowest a sub-seller may be charged).
  async function plansFor(db, me) {
    const quote = (await pricing(db, me)).quote;
    const rows = await db.query(`SELECT pl.*,pr.name AS product_name FROM product_plans pl JOIN products pr ON pr.id=pl.product_id
      WHERE pr.active=true AND pr.disabled=false AND pl.disabled=false
      AND NOT EXISTS (SELECT 1 FROM hidden_products h WHERE h.product_id=pr.id AND h.user_id=$1)
      ORDER BY pr.created_at DESC,pr.id,pl.position,pl.created_at`, [me.id]);
    return rows.rows.map(plan => ({ plan, own: quote(plan).price }));
  }
  async function listPrices(db, me, table, ownerId) {
    const set = new Map((await db.query(`SELECT plan_id,price_cents FROM ${table} WHERE user_id=$1`, [ownerId])).rows.map(row => [row.plan_id, Number(row.price_cents)]));
    return (await plansFor(db, me)).map(({ plan, own }) => ({ plan_id: plan.id, product: plan.product_name, label: plan.label, own_cents: own, price_cents: set.get(plan.id) ?? null }));
  }
  // An empty price removes the row; a set price may not undercut the seller's own price.
  async function savePrices(client, me, table, ownerId, prices) {
    const plans = new Map((await plansFor(client, me)).map(row => [row.plan.id, row]));
    for (const item of prices) {
      const row = plans.get(item.planId);
      if (!row) throw new ApiError(404, 'Record not found');
      if (item.price === null) { await client.query(`DELETE FROM ${table} WHERE user_id=$1 AND plan_id=$2`, [ownerId, item.planId]); continue; }
      const cents = toCents(item.price);
      if (cents < row.own) throw new ApiError(400, `${row.plan.product_name} ${row.plan.label}: the price cannot be lower than your own price`);
      await client.query(`INSERT INTO ${table}(user_id,plan_id,price_cents) VALUES ($1,$2,$3)
        ON CONFLICT(user_id,plan_id) DO UPDATE SET price_cents=$3`, [ownerId, item.planId, cents]);
    }
  }

  router.get('/', async (req, res) => {
    const p = pagination(req.query); const me = req.me.id;
    const count = await pool.query('SELECT count(*) AS total FROM users WHERE parent_id=$1', [me]);
    const result = await pool.query(`SELECT u.id,u.username,u.status,u.ban_reason,u.balance_cents,u.api_enabled,u.can_add_funds,u.use_parent_price,u.created_at,
      u.locked_start_cents,(SELECT count(*) FROM key_sales s WHERE s.user_id=u.id) AS keys,
      (SELECT COALESCE(sum(s.price_cents),0) FROM key_sales s WHERE s.user_id=u.id) AS spent_cents,
      (SELECT count(*) FROM custom_prices c WHERE c.user_id=u.id) AS special_prices
      FROM users u WHERE u.parent_id=$1 ORDER BY u.created_at DESC,u.id LIMIT $2 OFFSET $3`, [me, p.limit, p.offset]);
    const bonus = await pool.query('SELECT COALESCE(sum(bonus_cents),0) AS earned FROM key_sales WHERE bonus_user_id=$1', [me]);
    const sold = await pool.query('SELECT count(*) AS total FROM key_sales s JOIN users u ON u.id=s.user_id WHERE u.parent_id=$1', [me]);
    res.json({ ...paged(result.rows.map(row => ({ ...row, keys: Number(row.keys), special_prices: Number(row.special_prices) })), count, p),
      max: MAX_SUB_SELLERS, bonus_cents: String(bonus.rows[0].earned), sub_keys: Number(sold.rows[0].total) });
  });
  subPaymentSettingsRoutes(router, pool);
  router.get('/default-prices', async (req, res) => res.json({ data: await listPrices(pool, req.me, 'sub_default_prices', req.me.id) }));
  router.put('/default-prices', async (req, res) => {
    const { prices } = pricesSchema.parse(req.body);
    await transaction(pool, async client => {
      await savePrices(client, req.me, 'sub_default_prices', req.me.id, prices);
      await audit(client, req, 'sub_default_prices', 'user', req.me.id, { count: prices.length });
    });
    res.json({ data: await listPrices(pool, req.me, 'sub_default_prices', req.me.id) });
  });
  router.get('/:id/prices', async (req, res) => {
    const sub = await subOf(pool, req);
    res.json({ data: await listPrices(pool, req.me, 'custom_prices', sub.id) });
  });
  router.put('/:id/prices', async (req, res) => {
    const { prices } = pricesSchema.parse(req.body);
    const id = await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      await savePrices(client, req.me, 'custom_prices', sub.id, prices);
      await audit(client, req, 'sub_seller_prices', 'user', sub.id, { username: sub.username, count: prices.length });
      return sub.id;
    });
    res.json({ data: await listPrices(pool, req.me, 'custom_prices', id) });
  });
  router.patch('/:id', async (req, res) => {
    const input = z.object({ status: z.enum(['active','banned']), banReason, apiEnabled: z.boolean(), canAddFunds: z.boolean(), useParentPrice: z.boolean() })
      .partial().strict().refine(value => Object.keys(value).length > 0).parse(req.body);
    await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      await client.query('UPDATE users SET status=$2,api_enabled=$3,can_add_funds=$4,use_parent_price=$5,ban_reason=$6,updated_at=now() WHERE id=$1',
        [sub.id, input.status ?? sub.status, input.apiEnabled ?? sub.api_enabled, input.canAddFunds ?? sub.can_add_funds, input.useParentPrice ?? sub.use_parent_price, nextBanReason(input, sub)]);
      await audit(client, req, 'sub_seller_update', 'user', sub.id, { username: sub.username, ...input });
    });
    res.json({ ok: true });
  });
  router.post('/:id/password', async (req, res) => {
    const { password } = z.object({ password: passwordSchema }).strict().parse(req.body);
    await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      await client.query('UPDATE users SET password_hash=$2,totp_secret=NULL,totp_enabled=false,updated_at=now() WHERE id=$1', [sub.id, hashPassword(password)]);
      await client.query('DELETE FROM admin_sessions WHERE actor=$1', [`user:${sub.id}`]);
      await audit(client, req, 'sub_seller_password', 'user', sub.id, { username: sub.username });
    });
    res.json({ ok: true });
  });
  // Money only moves between the seller's wallet and the sub-seller's wallet; nothing is created or lost.
  router.post('/:id/balance', async (req, res) => {
    const input = z.object({ amount: money, direction: z.enum(['give','take']) }).strict().parse(req.body);
    const amount = toCents(input.amount);
    if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    const give = input.direction === 'give';
    const result = await transaction(pool, async client => {
      // Lock order is always sub-seller, then parent, matching purchases.
      const sub = await subOf(client, req, 'FOR UPDATE');
      const me = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.me.id]));
      // Owner's rule: the first balance a sub-seller was created with can never be taken back.
      if (!give && amount > takeBackLimit(sub) && amount <= Number(sub.balance_cents)) throw new ApiError(409, `The first $${(Number(sub.locked_start_cents) / 100).toFixed(2)} stays with the sub-seller. You can take back up to $${(takeBackLimit(sub) / 100).toFixed(2)}.`);
      const mine = balanceAfter(me.balance_cents, amount, give ? 'debit' : 'credit');
      const theirs = balanceAfter(sub.balance_cents, amount, give ? 'credit' : 'debit');
      await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [me.id, mine]);
      await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [sub.id, theirs]);
      await move(client, me.id, give ? -amount : amount, mine, `${give ? 'Sent to' : 'Taken back from'} sub-seller: ${sub.username}`);
      await move(client, sub.id, give ? amount : -amount, theirs, give ? 'Balance from your seller' : 'Balance taken back by your seller');
      await audit(client, req, 'sub_seller_balance', 'user', sub.id, { username: sub.username, deltaCents: give ? amount : -amount });
      return { balance_cents: String(mine), sub_balance_cents: String(theirs) };
    });
    res.json(result);
  });
  // Only an account with no sales or payments can be removed; whatever balance is left returns to the seller.
  router.delete('/:id', async (req, res) => {
    await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      const used = await client.query(`SELECT (SELECT count(*) FROM key_sales WHERE user_id=$1)+(SELECT count(*) FROM deposits WHERE user_id=$1)
        +(SELECT count(*) FROM payment_orders WHERE user_id=$1)+(SELECT count(*) FROM sub_deposits WHERE user_id=$1) AS total`, [sub.id]);
      if (Number(used.rows[0].total) > 0) throw new ApiError(409, 'This sub-seller has sales or payments; ban them instead to keep the history');
      const left = Number(sub.balance_cents);
      if (left > 0) {
        const me = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.me.id]));
        const mine = balanceAfter(me.balance_cents, left, 'credit');
        await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [me.id, mine]);
        await move(client, me.id, left, mine, `Sub-seller deleted: ${sub.username}`);
      }
      await client.query('DELETE FROM balance_transactions WHERE user_id=$1', [sub.id]);
      await client.query('DELETE FROM api_keys WHERE user_id=$1', [sub.id]);
      await client.query('DELETE FROM admin_sessions WHERE actor=$1', [`user:${sub.id}`]);
      await client.query('DELETE FROM users WHERE id=$1', [sub.id]);
      await audit(client, req, 'sub_seller_delete', 'user', sub.id, { username: sub.username, returnedCents: left });
    });
    res.status(204).end();
  });
  return router;
}
