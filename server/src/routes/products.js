import { Router } from 'express';
import { rememberPlans, rememberProducts } from '../deleted-products.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { audit, idSchema, money, one, paged, pagination, text, toCents } from '../validation.js';
import { markTold } from '../shop-news.js';

export const SOURCE_IDS = ['stock','upstream','bantibhaiya','haxxcker','license','apex','seller','elitehaxx','dolphin'];
// The Products list and its "select all" share one match: the search text ($1), one key source ($2, when given) and only the products not in the shop ($3).
const MATCH = '(strpos(lower(name),$1)>0 OR strpos(lower(badge),$1)>0) AND ($2::text IS NULL OR source=$2) AND ($3::boolean IS FALSE OR NOT active)';
const sourceFilter = z.enum(SOURCE_IDS).optional();
// The ticked products, or with all:true every product the search and the filters match.
const picking = { ids: z.array(idSchema).min(1).max(5000).optional(), all: z.literal(true).optional(), q: z.string().trim().max(200).optional(), source: sourceFilter, hidden: z.literal(true).optional() };
const pickedIds = async (client, input) => input.ids ?? (await client.query(`SELECT id FROM products WHERE ${MATCH}`, [(input.q ?? '').toLowerCase(), input.source ?? null, Boolean(input.hidden)])).rows.map(r => r.id);
const planSchema = z.object({ id: idSchema.optional(), label: z.string().trim().min(1).max(60), price: money,
  resellerPrice: money.nullable().optional(), proPrice: money.nullable().optional(), sourcePlanId: z.string().trim().max(100).default('') }).strict();
const fields = { name: text, badge: z.string().trim().max(60), source: z.enum(SOURCE_IDS), sourceRef: z.string().trim().max(100),
  active: z.boolean(), resetEnabled: z.boolean(), plans: z.array(planSchema).min(1).max(30) };

// The keys of a plan (pl) that a sale can give: every key of an own-stock product; on a supplier product only the keys added as
// Your stock (owner's rule 2026-12-29, see orders.js). Keys left on a product from before it was linked to a supplier are not counted.
const SELLABLE = "(s.your_stock OR (SELECT p.source FROM products p WHERE p.id=pl.product_id)='stock')";
// Supplier details (cost, ids) are for the main admin only; managers get the product without them.
async function withPlans(db, products, owner = true) {
  if (!products.length) return [];
  const plans = await db.query(`SELECT pl.*,(SELECT count(*) FROM stock_keys s WHERE s.plan_id=pl.id AND s.sale_id IS NULL AND ${SELLABLE}) AS stock
    FROM product_plans pl WHERE pl.product_id = ANY($1) ORDER BY pl.position,pl.cost_cents,pl.created_at`, [products.map(p => p.id)]);
  const plansOf = id => plans.rows.filter(pl => pl.product_id === id).map(pl => { if (owner) return pl; const { cost_cents, source_plan_id, margins, ...rest } = pl; return rest; });
  return products.map(p => ({ id: p.id, name: p.name, badge: p.badge, source: p.source, ...(owner ? { source_ref: p.source_ref } : {}), active: p.active,
    // Why it is not in the shop: the admin hid it, the supplier no longer offers it (hideGone), or it waits for the first default margin.
    off: p.active ? null : p.gone_at ? 'supplier' : p.awaiting_margin ? 'margin' : 'admin', reset_enabled: p.reset_enabled, created_at: p.created_at, plans: plansOf(p.id) }));
}
async function savePlans(client, productId, plans) {
  const keep = plans.filter(p => p.id).map(p => p.id);
  const saved = (await client.query("SELECT pl.id,(p.source<>'stock' AND pl.cost_cents>0) AS by_margin FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE pl.product_id=$1", [productId])).rows;
  const existing = saved.map(r => r.id), byMargin = new Set(saved.filter(r => r.by_margin).map(r => r.id));
  if (keep.some(id => !existing.includes(id))) throw new ApiError(400, 'A plan does not belong to this product');
  const dropped = existing.filter(id => !keep.includes(id));
  await rememberPlans(client, dropped);
  for (const id of dropped) await client.query('DELETE FROM product_plans WHERE id=$1', [id]);
  let position = 0;
  for (const plan of plans) {
    const values = [plan.label, toCents(plan.price), plan.resellerPrice ? toCents(plan.resellerPrice) : null, plan.sourcePlanId, position++, plan.proPrice ? toCents(plan.proPrice) : null];
    // Pricing by margin only (margins.js): a plan with a supplier price gets its prices from the margins, never from this form.
    if (byMargin.has(plan.id)) await client.query('UPDATE product_plans SET label=$2,source_plan_id=$3,position=$4 WHERE id=$1', [plan.id, plan.label, plan.sourcePlanId, position - 1]);
    else if (plan.id) await client.query('UPDATE product_plans SET label=$2,price_cents=$3,reseller_price_cents=$4,source_plan_id=$5,position=$6,pro_price_cents=$7 WHERE id=$1', [plan.id, ...values]);
    else await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,reseller_price_cents,source_plan_id,position,pro_price_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), productId, ...values]);
  }
}

/**
 * Owner's rule (2026-12-31): the admin hides products from the shop, and no Load, by hand or automatic, shows them again. Hidden by the admin is
 * active=false with neither gone_at (the Load would show it when the supplier has it again) nor awaiting_margin (the first default margin would).
 */
const setShown = async (client, ids, show) => (await client.query(show
  ? 'UPDATE products SET active=true,awaiting_margin=false,updated_at=now() WHERE id = ANY($1::uuid[]) AND NOT active RETURNING name'
  : 'UPDATE products SET active=false,awaiting_margin=false,gone_at=NULL,updated_at=now() WHERE id = ANY($1::uuid[]) AND (active OR awaiting_margin OR gone_at IS NOT NULL) RETURNING name', [ids])).rows;

async function deleteProducts(client, ids) {
  // A supplier product loaded again later comes back with its margins (deleted-products.js).
  await rememberProducts(client, ids);
  const gone = await client.query('DELETE FROM products WHERE id = ANY($1::uuid[]) RETURNING id,name', [ids]);
  return gone.rows;
}

export function productsRouter(pool) {
  const router = Router();
  const getProduct = async id => (await withPlans(pool, [one(await pool.query('SELECT * FROM products WHERE id=$1', [id]))]))[0];
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    // source=<id> lists only the products of one key source (Parent shop, Bantibhaiya Shop, Own stock, ...).
    const source = sourceFilter.parse(req.query.source);
    const filter = `WHERE ${MATCH}`, values = [p.q.toLowerCase(), source ?? null, req.query.hidden === 'yes'];
    const count = await pool.query(`SELECT count(*) AS total FROM products ${filter}`, values);
    const result = await pool.query(`SELECT * FROM products ${filter} ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`, [...values, p.limit, p.offset]);
    res.json(paged(await withPlans(pool, result.rows, req.admin.role === 'admin'), count, p));
  });
  router.get('/:id', async (req, res) => res.json(await getProduct(idSchema.parse(req.params.id))));
  router.post('/', async (req, res) => {
    const input = z.object({ ...fields, badge: fields.badge.default(''), source: fields.source.default('stock'), sourceRef: fields.sourceRef.default(''),
      active: fields.active.default(true), resetEnabled: fields.resetEnabled.default(false) }).strict().parse(req.body);
    const id = randomUUID();
    await transaction(pool, async client => {
      await client.query('INSERT INTO products(id,name,sku,badge,source,source_ref,active,reset_enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, input.name, id, input.badge, input.source, input.sourceRef, input.active, input.resetEnabled]);
      await savePlans(client, id, input.plans);
      await audit(client, req, 'product_create', 'product', id, { name: input.name });
    });
    res.status(201).json(await getProduct(id));
  });
  router.patch('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    // silent: the admin's "Silent update" switch; the prices saved here are not announced to anyone (shop-news.js).
    const { silent, ...input } = z.object({ ...fields, silent: z.boolean() }).partial().strict().refine(v => Object.keys(v).some(k => k !== 'silent')).parse(req.body);
    await transaction(pool, async client => {
      const old = one(await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [id]));
      await client.query('UPDATE products SET name=$2,badge=$3,source=$4,source_ref=$5,active=$6,reset_enabled=$7,updated_at=now() WHERE id=$1',
        [id, input.name ?? old.name, input.badge ?? old.badge, input.source ?? old.source, input.sourceRef ?? old.source_ref, old.active, input.resetEnabled ?? old.reset_enabled]);
      if (input.active !== undefined) await setShown(client, [id], input.active);
      if (input.plans) await savePlans(client, id, input.plans);
      if (silent && input.plans) await markTold(client, (await client.query('SELECT id FROM product_plans WHERE product_id=$1', [id])).rows.map(r => r.id));
      const action = input.active !== undefined && Object.keys(input).length === 1 ? (input.active ? 'product_enable' : 'product_disable')
        : input.resetEnabled !== undefined && Object.keys(input).length === 1 ? 'reset_control' : 'product_update';
      await audit(client, req, action, 'product', id, { name: input.name ?? old.name, ...(silent ? { silent: true } : {}) });
    });
    res.json(await getProduct(id));
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = (await deleteProducts(client, [id]))[0];
      if (!row) throw new ApiError(404, 'Record not found');
      await audit(client, req, 'product_delete', 'product', id, { name: row.name });
    });
    res.status(204).end();
  });
  // Hides or shows many products at once.
  router.post('/visibility', async (req, res) => {
    const input = z.object({ ...picking, show: z.boolean() }).strict().refine(v => Boolean(v.ids) !== Boolean(v.all), 'Choose the products first').parse(req.body);
    const changed = await transaction(pool, async client => {
      const done = await setShown(client, await pickedIds(client, input), input.show);
      if (done.length) await audit(client, req, input.show ? 'product_enable' : 'product_disable', 'product', null, { changed: done.length, names: done.slice(0, 20).map(r => r.name) });
      return done.length;
    });
    res.json({ changed });
  });
  // Deletes the ticked products, or with all:true every product the search and the filters match (every product when there are none).
  router.post('/bulk-delete', async (req, res) => {
    const input = z.object(picking).strict()
      .refine(v => Boolean(v.ids) !== Boolean(v.all), 'Choose the products to delete').parse(req.body);
    const deleted = await transaction(pool, async client => {
      const ids = await pickedIds(client, input);
      const gone = ids.length ? await deleteProducts(client, ids) : [];
      await audit(client, req, 'product_bulk_delete', 'product', null, { deleted: gone.length, names: gone.slice(0, 20).map(r => r.name) });
      return gone.length;
    });
    res.json({ deleted });
  });
  // Sellers who pay a special price for any plan of this product.
  router.get('/:id/custom-prices', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const result = await pool.query(`SELECT u.id AS user_id,u.username,pl.id AS plan_id,pl.label,pl.price_cents,cp.price_cents AS custom_price_cents
      FROM custom_prices cp JOIN product_plans pl ON pl.id=cp.plan_id JOIN users u ON u.id=cp.user_id WHERE pl.product_id=$1 ORDER BY u.username,pl.position`, [id]);
    res.json({ data: result.rows });
  });
  return router;
}

// Keys the owner adds by hand; each is sold once.
export function stockRouter(pool) {
  const router = Router();
  router.get('/summary', async (req, res) => {
    const result = await pool.query('SELECT count(*) AS total FROM stock_keys WHERE sale_id IS NULL');
    res.json({ left: Number(result.rows[0].total) });
  });
  router.get('/', async (req, res) => {
    const p = pagination(req.query); const planId = idSchema.parse(req.query.planId);
    const from = `FROM stock_keys s JOIN product_plans pl ON pl.id=s.plan_id WHERE s.plan_id=$1 AND s.sale_id IS NULL AND ${SELLABLE}`;
    const count = await pool.query(`SELECT count(*) AS total ${from}`, [planId]);
    const result = await pool.query(`SELECT s.id,s.key_text,s.created_at ${from} ORDER BY s.created_at,s.id LIMIT $2 OFFSET $3`, [planId, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/', async (req, res) => {
    const input = z.object({ planId: idSchema, keys: z.array(z.string().trim().min(1).max(500)).min(1).max(500) }).strict().parse(req.body);
    const keys = [...new Set(input.keys)];
    const added = await transaction(pool, async client => {
      const plan = one(await client.query('SELECT pl.id,pl.needs_guild_id,(SELECT p.source FROM products p WHERE p.id=pl.product_id) AS source FROM product_plans pl WHERE pl.id=$1 FOR UPDATE', [input.planId]));
      // Your stock: keys added to a supplier plan are marked, so only they are sold before the supplier's API is asked.
      const yours = plan.source !== 'stock';
      if (yours && plan.needs_guild_id) throw new ApiError(400, 'This plan takes a Guild ID and delivers no key, so it has no stock');
      // A key left unused on this plan from before it was linked to a supplier, typed again now: it becomes Your stock instead of a duplicate.
      const revived = yours ? (await client.query('UPDATE stock_keys SET your_stock=true WHERE plan_id=$1 AND key_text = ANY($2) AND sale_id IS NULL AND NOT your_stock RETURNING key_text', [input.planId, keys])).rows.map(r => r.key_text) : [];
      const existing = new Set((await client.query('SELECT key_text FROM stock_keys WHERE plan_id=$1 AND key_text = ANY($2)', [input.planId, keys])).rows.map(r => r.key_text));
      const fresh = keys.filter(k => !existing.has(k));
      // Keys sell in the order they were pasted, so each gets its own timestamp.
      const started = Date.now();
      for (const [index, key] of fresh.entries()) await client.query('INSERT INTO stock_keys(id,plan_id,key_text,created_at,your_stock) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), input.planId, key, new Date(started + index), yours]);
      await audit(client, req, 'stock_add', 'plan', input.planId, { added: fresh.length + revived.length });
      return fresh.length + revived.length;
    });
    res.status(201).json({ added, skipped: keys.length - added });
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = one(await client.query('DELETE FROM stock_keys WHERE id=$1 AND sale_id IS NULL RETURNING plan_id', [id]));
      await audit(client, req, 'stock_remove', 'plan', row.plan_id);
    });
    res.status(204).end();
  });
  return router;
}
