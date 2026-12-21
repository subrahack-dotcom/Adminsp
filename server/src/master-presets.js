// Master price presets (owner's rule 2026-12-21): the main admin saves the User, Reseller, Pro Reseller and default bot prices
// of every plan in the shop under one name and puts them all back in one tap. A preset remembers a plan by product name +
// plan name (never by id), so deleting a product, or loading it again from a supplier, never loses a price: the plan is
// found by name again. The preset used last is the ACTIVE one: every supplier Load puts its prices back on the loaded plans
// (`reapplyActivePreset`), so a Load brings new costs without wiping the admin's prices. Applying margins hands the prices back
// to the margins and ends the active preset (`endActivePreset`), so the tag on the website never shows a preset that no longer rules.
// A preset price below the plan's cost is never applied (the shop does not sell below cost); that plan keeps its price.
// `presetName` in src/lib/price-presets.ts mirrors the name rule; change both together.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { audit, idSchema, one } from './validation.js';

export const MAX_MASTER_PRESETS = 30;
const ACTIVE = 'active_price_preset';
const nameInput = z.string().trim().min(1).max(40);
const lock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('master-presets'))");
const KEYS = 'lower(btrim(p.name)) AS product_key,lower(btrim(pl.label)) AS plan_key';

/** The preset in use, or null. A preset that was deleted is never reported as active. */
export async function activePreset(db) {
  const saved = (await readSettings(db, [ACTIVE]))[ACTIVE];
  if (!saved?.id) return null;
  const row = (await db.query('SELECT id,name FROM master_price_presets WHERE id=$1', [saved.id])).rows[0];
  return row ? { id: row.id, name: row.name, at: saved.at ?? null } : null;
}
/** Puts a preset's prices on every plan it names (optionally only plans of one supplier). Plans priced below cost are skipped. */
export async function applyPreset(client, presetId, source = null) {
  const done = await client.query(`UPDATE product_plans pl SET price_cents=x.price_cents,reseller_price_cents=x.reseller_price_cents,pro_price_cents=x.pro_price_cents,
      bot_price_paise=x.bot_price_paise,bot_reseller_price_paise=x.bot_reseller_price_paise
    FROM products p, master_price_preset_prices x
    WHERE p.id=pl.product_id AND x.preset_id=$1 AND x.product_key=lower(btrim(p.name)) AND x.plan_key=lower(btrim(pl.label))
      AND ($2::text IS NULL OR p.source=$2) AND (pl.cost_cents IS NULL OR x.price_cents>=pl.cost_cents)`, [presetId, source]);
  return done.rowCount;
}
/** After a supplier Load: the active preset's prices go back on that supplier's plans. Returns how many plans it set. */
export async function reapplyActivePreset(client, source = null) {
  const active = await activePreset(client);
  return active ? applyPreset(client, active.id, source) : 0;
}
/** Margins were applied: they rule the prices again, so no preset is active any more. */
export const endActivePreset = client => writeSetting(client, ACTIVE, undefined);

async function counts(db, presetId) {
  const r = (await db.query(`SELECT count(*) AS total,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE lower(btrim(p.name))=x.product_key AND lower(btrim(pl.label))=x.plan_key)) AS live
    FROM master_price_preset_prices x WHERE x.preset_id=$1`, [presetId])).rows[0];
  return { plans: Number(r.total), live: Number(r.live) };
}

export function masterPresetsRouter(pool) {
  const router = Router();
  router.use((req, res, next) => { if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can use master presets'); next(); });
  const presetOf = async (db, req) => one(await db.query('SELECT id,name FROM master_price_presets WHERE id=$1', [idSchema.parse(req.params.id)]));
  router.get('/', async (req, res) => {
    const rows = (await pool.query('SELECT id,name,updated_at FROM master_price_presets ORDER BY lower(name)')).rows;
    const presets = [];
    for (const row of rows) presets.push({ id: row.id, name: row.name, updated_at: row.updated_at, ...(await counts(pool, row.id)) });
    res.json({ max: MAX_MASTER_PRESETS, active: await activePreset(pool), presets });
  });
  // Saves every plan's prices as they are now. A name that already exists is replaced. The saved preset becomes the active one.
  router.post('/', async (req, res) => {
    const { name } = z.object({ name: nameInput }).strict().parse(req.body);
    const saved = await transaction(pool, async client => {
      await lock(client);
      const plans = (await client.query(`SELECT DISTINCT ON (lower(btrim(p.name)),lower(btrim(pl.label))) ${KEYS},p.name,pl.label,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.bot_price_paise,pl.bot_reseller_price_paise
        FROM product_plans pl JOIN products p ON p.id=pl.product_id ORDER BY lower(btrim(p.name)),lower(btrim(pl.label)),pl.created_at DESC,pl.id`)).rows;
      if (!plans.length) throw new ApiError(400, 'Add or load a product first, then save the preset');
      let id = (await client.query('SELECT id FROM master_price_presets WHERE lower(name)=lower($1)', [name])).rows[0]?.id;
      const replaced = Boolean(id);
      if (id) {
        await client.query('UPDATE master_price_presets SET name=$2,updated_at=now() WHERE id=$1', [id, name]);
        await client.query('DELETE FROM master_price_preset_prices WHERE preset_id=$1', [id]);
      } else {
        if (Number((await client.query('SELECT count(*) AS n FROM master_price_presets')).rows[0].n) >= MAX_MASTER_PRESETS) throw new ApiError(409, `You can save up to ${MAX_MASTER_PRESETS} master presets. Delete one first.`);
        id = randomUUID();
        await client.query('INSERT INTO master_price_presets(id,name) VALUES ($1,$2)', [id, name]);
      }
      const col = key => plans.map(p => p[key]);
      await client.query(`INSERT INTO master_price_preset_prices(preset_id,product_key,plan_key,product_name,plan_label,price_cents,reseller_price_cents,pro_price_cents,bot_price_paise,bot_reseller_price_paise)
        SELECT $1,t.* FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::bigint[],$7::bigint[],$8::bigint[],$9::bigint[],$10::bigint[]) AS t`,
      [id, col('product_key'), col('plan_key'), col('name'), col('label'), col('price_cents'), col('reseller_price_cents'), col('pro_price_cents'), col('bot_price_paise'), col('bot_reseller_price_paise')]);
      await writeSetting(client, ACTIVE, { id, at: new Date().toISOString() });
      await audit(client, req, 'master_preset_save', 'setting', id, { name, plans: plans.length, replaced });
      return { id, name, plans: plans.length, replaced };
    });
    res.status(201).json(saved);
  });
  // Use a preset: every plan it names that is in the shop now gets its prices, and it becomes the active preset.
  router.post('/:id/apply', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const result = await transaction(pool, async client => {
      await lock(client);
      const preset = await presetOf(client, req);
      const set = await applyPreset(client, preset.id);
      const { plans, live } = await counts(client, preset.id);
      await writeSetting(client, ACTIVE, { id: preset.id, at: new Date().toISOString() });
      await audit(client, req, 'master_preset_apply', 'setting', preset.id, { name: preset.name, set, missing: plans - live, below_cost: live - set });
      // live can count two plans with one name; never report a negative number.
      return { ok: true, set, missing: plans - live, below_cost: Math.max(0, live - set) };
    });
    res.json(result);
  });
  // Stop using the active preset: prices stay as they are, but a Load prices plans by margin again.
  router.post('/deactivate', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    await transaction(pool, async client => { await lock(client); await endActivePreset(client); await audit(client, req, 'master_preset_off', 'setting', null); });
    res.json({ ok: true });
  });
  router.delete('/:id', async (req, res) => {
    await transaction(pool, async client => {
      await lock(client);
      const preset = await presetOf(client, req);
      if ((await activePreset(client))?.id === preset.id) await endActivePreset(client);
      await client.query('DELETE FROM master_price_presets WHERE id=$1', [preset.id]);
      await audit(client, req, 'master_preset_delete', 'setting', preset.id, { name: preset.name });
    });
    res.status(204).end();
  });
  return router;
}

/**
 * A bot owner's or a seller's preset keeps plan ids. When a product was deleted and loaded again its plans have new ids:
 * this points each saved price whose plan is gone at the plan that now carries the same product and plan name.
 * `table` is one of the two preset price tables; `alive` is extra SQL naming plans that still exist outside product_plans.
 */
export async function relinkPresetPrices(db, table, alive = 'false') {
  if (!['bot_price_preset_prices', 'sub_price_preset_prices'].includes(table)) throw new Error('Unknown preset table');
  await db.query(`UPDATE ${table} x SET plan_id=s.new_id FROM (
      SELECT DISTINCT ON (x.preset_id,m.id) x.preset_id,x.plan_id AS old_id,m.id AS new_id
      FROM ${table} x JOIN (
        SELECT DISTINCT ON (lower(btrim(p.name)),lower(btrim(pl.label))) pl.id,lower(btrim(p.name)) AS pk,lower(btrim(pl.label)) AS lk
        FROM product_plans pl JOIN products p ON p.id=pl.product_id ORDER BY lower(btrim(p.name)),lower(btrim(pl.label)),pl.created_at DESC,pl.id
      ) m ON m.pk=lower(btrim(x.product_name)) AND m.lk=lower(btrim(x.plan_label))
      WHERE x.product_name<>'' AND x.plan_id<>m.id
        AND NOT EXISTS (SELECT 1 FROM product_plans o WHERE o.id=x.plan_id) AND NOT (${alive})
        AND NOT EXISTS (SELECT 1 FROM ${table} y WHERE y.preset_id=x.preset_id AND y.plan_id=m.id)
      ORDER BY x.preset_id,m.id,x.plan_id
    ) s WHERE x.preset_id=s.preset_id AND x.plan_id=s.old_id`);
}
