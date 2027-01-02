import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { marginSchema } from '../margins.js';
import { pricing } from '../pricing.js';
import { freeName, matchShared, readShareCode, relinkPresetPrices, shareInput, sharedPrices, withCodes } from '../preset-share.js';
import { ownPrices, tellNewForSubs, tellPriceChange } from '../shop-news.js';
import { hashPassword } from '../security.js';
import { subPaymentSettingsRoutes, takeBackLimit } from '../sub-funds.js';
import { syncOwnerBots } from '../bot/online.js';
import { audit, balanceAfter, banReason, idSchema, money, nextBanReason, one, paged, pagination, passwordSchema, subShown, toCents } from '../validation.js';

export const MAX_SUB_SELLERS = 50;
const pricesSchema = z.object({ prices: z.array(z.object({ planId: idSchema, price: money.nullable() }).strict()).min(1).max(1000) }).strict();
export const MAX_PRICE_PRESETS = 30;
const presetSchema = z.object({ name: z.string().trim().min(1).max(40), prices: z.array(z.object({ planId: idSchema, price: money }).strict()).min(1).max(1000) }).strict();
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
      ORDER BY pr.created_at DESC,pr.id,pl.position,pl.cost_cents,pl.created_at`, [me.id]);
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

  // A sub-seller is told about a price only when their own seller changed it (owner's rule): `work` is that change, and
  // each of `subs` whose price is different afterwards gets their own "Price update". It shows the sub-seller's own old and
  // new price and nothing else, so the seller's buying price is never given away.
  async function tellSubs(client, subs, planIds, work) {
    const before = new Map();
    for (const sub of subs) before.set(sub.id, await ownPrices(client, sub, planIds));
    const result = await work();
    for (const sub of subs) await tellPriceChange(client, sub, before.get(sub.id), await ownPrices(client, sub, planIds));
    return result;
  }
  router.get('/', async (req, res) => {
    const p = pagination(req.query); const me = req.me.id;
    const count = await pool.query('SELECT count(*) AS total FROM users WHERE parent_id=$1', [me]);
    const result = await pool.query(`SELECT u.id,u.username,u.status,u.ban_reason,u.balance_cents,u.api_enabled,u.can_add_funds,u.use_parent_price,u.created_at,
      u.locked_start_cents,(SELECT count(*) FROM key_sales s WHERE s.user_id=u.id) AS keys,
      (SELECT COALESCE(sum(s.price_cents),0) FROM key_sales s WHERE s.user_id=u.id)
        +(SELECT COALESCE(sum(o.price_cents),0) FROM purchase_orders o WHERE o.user_id=u.id AND o.guild_id IS NOT NULL AND o.status='completed') AS spent_cents,
      (SELECT count(*) FROM custom_prices c WHERE c.user_id=u.id) AS special_prices
      FROM users u WHERE u.parent_id=$1 ORDER BY u.created_at DESC,u.id LIMIT $2 OFFSET $3`, [me, p.limit, p.offset]);
    // A Glory order delivers no key, so its bonus is added from the orders (as on the seller's home).
    const bonus = await pool.query(`SELECT (SELECT COALESCE(sum(bonus_cents),0) FROM key_sales WHERE bonus_user_id=$1)
      +(SELECT COALESCE(sum(bonus_cents),0) FROM purchase_orders WHERE bonus_user_id=$1 AND guild_id IS NOT NULL AND status='completed') AS earned`, [me]);
    const sold = await pool.query('SELECT count(*) AS total FROM key_sales s JOIN users u ON u.id=s.user_id WHERE u.parent_id=$1', [me]);
    res.json({ ...paged(result.rows.map(row => ({ ...row, keys: Number(row.keys), special_prices: Number(row.special_prices) })), count, p),
      max: MAX_SUB_SELLERS, margin: req.me.sub_margin ?? null, bonus_cents: String(bonus.rows[0].earned), sub_keys: Number(sold.rows[0].total) });
  });
  subPaymentSettingsRoutes(router, pool);
  // One default margin for all sub-sellers (owner's rule 2026-12-27): a percentage or a fixed amount in dollars, added to the
  // seller's own price on every product. A special price or a default price for a plan still wins; null removes the margin.
  router.get('/default-margin', async (req, res) => res.json({ margin: req.me.sub_margin ?? null }));
  router.put('/default-margin', async (req, res) => {
    const { margin } = z.object({ margin: marginSchema.nullable() }).strict().parse(req.body);
    await transaction(pool, async client => {
      const subs = (await client.query('SELECT * FROM users WHERE parent_id=$1 ORDER BY id FOR UPDATE', [req.me.id])).rows;
      await tellSubs(client, subs, null, () => client.query('UPDATE users SET sub_margin=$2::jsonb,updated_at=now() WHERE id=$1', [req.me.id, margin === null ? null : JSON.stringify(margin)]));
      await audit(client, req, 'sub_default_margin', 'user', req.me.id, { margin });
    });
    res.json({ margin });
  });
  // Products for sub-sellers (owner's rule 2027-01-02): a product new in the shop stays hidden from the seller's sub-sellers until the
  // seller shows it here, after setting their margin or prices. `is_new` = the seller has not decided yet. Only the products the
  // seller can see themselves are listed; the choice is the seller's own and never changes a price.
  const subProducts = async (db, me) => (await db.query(`SELECT pr.id,pr.name,pr.disabled,${subShown('u', 'pr')} AS shown,
      (x.product_id IS NULL AND pr.created_at > u.sub_hold_from) AS is_new
    FROM products pr JOIN users u ON u.id=$1 LEFT JOIN sub_product_shows x ON x.user_id=u.id AND x.product_id=pr.id
    WHERE pr.active=true AND pr.source IN ('upstream','stock','bantibhaiya')
      AND NOT EXISTS (SELECT 1 FROM hidden_products h WHERE h.product_id=pr.id AND h.user_id=$1)
    ORDER BY is_new DESC,pr.name,pr.id`, [me.id])).rows;
  router.get('/products', async (req, res) => res.json({ data: await subProducts(pool, req.me) }));
  router.put('/products', async (req, res) => {
    const { items } = z.object({ items: z.array(z.object({ productId: idSchema, shown: z.boolean() }).strict()).min(1).max(500) }).strict().parse(req.body);
    const data = await transaction(pool, async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.me.id]);
      const mine = new Map((await subProducts(client, req.me)).map(p => [p.id, p]));
      const opened = [];
      for (const item of items) {
        const product = mine.get(item.productId);
        if (!product) throw new ApiError(404, 'Record not found');
        await client.query(`INSERT INTO sub_product_shows(user_id,product_id,shown) VALUES ($1,$2,$3)
          ON CONFLICT(user_id,product_id) DO UPDATE SET shown=$3,updated_at=now()`, [req.me.id, product.id, item.shown]);
        if (item.shown && !product.shown && !product.disabled) opened.push(product.name);
      }
      await tellNewForSubs(client, req.me.id, [...new Set(opened)]);
      await audit(client, req, 'sub_products_shown', 'user', req.me.id, { shown: items.filter(i => i.shown).length, hidden: items.filter(i => !i.shown).length });
      return subProducts(client, req.me);
    });
    res.json({ data });
  });
  router.get('/default-prices', async (req, res) => res.json({ data: await listPrices(pool, req.me, 'sub_default_prices', req.me.id) }));
  router.put('/default-prices', async (req, res) => {
    const { prices } = pricesSchema.parse(req.body);
    await transaction(pool, async client => {
      const subs = (await client.query('SELECT * FROM users WHERE parent_id=$1 ORDER BY id FOR UPDATE', [req.me.id])).rows;
      await tellSubs(client, subs, prices.map(item => item.planId), () => savePrices(client, req.me, 'sub_default_prices', req.me.id, prices));
      await audit(client, req, 'sub_default_prices', 'user', req.me.id, { count: prices.length });
    });
    res.json({ data: await listPrices(pool, req.me, 'sub_default_prices', req.me.id) });
  });
  // Saved price lists ("presets"): owned by the seller, so they outlive any sub-seller. Using one only fills the
  // price boxes in the website; the prices still go through savePrices, which refuses anything below the seller's price.
  const presetOf = async (db, req) => one(await db.query('SELECT id,name FROM sub_price_presets WHERE id=$1 AND user_id=$2', [idSchema.parse(req.params.id), req.me.id]));
  // A saved price remembers its product and plan name too: after a product was deleted and loaded again, `relink` points it at the new plan.
  const relink = () => relinkPresetPrices(pool, 'sub_price_preset_prices');
  router.get('/presets', async (req, res) => {
    await relink();
    const rows = await pool.query(`SELECT p.id,p.name,p.share_code,(SELECT count(*) FROM sub_price_preset_prices x WHERE x.preset_id=p.id) AS plans
      FROM sub_price_presets p WHERE p.user_id=$1 ORDER BY lower(p.name)`, [req.me.id]);
    res.json({ data: (await withCodes(pool, 'sub', rows.rows)).map(row => ({ ...row, plans: Number(row.plans) })), max: MAX_PRICE_PRESETS });
  });
  // Saving under a name that already exists replaces that preset's prices.
  router.post('/presets', async (req, res) => {
    const input = presetSchema.parse(req.body);
    const saved = await transaction(pool, async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.me.id]);
      const plans = new Map((await plansFor(client, req.me)).map(row => [row.plan.id, row]));
      const prices = new Map();
      for (const item of input.prices) {
        const row = plans.get(item.planId);
        if (!row) throw new ApiError(404, 'Record not found');
        const cents = toCents(item.price);
        if (cents < row.own) throw new ApiError(400, `${row.plan.product_name} ${row.plan.label}: the price cannot be lower than your own price`);
        prices.set(item.planId, cents);
      }
      let id = (await client.query('SELECT id FROM sub_price_presets WHERE user_id=$1 AND lower(name)=lower($2)', [req.me.id, input.name])).rows[0]?.id;
      if (id) {
        await client.query('UPDATE sub_price_presets SET name=$2,updated_at=now() WHERE id=$1', [id, input.name]);
        await client.query('DELETE FROM sub_price_preset_prices WHERE preset_id=$1', [id]);
      } else {
        const count = await client.query('SELECT count(*) AS total FROM sub_price_presets WHERE user_id=$1', [req.me.id]);
        if (Number(count.rows[0].total) >= MAX_PRICE_PRESETS) throw new ApiError(409, `You can save up to ${MAX_PRICE_PRESETS} presets. Delete one first.`);
        id = randomUUID();
        await client.query('INSERT INTO sub_price_presets(id,user_id,name) VALUES ($1,$2,$3)', [id, req.me.id, input.name]);
      }
      for (const [planId, cents] of prices) await client.query('INSERT INTO sub_price_preset_prices(preset_id,plan_id,price_cents,product_name,plan_label) VALUES ($1,$2,$3,$4,$5)', [id, planId, cents, plans.get(planId).plan.product_name, plans.get(planId).plan.label]);
      await audit(client, req, 'sub_price_preset_save', 'user', req.me.id, { name: input.name, count: prices.size });
      return { id, name: input.name, plans: prices.size };
    });
    res.status(201).json(saved);
  });
  // A preset's code (preset-share.js): pasted here, it adds a copy of that preset, whoever saved it.
  // The copy keeps only the plans this seller can price, and sets nobody's price: it fills the price boxes like any preset.
  router.post('/presets/import', async (req, res) => {
    const code = readShareCode('sub', shareInput.parse(req.body).code);
    await relink();
    const made = await transaction(pool, async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.me.id]);
      const shared = await sharedPrices(client, 'sub', code);
      const plans = (await plansFor(client, req.me)).map(row => ({ id: row.plan.id, product: row.plan.product_name, label: row.plan.label }));
      const rows = matchShared(shared.rows, plans);
      if (!rows.length) throw new ApiError(400, 'None of the plans in this preset are in your shop, so there is nothing to add.');
      const mine = (await client.query('SELECT name FROM sub_price_presets WHERE user_id=$1', [req.me.id])).rows.map(r => r.name);
      if (mine.length >= MAX_PRICE_PRESETS) throw new ApiError(409, `You can save up to ${MAX_PRICE_PRESETS} presets. Delete one first.`);
      const id = randomUUID(); const name = freeName(shared.name, mine);
      await client.query('INSERT INTO sub_price_presets(id,user_id,name) VALUES ($1,$2,$3)', [id, req.me.id, name]);
      for (const row of rows) await client.query('INSERT INTO sub_price_preset_prices(preset_id,plan_id,price_cents,product_name,plan_label) VALUES ($1,$2,$3,$4,$5)', [id, row.plan.id, row.price_cents, row.plan.product, row.plan.label]);
      await audit(client, req, 'sub_price_preset_import', 'user', req.me.id, { name, count: rows.length });
      return { id, name, plans: rows.length };
    });
    res.status(201).json(made);
  });
  router.get('/presets/:id', async (req, res) => {
    const preset = await presetOf(pool, req);
    await relink();
    const rows = await pool.query('SELECT plan_id,price_cents FROM sub_price_preset_prices WHERE preset_id=$1', [preset.id]);
    res.json({ ...preset, prices: rows.rows.map(row => ({ plan_id: row.plan_id, price_cents: Number(row.price_cents) })) });
  });
  router.delete('/presets/:id', async (req, res) => {
    await transaction(pool, async client => {
      const preset = await presetOf(client, req);
      await client.query('DELETE FROM sub_price_presets WHERE id=$1', [preset.id]);
      await audit(client, req, 'sub_price_preset_delete', 'user', req.me.id, { name: preset.name });
    });
    res.status(204).end();
  });
  router.get('/:id/prices', async (req, res) => {
    const sub = await subOf(pool, req);
    res.json({ data: await listPrices(pool, req.me, 'custom_prices', sub.id) });
  });
  router.put('/:id/prices', async (req, res) => {
    const { prices } = pricesSchema.parse(req.body);
    const id = await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      await tellSubs(client, [sub], prices.map(item => item.planId), () => savePrices(client, req.me, 'custom_prices', sub.id, prices));
      await audit(client, req, 'sub_seller_prices', 'user', sub.id, { username: sub.username, count: prices.length });
      return sub.id;
    });
    res.json({ data: await listPrices(pool, req.me, 'custom_prices', id) });
  });
  router.patch('/:id', async (req, res) => {
    const input = z.object({ status: z.enum(['active','banned']), banReason, apiEnabled: z.boolean(), canAddFunds: z.boolean(), useParentPrice: z.boolean() })
      .partial().strict().refine(value => Object.keys(value).length > 0).parse(req.body);
    const subId = await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      const save = () => client.query('UPDATE users SET status=$2,api_enabled=$3,can_add_funds=$4,use_parent_price=$5,ban_reason=$6,updated_at=now() WHERE id=$1',
        [sub.id, input.status ?? sub.status, input.apiEnabled ?? sub.api_enabled, input.canAddFunds ?? sub.can_add_funds, input.useParentPrice ?? sub.use_parent_price, nextBanReason(input, sub)]);
      // Switching "Your price" changes what this sub-seller pays, so they are told like after any price their seller sets.
      if (input.useParentPrice !== undefined && input.useParentPrice !== sub.use_parent_price) {
        const before = await ownPrices(client, sub);
        await save();
        await tellPriceChange(client, sub, before, await ownPrices(client, { ...sub, use_parent_price: input.useParentPrice }));
      } else await save();
      await audit(client, req, 'sub_seller_update', 'user', sub.id, { username: sub.username, ...input });
      return sub.id;
    });
    // A banned sub-seller's bots go offline at once; an unban brings them back.
    if (input.status) await syncOwnerBots(req, pool, subId);
    res.json({ ok: true });
  });
  router.post('/:id/password', async (req, res) => {
    const { password } = z.object({ password: passwordSchema }).strict().parse(req.body);
    await transaction(pool, async client => {
      const sub = await subOf(client, req, 'FOR UPDATE');
      await client.query('UPDATE users SET password_hash=$2,totp_secret=NULL,totp_enabled=false,updated_at=now() WHERE id=$1', [sub.id, hashPassword(password)]);
      await client.query('DELETE FROM admin_sessions WHERE actor=$1', [`user:${sub.id}`]);
      // Whoever knew the old password may hold an API key made with it.
      await client.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [sub.id]);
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
        +(SELECT count(*) FROM payment_orders WHERE user_id=$1)+(SELECT count(*) FROM sub_deposits WHERE user_id=$1)
        +(SELECT count(*) FROM purchase_orders WHERE user_id=$1)+(SELECT count(*) FROM hosted_bots WHERE user_id=$1)+(SELECT count(*) FROM hosting_payments WHERE user_id=$1)
        +(SELECT count(*) FROM bot_credit_transactions WHERE user_id=$1) AS total`, [sub.id]);
      if (Number(used.rows[0].total) > 0) throw new ApiError(409, 'This sub-seller has orders, payments or a bot; ban them instead to keep the history');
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
