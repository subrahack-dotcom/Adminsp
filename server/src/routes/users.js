import { Router } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { hashPassword } from '../security.js';
import { dropHiddenSubGateway, dropOwnSubRate } from '../sub-funds.js';
import { ownPrices, tellPriceChange } from '../shop-news.js';
import { ACCESS_TOKEN_MS, tokenHash } from '../auth.js';
import { syncOwnerBots } from '../bot/online.js';
import { audit, balanceAfter, banReason, idSchema, money, nextBanReason, one, paged, pagination, passwordSchema, toCents, usernameSchema } from '../validation.js';

// Seller records never include the password hash.
const COLUMNS = `u.id,u.username,u.status,u.ban_reason,u.balance_cents,u.bot_credit_cents,u.parent_id,u.tier,u.can_add_funds,u.can_sub_sellers,u.sub_famgateway,u.sub_own_rate,u.api_enabled,
  u.api_rate_limit,u.deposit_rate_bp,u.at_cost,u.created_at,p.username AS parent_username,
  (SELECT count(*) FROM users c WHERE c.parent_id=u.id) AS sub_count,
  (SELECT COALESCE(sum(d.amount_cents),0) FROM deposits d WHERE d.user_id=u.id AND d.status='approved') AS deposited_cents`;
const FROM = 'FROM users u LEFT JOIN users p ON p.id=u.parent_id';
const getUser = async (db, id) => one(await db.query(`SELECT ${COLUMNS} ${FROM} WHERE u.id=$1`, [id]));

export function usersRouter(pool, allow) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const parent = idSchema.optional().parse(req.query.parent);
    const filter = 'WHERE strpos(lower(u.username),$1)>0 AND ($2::uuid IS NULL OR u.parent_id=$2)';
    const values = [p.q.toLowerCase(), parent ?? null];
    const count = await pool.query(`SELECT count(*) AS total FROM users u ${filter}`, values);
    const result = await pool.query(`SELECT ${COLUMNS} ${FROM} ${filter} ORDER BY u.created_at DESC,u.id LIMIT $3 OFFSET $4`, [...values, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  // Sellers who have at least one special price.
  router.get('/custom-priced', async (req, res) => {
    const p = pagination(req.query);
    const result = await pool.query(`SELECT u.id,u.username,count(*) AS count FROM custom_prices cp JOIN users u ON u.id=cp.user_id
      WHERE strpos(lower(u.username),$1)>0 GROUP BY u.id,u.username ORDER BY u.username`, [p.q.toLowerCase()]);
    res.json({ data: result.rows });
  });
  router.get('/:id', async (req, res) => res.json(await getUser(pool, idSchema.parse(req.params.id))));
  router.post('/', async (req, res) => {
    const input = z.object({ username: usernameSchema, password: passwordSchema, startingBalance: money.optional() }).strict().parse(req.body);
    const id = randomUUID(); const start = input.startingBalance ? toCents(input.startingBalance) : 0;
    if (start > 0 && req.admin.role !== 'admin' && !req.admin.permissions.includes('balances')) throw new ApiError(403, 'You do not have access to change balances');
    await transaction(pool, async client => {
      await client.query('INSERT INTO users(id,username,name,password_hash,balance_cents) VALUES ($1,$2,$3,$4,$5)', [id, input.username, input.username, hashPassword(input.password), start]);
      if (start > 0) await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), id, start, start, 'Starting balance']);
      await audit(client, req, 'user_create', 'user', id, { username: input.username, startingBalanceCents: start });
    });
    res.status(201).json(await getUser(pool, id));
  });
  router.patch('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ status: z.enum(['active','banned']), banReason, tier: z.enum(['user','reseller','pro']), canAddFunds: z.boolean(), canSubSellers: z.boolean(), subFamgateway: z.boolean(), subOwnRate: z.boolean(), atCost: z.boolean(),
      apiEnabled: z.boolean(), apiRateLimit: z.number().int().min(1).max(6000).nullable(),
      depositRate: z.string().regex(/^(0|[1-9]\d{0,1})(\.\d{1,4})?$/, 'Use a number such as 1 or 1.25') }).partial().strict().refine(v => Object.keys(v).length > 0).parse(req.body);
    const rateBp = input.depositRate === undefined ? undefined : Math.round(Number(input.depositRate) * 10000);
    if ((input.depositRate !== undefined || input.tier !== undefined || input.atCost !== undefined) && req.admin.role !== 'admin' && !req.admin.permissions.includes('balances')) throw new ApiError(403, 'You do not have access to change balances');
    if (rateBp !== undefined && rateBp < 1) throw new ApiError(400, 'Deposit rate must be greater than zero');
    await transaction(pool, async client => {
      const old = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id]));
      // A sub-seller's lowest price is their own seller's price, so the original price cannot be given to them.
      if (input.atCost && old.parent_id) throw new ApiError(400, 'Original price cannot be given to a sub-seller');
      await client.query(`UPDATE users SET status=$2,tier=$3,can_add_funds=$4,can_sub_sellers=$5,api_enabled=$6,api_rate_limit=$7,deposit_rate_bp=$8,sub_famgateway=$9,sub_own_rate=$10,ban_reason=$11,at_cost=$12,updated_at=now() WHERE id=$1`,
        [id, input.status ?? old.status, input.tier ?? old.tier, input.canAddFunds ?? old.can_add_funds, input.canSubSellers ?? old.can_sub_sellers,
          input.apiEnabled ?? old.api_enabled, input.apiRateLimit === undefined ? old.api_rate_limit : input.apiRateLimit, rateBp ?? old.deposit_rate_bp, input.subFamgateway ?? old.sub_famgateway, input.subOwnRate ?? old.sub_own_rate,
          nextBanReason(input, old), input.atCost ?? old.at_cost]);
      const sub = input.subFamgateway ?? old.sub_famgateway;
      if (sub !== old.sub_famgateway) await dropHiddenSubGateway(client, { id, sub_famgateway: sub });
      if (old.sub_own_rate && input.subOwnRate === false) await dropOwnSubRate(client, id);
      const action = input.status ? (input.status === 'banned' ? 'user_ban' : 'user_unban') : input.depositRate ? 'deposit_rate' : input.apiRateLimit !== undefined ? 'api_limit' : 'user_access';
      await audit(client, req, action, 'user', id, { username: old.username, ...input });
    });
    // A banned account's bots go offline at once; an unban brings them back.
    if (input.status) await syncOwnerBots(req, pool, id);
    res.json(await getUser(pool, id));
  });
  router.post('/:id/password', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { password } = z.object({ password: passwordSchema }).strict().parse(req.body);
    await transaction(pool, async client => {
      const user = one(await client.query('UPDATE users SET password_hash=$2,totp_secret=NULL,totp_enabled=false,updated_at=now() WHERE id=$1 RETURNING username', [id, hashPassword(password)]));
      // Whoever knew the old password may hold an API key made with it.
      await client.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await audit(client, req, 'user_password', 'user', id, { username: user.username });
    });
    res.json({ ok: true });
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id]));
      if (Number(row.balance_cents) !== 0 || Number(row.bot_credit_cents) !== 0) throw new ApiError(409, 'A user with a balance cannot be deleted; ban them instead');
      const used = await client.query(`SELECT (SELECT count(*) FROM key_sales WHERE user_id=$1)+(SELECT count(*) FROM deposits WHERE user_id=$1)
        +(SELECT count(*) FROM balance_transactions WHERE user_id=$1)+(SELECT count(*) FROM users WHERE parent_id=$1)+(SELECT count(*) FROM purchase_orders WHERE user_id=$1)+(SELECT count(*) FROM payment_orders WHERE user_id=$1)+(SELECT count(*) FROM hosted_bots WHERE user_id=$1)+(SELECT count(*) FROM hosting_payments WHERE user_id=$1)+(SELECT count(*) FROM bot_credit_transactions WHERE user_id=$1)+(SELECT count(*) FROM sub_deposits WHERE user_id=$1 OR parent_id=$1) AS total`, [id]);
      if (Number(used.rows[0].total) > 0) throw new ApiError(409, 'This user has sales, payments or sub-sellers; ban them instead to keep the history');
      await client.query('DELETE FROM api_keys WHERE user_id=$1', [id]);
      await client.query('DELETE FROM users WHERE id=$1', [id]);
      await audit(client, req, 'user_delete', 'user', id, { username: row.username });
    });
    res.status(204).end();
  });
  router.post('/:id/balance', allow('balances'), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ amount: money, direction: z.enum(['credit','debit']), note: z.string().trim().min(1).max(1000),
      idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/) }).strict().parse(req.body);
    const amount = toCents(input.amount);
    if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    const result = await transaction(pool, async client => {
      // Serialize retries sharing an idempotency key before locking the user row.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.idempotencyKey]);
      const previous = await client.query('SELECT * FROM balance_transactions WHERE idempotency_key=$1', [input.idempotencyKey]);
      const delta = input.direction === 'credit' ? amount : -amount;
      if (previous.rows[0]) {
        const row = previous.rows[0];
        if (row.user_id !== id || Number(row.delta_cents) !== delta || row.note !== input.note) throw new ApiError(409, 'Idempotency key already used for another operation');
        return row;
      }
      const user = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id]));
      const after = balanceAfter(user.balance_cents, amount, input.direction);
      await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [id, after]);
      const row = one(await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,idempotency_key,note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [randomUUID(), id, delta, after, input.idempotencyKey, input.note]));
      await audit(client, req, 'balance_adjust', 'user', id, { username: user.username, deltaCents: delta, balanceAfterCents: after, note: input.note });
      return row;
    });
    res.json(result);
  });
  // Bot credit: only given or taken here. It buys bot hosting and nothing else, and no deposit ever adds to it.
  router.post('/:id/bot-credit', allow('balances'), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ amount: money, direction: z.enum(['credit','debit']), note: z.string().trim().min(1).max(1000),
      idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/) }).strict().parse(req.body);
    const amount = toCents(input.amount);
    if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    const result = await transaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.idempotencyKey]);
      const previous = await client.query('SELECT * FROM bot_credit_transactions WHERE idempotency_key=$1', [input.idempotencyKey]);
      const delta = input.direction === 'credit' ? amount : -amount;
      if (previous.rows[0]) {
        const row = previous.rows[0];
        if (row.user_id !== id || Number(row.delta_cents) !== delta || row.note !== input.note) throw new ApiError(409, 'Idempotency key already used for another operation');
        return row;
      }
      const user = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id]));
      const after = balanceAfter(user.bot_credit_cents, amount, input.direction);
      await client.query('UPDATE users SET bot_credit_cents=$2,updated_at=now() WHERE id=$1', [id, after]);
      const row = one(await client.query('INSERT INTO bot_credit_transactions(id,user_id,delta_cents,balance_after_cents,idempotency_key,note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [randomUUID(), id, delta, after, input.idempotencyKey, input.note]));
      await audit(client, req, 'bot_credit_adjust', 'user', id, { username: user.username, deltaCents: delta, botCreditAfterCents: after, note: input.note });
      return row;
    });
    res.json(result);
  });
  router.get('/:id/bot-credit', async (req, res) => {
    const id = idSchema.parse(req.params.id); const p = pagination(req.query);
    one(await pool.query('SELECT id FROM users WHERE id=$1', [id]));
    const count = await pool.query('SELECT count(*) AS total FROM bot_credit_transactions WHERE user_id=$1', [id]);
    const result = await pool.query('SELECT * FROM bot_credit_transactions WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3', [id, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.get('/:id/transactions', async (req, res) => {
    const id = idSchema.parse(req.params.id); const p = pagination(req.query);
    one(await pool.query('SELECT id FROM users WHERE id=$1', [id]));
    const count = await pool.query('SELECT count(*) AS total FROM balance_transactions WHERE user_id=$1', [id]);
    const result = await pool.query('SELECT * FROM balance_transactions WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3', [id, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  // Every plan with this seller's special price, if any.
  router.get('/:id/prices', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const result = await pool.query(`SELECT pl.id AS plan_id,pr.id AS product_id,pr.name AS product_name,pl.label,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.cost_cents,cp.price_cents AS custom_price_cents
      FROM product_plans pl JOIN products pr ON pr.id=pl.product_id LEFT JOIN custom_prices cp ON cp.plan_id=pl.id AND cp.user_id=$1
      ORDER BY pr.name,pr.id,pl.position,pl.cost_cents,pl.created_at`, [id]);
    // The supplier's price is for the main admin only.
    res.json({ data: req.admin.role === 'admin' ? result.rows : result.rows.map(({ cost_cents, ...row }) => row) });
  });
  router.put('/:id/prices', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    // silent: the admin's "Silent update" switch. Without it the user, and nobody else, is told when the price they pay changed.
    const input = z.object({ planId: idSchema, price: money.nullable(), silent: z.boolean().optional() }).strict().parse(req.body);
    if (req.admin.role !== 'admin' && !req.admin.permissions.includes('balances')) throw new ApiError(403, 'You do not have access to change balances');
    const told = await transaction(pool, async client => {
      const user = one(await client.query('SELECT id,username,status,tier,at_cost,parent_id,use_parent_price FROM users WHERE id=$1 FOR UPDATE', [id]));
      const plan = one(await client.query('SELECT id,cost_cents FROM product_plans WHERE id=$1', [input.planId]));
      const cost = Number(plan.cost_cents ?? 0);
      if (input.price !== null && toCents(input.price) < cost) throw new ApiError(400, req.admin.role === 'admin' ? `This price is below your cost ($${(cost / 100).toFixed(2)}). You would lose money on every sale.` : 'This price is below the lowest allowed price for this plan.');
      // A sub-seller hears about prices from their seller only (shop-news.js), so the admin's change is never announced to them.
      const tell = !input.silent && !user.parent_id;
      const before = tell ? await ownPrices(client, user, [input.planId]) : [];
      // A seller's special price moves what their sub-sellers pay: each of them is told their own old and new price, never the seller's.
      const subs = input.silent ? [] : (await client.query("SELECT * FROM users WHERE parent_id=$1 AND status='active' ORDER BY id", [id])).rows;
      const subBefore = new Map();
      for (const sub of subs) subBefore.set(sub.id, await ownPrices(client, sub, [input.planId]));
      await client.query('DELETE FROM custom_prices WHERE user_id=$1 AND plan_id=$2', [id, input.planId]);
      if (input.price !== null) await client.query('INSERT INTO custom_prices(user_id,plan_id,price_cents) VALUES ($1,$2,$3)', [id, input.planId, toCents(input.price)]);
      await audit(client, req, 'custom_price', 'user', id, { username: user.username, planId: input.planId, price: input.price, ...(input.silent ? { silent: true } : {}) });
      for (const sub of subs) await tellPriceChange(client, sub, subBefore.get(sub.id), await ownPrices(client, sub, [input.planId]));
      return tell ? tellPriceChange(client, user, before, await ownPrices(client, user, [input.planId])) : 0;
    });
    res.json({ ok: true, notified: told > 0 });
  });
  // Secure Access (main admin only): a one-time ticket that opens this account's dashboard without its password and
  // without changing it. Only the hash is stored; the ticket works once, for a minute (auth.js POST /api/auth/access).
  router.post('/:id/secure-access', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Main admin only');
    const token = randomBytes(32).toString('hex');
    const user = await transaction(pool, async client => {
      const row = one(await client.query('SELECT id,username,status FROM users WHERE id=$1', [id]));
      if (row.status !== 'active') throw new ApiError(409, 'This account is banned; unban it to open it');
      await client.query('DELETE FROM access_tokens WHERE expires_at <= now() OR user_id=$1', [id]);
      await client.query('INSERT INTO access_tokens(token_hash,user_id,created_by,expires_at) VALUES ($1,$2,$3,$4)',
        [tokenHash(token), id, req.admin.username, new Date(Date.now() + ACCESS_TOKEN_MS)]);
      await audit(client, req, 'secure_access', 'user', id, { username: row.username });
      return row;
    });
    res.status(201).json({ token, username: user.username, expiresIn: ACCESS_TOKEN_MS / 1000 });
  });
  // Which products this seller can see.
  router.get('/:id/visibility', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const result = await pool.query(`SELECT pr.id,pr.name,pr.active,(h.user_id IS NOT NULL) AS hidden FROM products pr
      LEFT JOIN hidden_products h ON h.product_id=pr.id AND h.user_id=$1 ORDER BY pr.name,pr.id`, [id]);
    res.json({ data: result.rows });
  });
  router.put('/:id/visibility', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ productId: idSchema, hidden: z.boolean() }).strict().parse(req.body);
    await transaction(pool, async client => {
      const user = one(await client.query('SELECT username FROM users WHERE id=$1', [id]));
      await client.query('DELETE FROM hidden_products WHERE user_id=$1 AND product_id=$2', [id, input.productId]);
      if (input.hidden) await client.query('INSERT INTO hidden_products(user_id,product_id) VALUES ($1,$2)', [id, input.productId]);
      await audit(client, req, 'product_visibility', 'user', id, { username: user.username, ...input });
    });
    res.json({ ok: true });
  });
  return router;
}
