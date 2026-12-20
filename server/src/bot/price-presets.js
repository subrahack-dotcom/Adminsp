// A bot owner's saved price lists ("presets", owner's rule 2026-12-20): the user price and reseller price of every plan in the bot,
// kept under a name and put back in one tap - like a seller's sub-seller presets. A preset belongs to one bot and only ever sets
// that bot's own selling prices (bot_plan_prices); it never touches what the owner pays or a customer's personal price.
// `presetName` in src/lib/price-presets.ts mirrors the name rule; change both together.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { idSchema, one } from '../validation.js';

export const MAX_BOT_PRESETS = 20;
const nameInput = z.string().trim().min(1).max(40);

/** `planIds(bot)` gives the ids of every plan the bot can sell now; a preset saves and applies only those. */
export function pricePresetRoutes(router, pool, { logEvent, planIds }) {
  const presetOf = async (db, req) => one(await db.query('SELECT id,name FROM bot_price_presets WHERE id=$1 AND bot_id=$2', [idSchema.parse(req.params.presetId), req.bot.id]));
  router.get('/ctl/presets', async (req, res) => {
    const rows = await pool.query(`SELECT p.id,p.name,(SELECT count(*) FROM bot_price_preset_prices x WHERE x.preset_id=p.id) AS plans
      FROM bot_price_presets p WHERE p.bot_id=$1 ORDER BY lower(p.name)`, [req.bot.id]);
    res.json({ max: MAX_BOT_PRESETS, presets: rows.rows.map(r => ({ id: r.id, name: r.name, plans: Number(r.plans) })) });
  });
  // Saves the prices the bot has now. A name that already exists is replaced with the new prices.
  router.post('/ctl/presets', async (req, res) => {
    const { name } = z.object({ name: nameInput }).strict().parse(req.body);
    const live = await planIds(req.bot);
    const saved = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      const prices = (await client.query('SELECT plan_id,price_paise,reseller_price_paise FROM bot_plan_prices WHERE bot_id=$1 AND (price_paise>0 OR reseller_price_paise>0) AND plan_id = ANY($2::uuid[])', [req.bot.id, live])).rows;
      if (!prices.length) throw new ApiError(400, 'Set and save at least one price first, then save the preset');
      let id = (await client.query('SELECT id FROM bot_price_presets WHERE bot_id=$1 AND lower(name)=lower($2)', [req.bot.id, name])).rows[0]?.id;
      const replaced = Boolean(id);
      if (id) {
        await client.query('UPDATE bot_price_presets SET name=$2,updated_at=now() WHERE id=$1', [id, name]);
        await client.query('DELETE FROM bot_price_preset_prices WHERE preset_id=$1', [id]);
      } else {
        if (Number((await client.query('SELECT count(*) AS n FROM bot_price_presets WHERE bot_id=$1', [req.bot.id])).rows[0].n) >= MAX_BOT_PRESETS) throw new ApiError(409, `You can save up to ${MAX_BOT_PRESETS} presets. Delete one first.`);
        id = randomUUID();
        await client.query('INSERT INTO bot_price_presets(id,bot_id,name) VALUES ($1,$2,$3)', [id, req.bot.id, name]);
      }
      await client.query(`INSERT INTO bot_price_preset_prices(preset_id,plan_id,price_paise,reseller_price_paise)
        SELECT $1,t.plan_id,t.price,t.reseller FROM unnest($2::uuid[],$3::bigint[],$4::bigint[]) AS t(plan_id,price,reseller)`,
      [id, prices.map(p => p.plan_id), prices.map(p => p.price_paise), prices.map(p => p.reseller_price_paise)]);
      await logEvent(client, req.bot.id, `Price preset ${replaced ? 'updated' : 'saved'}: ${name} (${prices.length} plan price(s))`);
      return { id, name, plans: prices.length, replaced };
    });
    res.status(201).json(saved);
  });
  // Use a preset: every plan in it that the bot still sells gets the preset's user and reseller price. Other plans stay as they are.
  router.post('/ctl/presets/:presetId/apply', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const preset = await presetOf(pool, req);
    const live = await planIds(req.bot);
    const result = await transaction(pool, async client => {
      const total = Number((await client.query('SELECT count(*) AS n FROM bot_price_preset_prices WHERE preset_id=$1', [preset.id])).rows[0].n);
      const done = await client.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise)
        SELECT $1,x.plan_id,x.price_paise,x.reseller_price_paise FROM bot_price_preset_prices x WHERE x.preset_id=$2 AND x.plan_id = ANY($3::uuid[])
        ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise`, [req.bot.id, preset.id, live]);
      await logEvent(client, req.bot.id, `Price preset used: ${preset.name} (${done.rowCount} plan price(s) set)`);
      return { ok: true, set: done.rowCount, missing: total - done.rowCount };
    });
    res.json(result);
  });
  router.delete('/ctl/presets/:presetId', async (req, res) => {
    const preset = await presetOf(pool, req);
    await pool.query('DELETE FROM bot_price_presets WHERE id=$1', [preset.id]);
    await logEvent(pool, req.bot.id, `Price preset deleted: ${preset.name}`);
    res.status(204).end();
  });
}
