// A bot owner's own products (owner's rule, 2026-12-16): besides what the shop's API gives, a reseller can add products of their own
// to their bot and upload the keys. A sale gives one uploaded key at once. Nothing is bought from this shop, so the reseller's wallet
// here is not touched; the customer's money stays in the bot as for every other sale.
// The website checks the same rules before sending (src/lib/own-stock.ts); keep the two in step.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { audit, idSchema, one } from '../validation.js';
import { keepPlan } from './kept-stock.js';

export const OWN_LIMITS = { products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 };

/** The typed keys as they are stored: one per line, trimmed, empty lines dropped; each once unless `repeats` is kept (Duplicate alert). */
export function cleanKeys(lines, repeats = false) {
  const typed = (Array.isArray(lines) ? lines : String(lines ?? '').split(/\r?\n/)).map(k => String(k).trim()).filter(Boolean);
  const keys = repeats ? typed : [...new Set(typed)];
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
/**
 * Duplicate alert: which of the typed keys are duplicates, compared without letter case. A key is a duplicate when it is typed more
 * than once in the list, or this bot already holds it in any plan, sold or unsold. Only this bot's keys are looked at, never another bot's.
 * Returns [{ key, kind, where }] with at most 200 entries; kind is 'stock' (the bot already holds it) or 'list' (typed more than once), `where` says it in words.
 */
export async function findDuplicates(db, botId, keys) {
  const out = [], seen = new Map();
  for (const k of keys) seen.set(k.toLowerCase(), (seen.get(k.toLowerCase()) ?? 0) + 1);
  const held = new Map((await db.query(`SELECT DISTINCT ON (lower(k.key_text)) lower(k.key_text) AS low,k.name,k.label,(k.purchase_id IS NOT NULL) AS sold
    FROM (SELECT k.*,COALESCE(op.name,sp.name,dp.name,kp.product_name) AS name,COALESCE(ol.label,sl.label,dl.label,kp.label) AS label FROM bot_own_keys k
      LEFT JOIN bot_kept_plans kp ON kp.bot_id=k.bot_id AND kp.plan_id=k.plan_id
      LEFT JOIN bot_own_plans ol ON ol.id=k.plan_id LEFT JOIN bot_own_products op ON op.id=ol.product_id
      LEFT JOIN product_plans sl ON sl.id=k.plan_id LEFT JOIN products sp ON sp.id=sl.product_id
      LEFT JOIN bot_direct_plans dl ON dl.id=k.plan_id LEFT JOIN bot_direct_products dp ON dp.id=dl.product_id) k
    WHERE k.bot_id=$1 AND lower(k.key_text) = ANY($2::text[]) ORDER BY lower(k.key_text),k.purchase_id IS NOT NULL,k.id`, [botId, [...seen.keys()]])).rows.map(r => [r.low, r]));
  const told = new Set();
  for (const k of keys) {
    const low = k.toLowerCase(); if (told.has(low)) continue;
    const have = held.get(low);
    if (have) out.push({ key: k, kind: 'stock', where: `Already in ${have.name ? `${have.name} — ${have.label}` : 'another plan'} (${have.sold ? 'sold' : 'in stock'})` });
    else if (seen.get(low) > 1) out.push({ key: k, kind: 'list', where: `Typed ${seen.get(low)} times in this list` });
    else continue;
    told.add(low);
    if (out.length >= 200) break;
  }
  return out;
}
/**
 * Unsold keys saved under a plan the bot does not list. A plan that left the shop stays listed while its names are known (kept-stock.js), so
 * this is only what is left over: keys from before the names were kept, or ones that cannot join their plan. Their owner must see and move them.
 * `listed` is the ids of every plan with "Your stock" now. Returns [{ id, product, label, stock }]; a deleted plan may only have a product name, or none.
 */
export async function strayStock(db, botId, listed) {
  const rows = (await db.query(`SELECT k.plan_id,k.stock,COALESCE(sp.name,dp.name,kp.product_name,(SELECT item FROM bot_purchases b WHERE b.bot_id=$1 AND b.plan_id=k.plan_id ORDER BY b.created_at DESC LIMIT 1),gone.source_ref,'') AS product,
      COALESCE(sl.label,dl.label,kp.label,'') AS label
    FROM (SELECT plan_id,count(*) AS stock FROM bot_own_keys WHERE bot_id=$1 AND purchase_id IS NULL AND NOT (plan_id = ANY($2::uuid[])) GROUP BY plan_id) k
      LEFT JOIN product_plans sl ON sl.id=k.plan_id LEFT JOIN products sp ON sp.id=sl.product_id
      LEFT JOIN bot_direct_plans dl ON dl.id=k.plan_id AND dl.bot_id=$1 LEFT JOIN bot_direct_products dp ON dp.id=dl.product_id
      LEFT JOIN bot_kept_plans kp ON kp.bot_id=$1 AND kp.plan_id=k.plan_id
      LEFT JOIN LATERAL (SELECT source_ref FROM deleted_plans d WHERE d.plan_id=k.plan_id AND d.source='upstream' LIMIT 1) gone ON true
    ORDER BY product,label,k.plan_id`, [botId, listed])).rows;
  return rows.map(r => ({ id: r.plan_id, product: r.product || 'Removed product', label: r.label, stock: Number(r.stock) }));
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
export function ownStockRoutes(router, pool, { logEvent, shopCatalog, settled }) {
  const product = async (bot, id) => one(await pool.query('SELECT * FROM bot_own_products WHERE id=$1 AND bot_id=$2', [idSchema.parse(id), bot.id]));
  const plan = async (bot, id) => one(await pool.query('SELECT pl.*,p.name AS product_name FROM bot_own_plans pl JOIN bot_own_products p ON p.id=pl.product_id WHERE pl.id=$1 AND pl.bot_id=$2', [idSchema.parse(id), bot.id]));
  // "Your stock" (owner's rule 2026-12-21): keys can be uploaded for any plan the bot sells that delivers a key: an own plan, or a plan
  // from the shop's API (a Guild Glory plan has no key). The key routes below take either; making and deleting plans stays own-only.
  // `stray`: also a plan the bot does not list while it still has keys under it, to look at those keys or delete them; never to add more.
  const stockPlan = async (bot, id, { stray = false } = {}) => {
    const planId = idSchema.parse(id);
    const own = (await pool.query('SELECT pl.*,p.name AS product_name FROM bot_own_plans pl JOIN bot_own_products p ON p.id=pl.product_id WHERE pl.id=$1 AND pl.bot_id=$2', [planId, bot.id])).rows[0];
    if (own) return own;
    for (const p of await shopCatalog(pool, bot)) {
      const pl = p.plans.find(x => x.id === planId);
      if (pl && !pl.guild) return { id: pl.id, label: pl.label, product_id: p.id, product_name: p.name, custom: Boolean(pl.custom), live: !pl.own, kept: true };
    }
    if (stray && (await pool.query('SELECT 1 FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2 LIMIT 1', [bot.id, planId])).rowCount) {
      const left = (await strayStock(pool, bot.id, [])).find(k => k.id === planId);
      return { id: planId, label: left?.label ?? '', product_name: left?.product ?? 'Removed product' };
    }
    throw new ApiError(404, 'This plan is not in your shop');
  };
  // From now on the bot remembers this shop plan by name, so its keys outlive it (kept-stock.js).
  const keep = (client, bot, pl) => (pl.kept ? keepPlan(client, bot.id, pl) : null);
  // Every plan that has "Your stock" now.
  const listedPlans = async bot => (await shopCatalog(pool, bot)).flatMap(p => p.plans.filter(pl => !pl.guild).map(pl => pl.id));
  const taken = error => { if (error?.code === '23505') throw new ApiError(409, 'You already have a product with this name'); throw error; };

  router.get('/ctl/own', async (req, res) => {
    await settled(pool, req.bot);
    const products = await pool.query('SELECT id,name FROM bot_own_products WHERE bot_id=$1 ORDER BY name,id', [req.bot.id]);
    const plans = await pool.query(`SELECT pl.id,pl.product_id,pl.label,COALESCE(pr.price_paise,0) AS price_paise,
      (SELECT count(*) FROM bot_own_keys k WHERE k.plan_id=pl.id AND k.purchase_id IS NULL) AS stock,
      (SELECT count(*) FROM bot_orders o WHERE o.bot_id=pl.bot_id AND o.plan_id=pl.id) AS sold
      FROM bot_own_plans pl LEFT JOIN bot_plan_prices pr ON pr.bot_id=pl.bot_id AND pr.plan_id=pl.id WHERE pl.bot_id=$1 ORDER BY pl.created_at,pl.id`, [req.bot.id]);
    // hidden: the owner's own Hide switch (bot_products.hidden), the same one the product list below uses.
    const hidden = new Set((await pool.query('SELECT product_id FROM bot_products WHERE bot_id=$1 AND hidden', [req.bot.id])).rows.map(r => r.product_id));
    // stray: saved keys whose plan is not on the bot's list now (strayStock), so they never just disappear from the screen.
    // key_history tells the website this server has View keys with sold keys and "Your stock" on shop plans; bulk / dup_alert tell the website this server knows "Add many plans" and the Duplicate alert switch (with the owner's last choice).
    res.json({ limits: OWN_LIMITS, bulk: true, key_history: true, dup_alert: req.bot.own_dup_alert !== false, stray: await strayStock(pool, req.bot.id, await listedPlans(req.bot)), products: products.rows.map(p => ({ id: p.id, name: p.name, hidden: hidden.has(p.id),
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
      await client.query('DELETE FROM bot_own_keys WHERE bot_id=$1 AND plan_id = ANY($2::uuid[])', [req.bot.id, ids]);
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
  // Add many plans at once (owner's rule 2026-12-20: on the website, not in the bot). All of them are added, or none.
  router.post('/ctl/own/:pid/plans/bulk', async (req, res) => {
    const p = await product(req.bot, req.params.pid);
    const { plans } = z.object({ plans: z.array(z.object({ label: nameInput, price: priceInput, reseller_price: priceInput.default(0) }).strict()).min(1).max(OWN_LIMITS.plans) }).strict().parse(req.body);
    const names = plans.map(pl => pl.label.toLowerCase());
    if (new Set(names).size !== names.length) throw new ApiError(400, 'Two plans in your list have the same name');
    const added = await transaction(pool, async client => {
      await client.query('SELECT id FROM bot_own_products WHERE id=$1 FOR UPDATE', [p.id]);
      const have = (await client.query('SELECT label FROM bot_own_plans WHERE product_id=$1', [p.id])).rows;
      if (have.length + plans.length > OWN_LIMITS.plans) throw new ApiError(409, `A product can have at most ${OWN_LIMITS.plans} plans (it has ${have.length} now)`);
      const taken = plans.find(pl => have.some(h => h.label.toLowerCase() === pl.label.toLowerCase()));
      if (taken) throw new ApiError(409, `This product already has a plan named "${taken.label}"`);
      // One clock tick apart, so the plans keep the order they were typed in.
      for (const [i, pl] of plans.entries()) {
        const row = (await client.query("INSERT INTO bot_own_plans(id,bot_id,product_id,label,created_at) VALUES ($1,$2,$3,$4,now()+($5::int * interval '1 millisecond')) RETURNING id", [randomUUID(), req.bot.id, p.id, pl.label, i])).rows[0];
        await savePrice(client, req.bot.id, row.id, pl.price, pl.reseller_price);
      }
      await logEvent(client, req.bot.id, `${plans.length} own plan(s) added to ${p.name}`);
      return plans.length;
    });
    res.status(201).json({ added });
  });
  // A plan of the bot owner's own on a product from the shop (owner's rule 2026-12-30): XYZ has 1 Day and 7 Days, the owner adds 3 Days.
  // It has a plain price and is sold only from the keys its owner uploads; it is never ordered from the shop.
  router.post('/ctl/products/:pid/plans', async (req, res) => {
    const pid = idSchema.parse(req.params.pid);
    const input = z.object({ label: nameInput, price: priceInput, reseller_price: priceInput.default(0) }).strict().parse(req.body);
    const id = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR NO KEY UPDATE', [req.bot.id]);
      const p = (await shopCatalog(client, req.bot)).find(x => x.id === pid);
      if (!p) throw new ApiError(404, 'This product is not in your shop');
      if (p.own && !p.left) throw new ApiError(409, 'Add a plan to your own product under My own products');
      if (p.plans.filter(pl => pl.custom).length >= OWN_LIMITS.plans) throw new ApiError(409, `A product can have at most ${OWN_LIMITS.plans} plans of your own`);
      if (p.plans.some(pl => pl.label.trim().toLowerCase() === input.label.toLowerCase())) throw new ApiError(409, 'This product already has a plan with this name');
      const planId = randomUUID();
      await keepPlan(client, req.bot.id, { id: planId, product_id: p.id, product_name: p.name, label: input.label, custom: true });
      await savePrice(client, req.bot.id, planId, input.price, input.reseller_price);
      await logEvent(client, req.bot.id, `Own plan added: ${p.name} — ${input.label}`);
      return planId;
    });
    res.status(201).json({ id });
  });
  // Removes an own plan with its unsold keys: one of an own product, one added to a shop product, or one that left the shop.
  // A plan the shop still has cannot be removed here. The price of a plan that left the shop stays saved for when it comes back.
  router.delete('/ctl/own/plans/:planId', async (req, res) => {
    const kept = (await shopCatalog(pool, req.bot)).flatMap(p => p.plans.filter(x => x.left || x.custom).map(x => ({ ...x, product_name: p.name }))).find(x => x.id === req.params.planId);
    if (kept) {
      await transaction(pool, async client => {
        await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR NO KEY UPDATE', [req.bot.id]);
        const gone = await client.query('DELETE FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2 AND purchase_id IS NULL', [req.bot.id, kept.id]);
        await client.query('DELETE FROM bot_kept_plans WHERE bot_id=$1 AND plan_id=$2', [req.bot.id, kept.id]);
        if (kept.custom) await forget(client, req.bot.id, [kept.id]);
        await logEvent(client, req.bot.id, `Own plan deleted: ${kept.product_name} — ${kept.label} (${gone.rowCount} unsold key(s))`);
      });
      return res.status(204).end();
    }
    const pl = await plan(req.bot, req.params.planId);
    await transaction(pool, async client => {
      await forget(client, req.bot.id, [pl.id]);
      await client.query('DELETE FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2', [req.bot.id, pl.id]);
      await client.query('DELETE FROM bot_own_plans WHERE id=$1', [pl.id]);
      await logEvent(client, req.bot.id, `Own plan deleted: ${pl.product_name} — ${pl.label}`);
    });
    res.status(204).end();
  });
  // Add keys. `dup_alert` is the owner's Duplicate alert switch on the Add keys box (owner's rule 2026-12-20), remembered for next time:
  //   true   any duplicate (typed twice, or already in this bot's stock or sold keys) stops the upload: nothing is added and the duplicates are sent back;
  //   false  duplicates are allowed: every typed line is added as it is;
  //   absent (an older website) a key this plan already holds unsold is skipped, as before.
  router.post('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId);
    const input = z.object({ keys: z.array(z.string().max(2000)).max(OWN_LIMITS.upload * 2), dup_alert: z.boolean().optional() }).strict().parse(req.body);
    const alert = input.dup_alert;
    const keys = cleanKeys(input.keys, alert !== undefined);
    if (alert !== undefined && alert !== (req.bot.own_dup_alert !== false)) await pool.query('UPDATE hosted_bots SET own_dup_alert=$2 WHERE id=$1', [req.bot.id, alert]);
    const result = await transaction(pool, async client => {
      // One upload at a time per bot, so two uploads cannot slip the same key past the alert.
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      await client.query('SELECT id FROM bot_own_plans WHERE id=$1 FOR UPDATE', [pl.id]);
      const unsold = (await client.query('SELECT key_text FROM bot_own_keys WHERE bot_id=$2 AND plan_id=$1 AND purchase_id IS NULL', [pl.id, req.bot.id])).rows.map(r => r.key_text);
      if (alert) {
        const duplicates = await findDuplicates(client, req.bot.id, keys);
        if (duplicates.length) return { added: 0, skipped: 0, stock: unsold.length, duplicates };
      }
      const have = alert === undefined ? new Set(unsold) : { has: () => false, size: unsold.length };
      const fresh = keys.filter(k => !have.has(k));
      if (have.size + fresh.length > OWN_LIMITS.stock) throw new ApiError(409, `A plan can hold at most ${OWN_LIMITS.stock} unsold keys`);
      if (fresh.length) await client.query('INSERT INTO bot_own_keys(bot_id,plan_id,key_text) SELECT $1,$2,k FROM unnest($3::text[]) WITH ORDINALITY AS t(k,n) ORDER BY n', [req.bot.id, pl.id, fresh]);
      if (fresh.length) await keep(client, req.bot, pl);
      if (fresh.length) await logEvent(client, req.bot.id, `${fresh.length} key(s) added to your own stock: ${pl.product_name} — ${pl.label}`);
      return { added: fresh.length, skipped: keys.length - fresh.length, stock: have.size + fresh.length };
    });
    res.status(result.duplicates ? 200 : 201).json(result);
  });
  // Moves the unsold keys of a plan that left the shop to a plan the bot sells now. Only the bot owner picks the plan; sold keys stay where they are.
  router.post('/ctl/own/plans/:planId/move', async (req, res) => {
    const from = idSchema.parse(req.params.planId);
    const { to } = z.object({ to: idSchema }).strict().parse(req.body);
    const target = await stockPlan(req.bot, to);
    if (from === target.id) throw new ApiError(409, 'Choose another plan for these keys');
    const now = (await shopCatalog(pool, req.bot)).flatMap(p => p.plans).find(pl => pl.id === from);
    if (now && !now.left) throw new ApiError(409, 'These keys are already on a plan in your shop');
    const moved = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR NO KEY UPDATE', [req.bot.id]);
      const count = async id => Number((await client.query('SELECT count(*) AS n FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2 AND purchase_id IS NULL', [req.bot.id, id])).rows[0].n);
      if (await count(from) + await count(target.id) > OWN_LIMITS.stock) throw new ApiError(409, `A plan can hold at most ${OWN_LIMITS.stock} unsold keys`);
      const done = await client.query('UPDATE bot_own_keys SET plan_id=$3 WHERE bot_id=$1 AND plan_id=$2 AND purchase_id IS NULL', [req.bot.id, from, target.id]);
      if (!done.rowCount) throw new ApiError(409, 'These keys were already moved or removed');
      await client.query('DELETE FROM bot_kept_plans WHERE bot_id=$1 AND plan_id=$2', [req.bot.id, from]);
      await keep(client, req.bot, target);
      await logEvent(client, req.bot.id, `${done.rowCount} saved key(s) moved to ${target.product_name} — ${target.label}`);
      return done.rowCount;
    });
    res.json({ moved });
  });
  // The unsold keys, oldest first (the order they are sold in). A delivered key is not listed: it belongs to its buyer.
  router.get('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    const rows = await pool.query('SELECT id,key_text FROM bot_own_keys WHERE bot_id=$2 AND plan_id=$1 AND purchase_id IS NULL ORDER BY id LIMIT 500', [pl.id, req.bot.id]);
    res.json({ keys: rows.rows.map(r => ({ id: String(r.id), key: r.key_text })) });
  });
  // View keys: every key of one plan, a page at a time. Keys still in stock come first, oldest first (the order they are sold in);
  // under them the sold keys, newest sale first, each with when it was sold and who bought it.
  router.get('/ctl/own/plans/:planId/history', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    const { page, limit } = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(req.query);
    const n = (await pool.query(`SELECT count(*) FILTER (WHERE purchase_id IS NULL) AS available,count(*) FILTER (WHERE purchase_id IS NOT NULL) AS sold
      FROM bot_own_keys WHERE bot_id=$1 AND plan_id=$2`, [req.bot.id, pl.id])).rows[0];
    const rows = await pool.query(`SELECT k.id,k.key_text,k.created_at,k.sold_at,k.purchase_id,p.tg_user_id,p.price_paise,p.paid_by,u.name,u.username
      FROM bot_own_keys k LEFT JOIN bot_purchases p ON p.id=k.purchase_id LEFT JOIN bot_users u ON u.bot_id=k.bot_id AND u.tg_user_id=p.tg_user_id
      WHERE k.bot_id=$1 AND k.plan_id=$2
      ORDER BY (k.purchase_id IS NOT NULL),CASE WHEN k.purchase_id IS NULL THEN k.id END,k.sold_at DESC NULLS LAST,k.id DESC LIMIT $3 OFFSET $4`, [req.bot.id, pl.id, limit, (page - 1) * limit]);
    res.json({ product: pl.product_name, plan: pl.label, available: Number(n.available), sold: Number(n.sold), total: Number(n.available) + Number(n.sold), page, limit, clear_sold: true,
      keys: rows.rows.map(r => (r.purchase_id
        ? { id: String(r.id), key: r.key_text, sold: true, added_at: r.created_at, sold_at: r.sold_at, user_id: r.tg_user_id == null ? '' : String(r.tg_user_id), name: r.name ?? '', username: r.username ?? '',
          price: Number(r.price_paise ?? 0) / 100, paid_by: r.paid_by ?? '' }
        : { id: String(r.id), key: r.key_text, sold: false, added_at: r.created_at })) });
  });
  router.delete('/ctl/own/plans/:planId/keys', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    if (req.query.all !== 'yes') throw new ApiError(400, 'Confirm removing all unsold keys');
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE bot_id=$2 AND plan_id=$1 AND purchase_id IS NULL', [pl.id, req.bot.id]);
    if (gone.rowCount) await logEvent(pool, req.bot.id, `${gone.rowCount} unsold key(s) removed from your own stock: ${pl.product_name} — ${pl.label}`);
    res.json({ removed: gone.rowCount });
  });
  // Clear sold keys (owner's rule 2026-12-21): the sold keys of a plan only fill the list, so the bot owner may clear one or all of them.
  // Only this stock list forgets them: each buyer keeps the key in My Keys, and sales, orders and counts stay as they are.
  router.delete('/ctl/own/plans/:planId/sold', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    if (req.query.all !== 'yes') throw new ApiError(400, 'Confirm clearing all sold keys');
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE bot_id=$2 AND plan_id=$1 AND purchase_id IS NOT NULL', [pl.id, req.bot.id]);
    if (gone.rowCount) await logEvent(pool, req.bot.id, `${gone.rowCount} sold key(s) cleared from your stock list: ${pl.product_name} — ${pl.label}`);
    res.json({ removed: gone.rowCount });
  });
  router.delete('/ctl/own/plans/:planId/sold/:kid', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    const kid = z.string().regex(/^\d{1,18}$/).parse(req.params.kid);
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE id=$1 AND plan_id=$2 AND bot_id=$3 AND purchase_id IS NOT NULL', [kid, pl.id, req.bot.id]);
    if (!gone.rowCount) throw new ApiError(409, 'This key is not in the sold list any more');
    res.status(204).end();
  });
  router.delete('/ctl/own/plans/:planId/keys/:kid', async (req, res) => {
    const pl = await stockPlan(req.bot, req.params.planId, { stray: true });
    const kid = z.string().regex(/^\d{1,18}$/).parse(req.params.kid);
    const gone = await pool.query('DELETE FROM bot_own_keys WHERE id=$1 AND plan_id=$2 AND bot_id=$3 AND purchase_id IS NULL', [kid, pl.id, req.bot.id]);
    if (!gone.rowCount) throw new ApiError(409, 'This key was just sold or is already removed');
    res.status(204).end();
  });
}
