// A bot owner's own products (owner's rule, 2026-12-16): besides what the shop's API gives, a reseller can add products of their own
// to their bot and upload the keys. A sale gives one uploaded key at once. Nothing is bought from this shop, so the reseller's wallet
// here is not touched; the customer's money stays in the bot as for every other sale.
// The website checks the same rules before sending (src/lib/own-stock.ts); keep the two in step.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { audit, idSchema, one } from '../validation.js';

export const OWN_LIMITS = { products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 };

/** The typed keys as they are stored: one per line, trimmed, empty lines dropped, each once. */
export function cleanKeys(lines) {
  const keys = [...new Set((Array.isArray(lines) ? lines : String(lines ?? '').split(/\r?\n/)).map(k => String(k).trim()).filter(Boolean))];
  if (!keys.length) throw new ApiError(400, 'Paste at least one key, one per line');
  if (keys.length > OWN_LIMITS.upload) throw new ApiError(400, `Add at most ${OWN_LIMITS.upload} keys at a time`);
  if (keys.some(k => k.length > OWN_LIMITS.key_length)) throw new ApiError(400, `A key can be at most ${OWN_LIMITS.key_length} characters long`);
  return keys;
}

/** This bot's own products in the same shape as the shop's catalogue. `stock` is how many unsold keys a plan has; cost is 0 because nothing is bought. */
export async function ownCatalog(db, botId) {
  const products = await db.query('SELECT id,name FROM bot_own_products WHERE bot_id=$1 ORDER BY name,id', [botId]);
  if (!products.rows.length) return [];
  const plans = await db.query(`SELECT pl.id,pl.product_id,pl.label,(SELECT count(*) FROM bot_own_keys k WHERE k.plan_id=pl.id AND k.purchase_id IS NULL) AS stock
    FROM bot_own_plans pl WHERE pl.bot_id=$1 ORDER BY pl.created_at,pl.id`, [botId]);
  return products.rows.map(p => ({ id: p.id, name: p.name, source: 'own', own: true, disabled: false,
    plans: plans.rows.filter(pl => pl.product_id === p.id).map(pl => ({ id: pl.id, label: pl.label, cost_cents: 0, guild: false, own: true, stock: Number(pl.stock) })) }));
}

/** Locks the oldest unsold key of a plan for the purchase being made in this transaction; null when the plan has none left. */
export async function lockOwnKey(client, botId, planId) {
  return (await client.query('SELECT id FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2 AND purchase_id IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED', [botId, planId])).rows[0] ?? null;
}
export const giveOwnKey = (client, keyId, purchaseId) => client.query('UPDATE bot_own_keys SET purchase_id=$2,sold_at=now() WHERE id=$1', [keyId, purchaseId]);
/** The key that was set aside for a purchase, or null. */
export const ownKeyOf = async (db, purchaseId) => (await db.query('SELECT key_text FROM bot_own_keys WHERE purchase_id=$1', [purchaseId])).rows[0]?.key_text ?? null;

const nameInput = z.string().trim().min(1).max(60);
const priceInput = z.number().min(0).max(9999999);
const toPaise = rupees => Math.round(Number(rupees) * 100);
const savePrice = (client, botId, planId, price, reseller) => client.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,$3,$4)
  ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise`, [botId, planId, toPaise(price), toPaise(reseller)]);
// Everything the bot kept about plans or a product that no longer exist.
async function forget(client, botId, planIds, productId = null) {
  await client.query('DELETE FROM bot_plan_prices WHERE bot_id=$1 AND plan_id = ANY($2::uuid[])', [botId, planIds]);
  await client.query('DELETE FROM bot_user_prices WHERE bot_id=$1 AND plan_id = ANY($2::uuid[])', [botId, planIds]);
  if (!productId) return;
  await client.query('DELETE FROM bot_products WHERE bot_id=$1 AND product_id=$2', [botId, productId]);
  await client.query('DELETE FROM bot_category_products cp USING bot_categories c WHERE c.id=cp.category_id AND c.bot_id=$1 AND cp.product_id=$2', [botId, productId]);
}

/** Manage My Shop → Products → My own products. Every route works only on the signed-in seller's own bot (req.bot). */
export function ownStockRoutes(router, pool, { logEvent }) {
  const product = async (bot, id) => one(await pool.query('SELECT * FROM bot_own_products WHERE id=$1 AND bot_id=$2', [idSchema.parse(id), bot.id]));
  const plan = async (bot, id) => one(await pool.query('SELECT pl.*,p.name AS product_name FROM bot_own_plans pl JOIN bot_own_products p ON p.id=pl.product_id WHERE pl.id=$1 AND pl.bot_id=$2', [idSchema.parse(id), bot.id]));
  const taken = error => { if (error?.code === '23505') throw new ApiError(409, 'You already have a product with this name'); throw error; };

  router.get('/ctl/own', async (req, res) => {
    const products = await pool.query('SELECT id,name FROM bot_own_products WHERE bot_id=$1 ORDER BY name,id', [req.bot.id]);
    const plans = await pool.query(`SELECT pl.id,pl.product_id,pl.label,COALESCE(pr.price_paise,0) AS price_paise,
      (SELECT count(*) FROM bot_own_keys k WHERE k.plan_id=pl.id AND k.purchase_id IS NULL) AS stock,
      (SELECT count(*) FROM bot_own_keys k WHERE k.plan_id=pl.id AND k.purchase_id IS NOT NULL) AS sold
      FROM bot_own_plans pl LEFT JOIN bot_plan_prices pr ON pr.bot_id=pl.bot_id AND pr.plan_id=pl.id WHERE pl.bot_id=$1 ORDER BY pl.created_at,pl.id`, [req.bot.id]);
    // hidden: the owner's own Hide switch (bot_products.hidden), the same one the product list below uses.
    const hidden = new Set((await pool.query('SELECT product_id FROM bot_products WHERE bot_id=$1 AND hidden', [req.bot.id])).rows.map(r => r.product_id));
    res.json({ limits: OWN_LIMITS, products: products.rows.map(p => ({ id: p.id, name: p.name, hidden: hidden.has(p.id),
      plans: plans.rows.filter(pl => pl.product_id === p.id).map(pl => ({ id: pl.id, label: pl.label, price: Number(pl.price_paise) / 100, stock: Number(pl.stock), sold: Number(pl.sold) })) })) });
  });
  // A new product starts with its first plan and that plan's selling price; keys are added afterwards.
  router.post('/ctl/own', async (req, res) => {
    const input = z.object({ name: nameInput, label: nameInput, price: priceInput, reseller_price: priceInput.default(0) }).strict().parse(req.body);
    const made = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      if (Number((await client.query('SELECT count(*) AS n FROM bot_own_products WHERE bot_id=$1', [req.bot.id])).rows[0].n) >= OWN_LIMITS.products) throw new ApiError(409, `You can have at most ${OWN_LIMITS.products} products of your own`);
      const row = (await client.query('INSERT INTO bot_own_products(id,bot_id,name) VALUES ($1,$2,$3) RETURNING id,name', [randomUUID(), req.bot.id, input.name])).rows[0];
      const pl = (await client.query('INSERT INTO bot_own_plans(id,bot_id,product_id,label) VALUES ($1,$2,$3,$4) RETURNING id', [randomUUID(), req.bot.id, row.id, input.label])).rows[0];
      await savePrice(client, req.bot.id, pl.id, input.price, input.reseller_price);
      await logEvent(client, req.bot.id, `Own product added: ${input.name} — ${input.label}`);
      await audit(client, req, 'bot_own_product_add', 'hosted_bot', req.bot.id, { name: input.name });
      return { id: row.id, name: row.name, plan_id: pl.id };
    }).catch(taken);
    res.status(201).json(made);
  });
  router.post('/ctl/own/:pid', async (req, res) => {
    const p = await product(req.bot, req.params.pid);
    const { name } = z.object({ name: nameInput }).strict().parse(req.body);
    await pool.query('UPDATE bot_own_products SET name=$2 WHERE id=$1', [p.id, name]).catch(taken);
    res.json({ ok: true });
  });
  router.delete('/ctl/own/:pid', async (req, res) => {
    const p = await product(req.bot, req.params.pid);
    await transaction(pool, async client => {
      const ids = (await client.query('SELECT id FROM bot_own_plans WHERE product_id=$1', [p.id])).rows.map(r => r.id);
      await forget(client, req.bot.id, ids, p.id);
      await client.query('DELETE FROM bot_own_products WHERE id=$1', [p.id]);   // its plans and unsold keys go with it; delivered keys stay in each customer's My Keys
      await logEvent(client, req.bot.id, `Own product deleted: ${p.name}`);
      await audit(client, req, 'bot_own_product_delete', 'hosted_bot', req.bot.id, { name: p.name });
    });
    res.status(204).end();
  });
  router.post('/ctl/own/:pid/plans', async (req, res) => {
    const p = await product(req.bot, req.params.pid);
    const input = z.object({ label: nameInput, price: priceInput, reseller_price: priceInput.default(0) }).strict().parse(req.body);
    const id = await transaction(pool, async client => {
      await client.query('SELECT id FROM bot_own_products WHERE id=$1 FOR UPDATE', [p.id]);
      const have = (await client.query('SELECT label FROM bot_own_plans WHERE product_id=$1', [p.id])).rows;
      if (have.length >= OWN_LIMITS.plans) throw new ApiError(409, `A product can have at most ${OWN_LIMITS.plans} plans`);
      if (have.some(h => h.label.toLowerCase() === input.label.toLowerCase())) throw new ApiError(409, 'This product already has a plan with this name');
      const pl = (await client.query('INSERT INTO bot_own_plans(id,bot_id,product_id,label) VALUES ($1,$2,$3,$4) RETURNING id', [randomUUID(), req.bot.id, p.id, input.label])).rows[0];
      await savePrice(client, req.bot.id, pl.id, input.price, input.reseller_price);
      return pl.id;
    });
    res.status(201).json({ id });
  });
  router.delete('/ctl/own/plans/:planId', async (req, res) => {
    const pl = await plan(req.bot, req.params.planId);
    await transaction(pool, async client => {
      await forget(client, req.bot.id, [pl.id]);
      await client.query('DELETE FROM bot_own_plans WHERE id=$1', [pl.id]);
      await logEvent(client, req.bot.id, `Own plan deleted: ${pl.product_name} — ${pl.label}`);
    });
    res.status(204).end();
  });
  // Add keys: a key this plan already holds unsold is skipped, so pasting the same list twice does not sell a key twice.
  router.post('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await plan(req.bot, req.params.planId);
    const keys = cleanKeys(z.object({ keys: z.array(z.string().max(2000)).max(OWN_LIMITS.upload * 2) }).strict().parse(req.body).keys);
    const result = await transaction(pool, async client => {
      await client.query('SELECT id FROM bot_own_plans WHERE id=$1 FOR UPDATE', [pl.id]);
      const have = new Set((await client.query('SELECT key_text FROM bot_own_keys WHERE plan_id=$1 AND purchase_id IS NULL', [pl.id])).rows.map(r => r.key_text));
      const fresh = keys.filter(k => !have.has(k));
      if (have.size + fresh.length > OWN_LIMITS.stock) throw new ApiError(409, `A plan can hold at most ${OWN_LIMITS.stock} unsold keys`);
      if (fresh.length) await client.query('INSERT INTO bot_own_keys(bot_id,plan_id,key_text) SELECT $1,$2,k FROM unnest($3::text[]) WITH ORDINALITY AS t(k,n) ORDER BY n', [req.bot.id, pl.id, fresh]);
      if (fresh.length) await logEvent(client, req.bot.id, `${fresh.length} key(s) added to your own stock: ${pl.product_name} — ${pl.label}`);
      return { added: fresh.length, skipped: keys.length - fresh.length, stock: have.size + fresh.length };
    });
    res.status(201).json(result);
  });
  // The unsold keys, oldest first (the order they are sold in). A delivered key is not listed: it belongs to its buyer.
  router.get('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await plan(req.bot, req.params.planId);
    const rows = await pool.query('SELECT id,key_text FROM bot_own_keys WHERE plan_id=$1 AND purchase_id IS NULL ORDER BY id LIMIT 500', [pl.id]);
    res.json({ keys: rows.rows.map(r => ({ id: String(r.id), key: r.key_text })) });
  });
  router.delete('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await plan(req.bot, req.params.planId);
    if (req.query.all !== 'yes') throw new ApiError(400, 'Confirm removing all unsold keys');
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE plan_id=$1 AND purchase_id IS NULL', [pl.id]);
    if (gone.rowCount) await logEvent(pool, req.bot.id, `${gone.rowCount} unsold key(s) removed from your own stock: ${pl.product_name} — ${pl.label}`);
    res.json({ removed: gone.rowCount });
  });
  router.delete('/ctl/own/plans/:planId/keys/:kid', async (req, res) => {
    const pl = await plan(req.bot, req.params.planId);
    const kid = z.string().regex(/^\d{1,18}$/).parse(req.params.kid);
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE id=$1 AND plan_id=$2 AND purchase_id IS NULL', [kid, pl.id]);
    if (!gone.rowCount) throw new ApiError(409, 'This key was just sold or is already removed');
    res.status(204).end();
  });
}
