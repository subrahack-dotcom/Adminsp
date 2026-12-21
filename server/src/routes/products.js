import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { audit, idSchema, money, one, paged, pagination, text, toCents } from '../validation.js';
import { readSettings, writeSetting } from '../settings.js';
import { markTold } from '../shop-news.js';

export const SOURCE_IDS = ['stock','upstream','bantibhaiya','haxxcker','license','apex','seller','elitehaxx','dolphin'];
// The Products list and its "delete all" share one match: the search text ($1) and, when given, one key source ($2).
const MATCH = '(strpos(lower(name),$1)>0 OR strpos(lower(badge),$1)>0) AND ($2::text IS NULL OR source=$2)';
const sourceFilter = z.enum(SOURCE_IDS).optional();
const planSchema = z.object({ id: idSchema.optional(), label: z.string().trim().min(1).max(60), price: money,
  resellerPrice: money.nullable().optional(), proPrice: money.nullable().optional(), sourcePlanId: z.string().trim().max(100).default('') }).strict();
const fields = { name: text, badge: z.string().trim().max(60), source: z.enum(SOURCE_IDS), sourceRef: z.string().trim().max(100),
  active: z.boolean(), resetEnabled: z.boolean(), plans: z.array(planSchema).min(1).max(30) };

// Supplier details (cost, ids) are for the main admin only; managers get the product without them.
async function withPlans(db, products, owner = true) {
  if (!products.length) return [];
  const plans = await db.query(`SELECT pl.*,(SELECT count(*) FROM stock_keys s WHERE s.plan_id=pl.id AND s.sale_id IS NULL) AS stock
    FROM product_plans pl WHERE pl.product_id = ANY($1) ORDER BY pl.position,pl.created_at`, [products.map(p => p.id)]);
  const plansOf = id => plans.rows.filter(pl => pl.product_id === id).map(pl => { if (owner) return pl; const { cost_cents, source_plan_id, auto_load_skip, ...rest } = pl; return rest; });
  return products.map(p => ({ id: p.id, name: p.name, badge: p.badge, source: p.source, ...(owner ? { source_ref: p.source_ref } : {}), active: p.active,
    reset_enabled: p.reset_enabled, created_at: p.created_at, plans: plansOf(p.id) }));
}
async function savePlans(client, productId, plans) {
  const keep = plans.filter(p => p.id).map(p => p.id);
  const existing = (await client.query('SELECT id FROM product_plans WHERE product_id=$1', [productId])).rows.map(r => r.id);
  if (keep.some(id => !existing.includes(id))) throw new ApiError(400, 'A plan does not belong to this product');
  for (const id of existing.filter(id => !keep.includes(id))) await client.query('DELETE FROM product_plans WHERE id=$1', [id]);
  let position = 0;
  for (const plan of plans) {
    const values = [plan.label, toCents(plan.price), plan.resellerPrice ? toCents(plan.resellerPrice) : null, plan.sourcePlanId, position++, plan.proPrice ? toCents(plan.proPrice) : null];
    if (plan.id) await client.query('UPDATE product_plans SET label=$2,price_cents=$3,reseller_price_cents=$4,source_plan_id=$5,position=$6,pro_price_cents=$7 WHERE id=$1', [plan.id, ...values]);
    else await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,reseller_price_cents,source_plan_id,position,pro_price_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), productId, ...values]);
  }
}

// Individual margins are saved per plan id; a deleted plan's margin goes with it so it cannot come back on a later plan.
async function dropPlanMargins(client, planIds) {
  if (!planIds.length) return;
  for (const [lock, key] of [['upstream-settings', 'upstream_plan_margins'], ['banti-settings', 'banti_plan_margins']]) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lock]);
    const saved = (await readSettings(client, [key]))[key] ?? {};
    const kept = Object.fromEntries(Object.entries(saved).filter(([id]) => !planIds.includes(id)));
    if (Object.keys(kept).length !== Object.keys(saved).length) await writeSetting(client, key, kept);
  }
}
async function deleteProducts(client, ids) {
  const plans = (await client.query('SELECT id FROM product_plans WHERE product_id = ANY($1::uuid[])', [ids])).rows.map(r => r.id);
  const gone = await client.query('DELETE FROM products WHERE id = ANY($1::uuid[]) RETURNING id,name', [ids]);
  await dropPlanMargins(client, plans);
  return gone.rows;
}

export function productsRouter(pool) {
  const router = Router();
  const getProduct = async id => (await withPlans(pool, [one(await pool.query('SELECT * FROM products WHERE id=$1', [id]))]))[0];
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    // source=<id> lists only the products of one key source (Parent shop, Bantibhaiya Shop, Own stock, ...).
    const source = sourceFilter.parse(req.query.source);
    const filter = `WHERE ${MATCH}`, values = [p.q.toLowerCase(), source ?? null];
    const count = await pool.query(`SELECT count(*) AS total FROM products ${filter}`, values);
    const result = await pool.query(`SELECT * FROM products ${filter} ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`, [...values, p.limit, p.offset]);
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
        [id, input.name ?? old.name, input.badge ?? old.badge, input.source ?? old.source, input.sourceRef ?? old.source_ref, input.active ?? old.active, input.resetEnabled ?? old.reset_enabled]);
      if (input.plans) await savePlans(client, id, input.plans);
      if (silent && input.plans) await markTold(client, (await client.query('SELECT id FROM product_plans WHERE product_id=$1', [id])).rows.map(r => r.id));
      const action = input.active !== undefined && Object.keys(input).length === 1 ? (input.active ? 'product_enable' : 'product_disable')
        : input.resetEnabled !== undefined && Object.keys(input).length === 1 ? 'reset_control' : 'product_update';
      await audit(client, req, action, 'product', id, { name: input.name ?? old.name, ...(silent ? { silent: true } : {}) });
    });
    res.json(await getProduct(id));
  });
  // Exception list of the automatic Load (main admin only): an excepted plan is not updated by it and nobody is told (price-exceptions.js).
  router.post('/plans/:planId/auto-load', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Main admin only');
    const planId = idSchema.parse(req.params.planId);
    const { skip } = z.object({ skip: z.boolean() }).strict().parse(req.body);
    await transaction(pool, async client => {
      const plan = one(await client.query('UPDATE product_plans SET auto_load_skip=$2 WHERE id=$1 RETURNING id,label', [planId, skip]));
      await audit(client, req, skip ? 'plan_auto_load_off' : 'plan_auto_load_on', 'plan', planId, { label: plan.label });
    });
    res.json({ ok: true, skip });
  });
  // The website's SAVE CHANGES: every changed lock in one request (owner's rule: never one request per lock).
  router.post('/plan-locks', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Main admin only');
    const { plans } = z.object({ plans: z.array(z.object({ id: idSchema, skip: z.boolean() }).strict()).min(1).max(500) }).strict().parse(req.body);
    await transaction(pool, async client => {
      for (const skip of [true, false]) {
        const ids = plans.filter(p => p.skip === skip).map(p => p.id);
        if (ids.length) await client.query('UPDATE product_plans SET auto_load_skip=$2 WHERE id = ANY($1::uuid[])', [ids, skip]);
      }
      await audit(client, req, 'plan_auto_load_locks', 'plan', null, { locked: plans.filter(p => p.skip).length, unlocked: plans.filter(p => !p.skip).length });
    });
    res.json({ ok: true, saved: plans.length });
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
  // Deletes the ticked products, or with all:true every product matching the search and the source filter (every product when both are empty).
  router.post('/bulk-delete', async (req, res) => {
    const input = z.object({ ids: z.array(idSchema).min(1).max(5000).optional(), all: z.literal(true).optional(), q: z.string().trim().max(200).optional(), source: sourceFilter }).strict()
      .refine(v => Boolean(v.ids) !== Boolean(v.all), 'Choose the products to delete').parse(req.body);
    const deleted = await transaction(pool, async client => {
      const q = (input.q ?? '').toLowerCase();
      const ids = input.ids ?? (await client.query(`SELECT id FROM products WHERE ${MATCH}`, [q, input.source ?? null])).rows.map(r => r.id);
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
    const count = await pool.query('SELECT count(*) AS total FROM stock_keys WHERE plan_id=$1 AND sale_id IS NULL', [planId]);
    const result = await pool.query('SELECT id,key_text,created_at FROM stock_keys WHERE plan_id=$1 AND sale_id IS NULL ORDER BY created_at,id LIMIT $2 OFFSET $3', [planId, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/', async (req, res) => {
    const input = z.object({ planId: idSchema, keys: z.array(z.string().trim().min(1).max(500)).min(1).max(500) }).strict().parse(req.body);
    const keys = [...new Set(input.keys)];
    const added = await transaction(pool, async client => {
      one(await client.query('SELECT id FROM product_plans WHERE id=$1 FOR UPDATE', [input.planId]));
      const existing = new Set((await client.query('SELECT key_text FROM stock_keys WHERE plan_id=$1 AND key_text = ANY($2)', [input.planId, keys])).rows.map(r => r.key_text));
      const fresh = keys.filter(k => !existing.has(k));
      // Keys sell in the order they were pasted, so each gets its own timestamp.
      const started = Date.now();
      for (const [index, key] of fresh.entries()) await client.query('INSERT INTO stock_keys(id,plan_id,key_text,created_at) VALUES ($1,$2,$3,$4)', [randomUUID(), input.planId, key, new Date(started + index)]);
      await audit(client, req, 'stock_add', 'plan', input.planId, { added: fresh.length });
      return fresh.length;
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
