// Admin presets (owner's rule 2026-12-22): the Presets page of the main admin. Five kinds of price lists, built by hand:
// - bot: user and reseller price (paise) per plan. With `official` on, every bot owner sees it in their bot under Price presets
//   and can Use it (bot/price-presets.js); a price never goes below what that owner pays.
// - sub: a sub-seller price (cents) per plan. Sellers get it by its SP- code (preset-share.js), like any seller's preset.
// - user / reseller / pro: the admin's own shop price (cents) of that account type; Use puts it on the shop's plans in one tap.
//   A price below the plan's cost is never applied (the shop does not sell below cost); that plan keeps its price.
// Like a master preset (master-presets.js) a price remembers its plan by product name + plan name, never by id.
// src/lib/admin-presets.ts mirrors the kinds and the amounts; change both together.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { audit, idSchema, one } from './validation.js';
import { SHARE_KINDS, newShareCode } from './preset-share.js';

export const ADMIN_PRESET_KINDS = ['bot', 'sub', 'user', 'reseller', 'pro'];
export const MAX_ADMIN_PRESETS = 30;   // of each kind
const TIER_COLUMN = { user: 'price_cents', reseller: 'reseller_price_cents', pro: 'pro_price_cents' };
const MAX_CENTS = 9999999999, MAX_PAISE = 999999999900;
const amount = z.number().int().min(0).max(MAX_PAISE);
const named = z.string().trim().min(1).max(200);
const saveInput = z.object({ id: idSchema.optional(), kind: z.enum(ADMIN_PRESET_KINDS), name: z.string().trim().min(1).max(40),
  prices: z.array(z.object({ product: named, label: named, price: amount, reseller: amount.optional() }).strict()).min(1).max(5000) }).strict();
const lock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('admin-presets'))");
const key = text => String(text).trim().toLowerCase();
const LIVE = 'EXISTS (SELECT 1 FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE lower(btrim(p.name))=x.product_key AND lower(btrim(pl.label))=x.plan_key)';

/** Every official bot preset with its prices, shaped like a bot preset's rows so a bot can match them to its own plans by name. */
export async function officialBotPresets(db, id = null) {
  const rows = (await db.query(`SELECT a.id,a.name,x.product_name,x.plan_label,x.price AS price_paise,x.reseller_price AS reseller_price_paise
    FROM admin_presets a JOIN admin_preset_prices x ON x.preset_id=a.id
    WHERE a.kind='bot' AND a.official AND ($1::uuid IS NULL OR a.id=$1) ORDER BY lower(a.name),x.product_key,x.plan_key`, [id])).rows;
  const out = new Map();
  for (const row of rows) {
    if (!out.has(row.id)) out.set(row.id, { id: row.id, name: row.name, prices: [] });
    out.get(row.id).prices.push({ product_name: row.product_name, plan_label: row.plan_label, price_paise: Number(row.price_paise), reseller_price_paise: Number(row.reseller_price_paise) });
  }
  return [...out.values()];
}
/** The admin's sub or bot preset behind a share code, as { name, rows } in the shape of that kind's own preset rows; null when there is none. */
export async function sharedAdminPreset(db, kind, code) {
  const preset = (await db.query('SELECT id,name FROM admin_presets WHERE share_code=$1 AND kind=$2', [code, kind])).rows[0];
  if (!preset) return null;
  const rows = (await db.query('SELECT product_name,plan_label,price,reseller_price FROM admin_preset_prices WHERE preset_id=$1', [preset.id])).rows;
  return { name: preset.name, rows: rows.map(r => (kind === 'sub'
    ? { product_name: r.product_name, plan_label: r.plan_label, price_cents: Number(r.price) }
    : { product_name: r.product_name, plan_label: r.plan_label, price_paise: Number(r.price), reseller_price_paise: Number(r.reseller_price) })) };
}

export function adminPresetsRouter(pool) {
  const router = Router();
  router.use((req, res, next) => { if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can use presets'); next(); });
  const presetOf = async (db, req) => one(await db.query('SELECT id,kind,name,official FROM admin_presets WHERE id=$1', [idSchema.parse(req.params.id)]));
  router.get('/', async (req, res) => {
    const rows = (await pool.query(`SELECT a.id,a.kind,a.name,a.official,a.share_code,
        (SELECT count(*) FROM admin_preset_prices x WHERE x.preset_id=a.id) AS plans,
        (SELECT count(*) FROM admin_preset_prices x WHERE x.preset_id=a.id AND ${LIVE}) AS live
      FROM admin_presets a ORDER BY a.kind,lower(a.name)`)).rows;
    res.json({ max: MAX_ADMIN_PRESETS, presets: rows.map(r => ({ ...r, plans: Number(r.plans), live: Number(r.live) })) });
  });
  // Every plan in the shop now with the prices it has, for the editor's price boxes. One row per product + plan name.
  router.get('/plans', async (req, res) => {
    const rows = (await pool.query(`SELECT * FROM (SELECT DISTINCT ON (lower(btrim(p.name)),lower(btrim(pl.label))) p.name AS product,pl.label,pl.position,
        pl.cost_cents,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.bot_price_paise,pl.bot_reseller_price_paise
      FROM product_plans pl JOIN products p ON p.id=pl.product_id ORDER BY lower(btrim(p.name)),lower(btrim(pl.label)),pl.created_at DESC,pl.id) t
      ORDER BY lower(t.product),t.position,lower(t.label)`)).rows;
    const n = v => (v === null ? null : Number(v));
    res.json({ plans: rows.map(r => ({ product: r.product, label: r.label, cost_cents: n(r.cost_cents), price_cents: Number(r.price_cents), reseller_price_cents: n(r.reseller_price_cents),
      pro_price_cents: n(r.pro_price_cents), bot_price_paise: n(r.bot_price_paise), bot_reseller_price_paise: n(r.bot_reseller_price_paise) })) });
  });
  router.get('/:id', async (req, res) => {
    const preset = await presetOf(pool, req);
    const rows = (await pool.query('SELECT product_name,plan_label,price,reseller_price FROM admin_preset_prices WHERE preset_id=$1 ORDER BY product_key,plan_key', [preset.id])).rows;
    res.json({ ...preset, prices: rows.map(r => ({ product: r.product_name, label: r.plan_label, price: Number(r.price), reseller: Number(r.reseller_price) })) });
  });
  // Saves a preset with the typed prices. With `id` that preset is changed (and may be renamed); otherwise a name that already
  // exists in this kind is replaced. An official switch and a share code stay with the preset.
  router.post('/', async (req, res) => {
    const input = saveInput.parse(req.body);
    const bot = input.kind === 'bot';
    const rows = new Map();
    for (const p of input.prices) {
      const reseller = bot ? p.reseller ?? 0 : 0;
      if (!bot && p.price > MAX_CENTS) throw new ApiError(400, `${p.product} ${p.label}: the price is too high`);
      if (p.price > 0 || reseller > 0) rows.set(`${key(p.product)}\n${key(p.label)}`, { product_key: key(p.product), plan_key: key(p.label), product: p.product, label: p.label, price: p.price, reseller });
    }
    if (!rows.size) throw new ApiError(400, 'Type at least one price first');
    const list = [...rows.values()];
    const saved = await transaction(pool, async client => {
      await lock(client);
      const same = (await client.query('SELECT id FROM admin_presets WHERE kind=$1 AND lower(name)=lower($2)', [input.kind, input.name])).rows[0]?.id;
      let id = input.id ?? same;
      const replaced = Boolean(id);
      if (input.id) {
        const old = one(await client.query('SELECT kind FROM admin_presets WHERE id=$1', [input.id]));
        if (old.kind !== input.kind) throw new ApiError(400, 'A preset cannot change its type');
        if (same && same !== input.id) await client.query('DELETE FROM admin_presets WHERE id=$1', [same]);   // the admin confirmed replacing the other preset of this name
      }
      if (id) {
        await client.query('UPDATE admin_presets SET name=$2,updated_at=now() WHERE id=$1', [id, input.name]);
        await client.query('DELETE FROM admin_preset_prices WHERE preset_id=$1', [id]);
      } else {
        if (Number((await client.query('SELECT count(*) AS n FROM admin_presets WHERE kind=$1', [input.kind])).rows[0].n) >= MAX_ADMIN_PRESETS) throw new ApiError(409, `You can save up to ${MAX_ADMIN_PRESETS} presets of each type. Delete one first.`);
        id = randomUUID();
        await client.query('INSERT INTO admin_presets(id,kind,name,share_code) VALUES ($1,$2,$3,$4)', [id, input.kind, input.name, SHARE_KINDS[input.kind] ? newShareCode(input.kind) : null]);
      }
      const col = k => list.map(r => r[k]);
      await client.query(`INSERT INTO admin_preset_prices(preset_id,product_key,plan_key,product_name,plan_label,price,reseller_price)
        SELECT $1,t.* FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::bigint[],$7::bigint[]) AS t`,
      [id, col('product_key'), col('plan_key'), col('product'), col('label'), col('price'), col('reseller')]);
      await audit(client, req, 'admin_preset_save', 'setting', id, { kind: input.kind, name: input.name, plans: list.length, replaced });
      return { id, kind: input.kind, name: input.name, plans: list.length, replaced };
    });
    res.status(201).json(saved);
  });
  // Public / Official: a bot preset every bot owner sees under Price presets in their bot.
  router.patch('/:id', async (req, res) => {
    const { official } = z.object({ official: z.boolean() }).strict().parse(req.body);
    await transaction(pool, async client => {
      await lock(client);
      const preset = await presetOf(client, req);
      if (preset.kind !== 'bot') throw new ApiError(400, 'Only a bot preset can be made official');
      await client.query('UPDATE admin_presets SET official=$2,updated_at=now() WHERE id=$1', [preset.id, official]);
      await audit(client, req, 'admin_preset_official', 'setting', preset.id, { name: preset.name, official });
    });
    res.json({ ok: true, official });
  });
  // Use a User, Reseller or Pro Reseller preset: every plan it names that is in the shop now gets that one price.
  router.post('/:id/apply', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const result = await transaction(pool, async client => {
      await lock(client);
      const preset = await presetOf(client, req);
      const column = TIER_COLUMN[preset.kind];
      if (!column) throw new ApiError(400, 'Only a User, Reseller or Pro Reseller preset can be put on your shop');
      const set = (await client.query(`UPDATE product_plans pl SET ${column}=x.price FROM products p, admin_preset_prices x
        WHERE p.id=pl.product_id AND x.preset_id=$1 AND x.product_key=lower(btrim(p.name)) AND x.plan_key=lower(btrim(pl.label))
          AND x.price>0 AND (pl.cost_cents IS NULL OR x.price>=pl.cost_cents)`, [preset.id])).rowCount;
      const c = (await client.query(`SELECT count(*) AS total,count(*) FILTER (WHERE ${LIVE}) AS live FROM admin_preset_prices x WHERE x.preset_id=$1`, [preset.id])).rows[0];
      const missing = Number(c.total) - Number(c.live), below = Math.max(0, Number(c.live) - set);   // live can count two plans with one name; never negative
      await audit(client, req, 'admin_preset_apply', 'setting', preset.id, { kind: preset.kind, name: preset.name, set, missing, below_cost: below });
      return { ok: true, set, missing, below_cost: below };
    });
    res.json(result);
  });
  router.delete('/:id', async (req, res) => {
    await transaction(pool, async client => {
      await lock(client);
      const preset = await presetOf(client, req);
      await client.query('DELETE FROM admin_presets WHERE id=$1', [preset.id]);
      await audit(client, req, 'admin_preset_delete', 'setting', preset.id, { kind: preset.kind, name: preset.name });
    });
    res.status(204).end();
  });
  return router;
}
