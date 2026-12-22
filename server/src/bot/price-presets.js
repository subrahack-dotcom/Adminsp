// A bot owner's saved price lists ("presets", owner's rule 2026-12-20): the user price and reseller price of every plan in the bot,
// kept under a name and put back in one tap - like a seller's sub-seller presets. A preset belongs to one bot and only ever sets
// that bot's own selling prices (bot_plan_prices); it never touches what the owner pays or a customer's personal price.
// `presetName` in src/lib/price-presets.ts mirrors the name rule; change both together.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { idSchema, one } from '../validation.js';
import { relinkPresetPrices } from '../master-presets.js';
import { freeName, matchShared, readShareCode, shareInput, sharedPrices, withCodes } from '../preset-share.js';
import { officialBotPresets } from '../admin-presets.js';

export const MAX_BOT_PRESETS = 20;
const nameInput = z.string().trim().min(1).max(40);

// A saved price also remembers its product and plan name (owner's rule 2026-12-21): when a product was deleted in the shop and
// loaded again its plans get new ids, and `relink` points the saved price at the plan that now carries the same names.
// A bot's own-stock plans live outside product_plans and are never re-pointed.
const relink = db => relinkPresetPrices(db, 'bot_price_preset_prices', 'EXISTS (SELECT 1 FROM bot_own_plans o WHERE o.id=x.plan_id)');
/**
 * `plans(bot)` gives every plan the bot can sell now ({ id, product, label, floor }); a preset saves and applies only those.
 * `floor` is what the bot owner pays for the plan now, in paise: a preset price on sale below it is raised to it (owner's rule 2026-12-21).
 */
export function pricePresetRoutes(router, pool, { logEvent, plans }) {
  const planIds = async bot => (await plans(bot)).map(pl => pl.id);
  const presetOf = async (db, req) => one(await db.query('SELECT id,name FROM bot_price_presets WHERE id=$1 AND bot_id=$2', [idSchema.parse(req.params.presetId), req.bot.id]));
  router.get('/ctl/presets', async (req, res) => {
    await relink(pool);
    const rows = await pool.query(`SELECT p.id,p.name,p.share_code,(SELECT count(*) FROM bot_price_preset_prices x WHERE x.preset_id=p.id) AS plans
      FROM bot_price_presets p WHERE p.bot_id=$1 ORDER BY lower(p.name)`, [req.bot.id]);
    // Official presets (admin-presets.js): built by the main admin and shown in every bot. `plans` counts the ones this bot sells.
    const shown = await officialBotPresets(pool);
    const all = shown.length ? await plans(req.bot) : [];
    res.json({ max: MAX_BOT_PRESETS, presets: (await withCodes(pool, 'bot', rows.rows)).map(r => ({ id: r.id, name: r.name, plans: Number(r.plans), share_code: r.share_code })),
      official: shown.map(p => ({ id: p.id, name: p.name, plans: matchShared(p.prices, all).length })) });
  });
  // Saves the prices the bot has now. A name that already exists is replaced with the new prices.
  router.post('/ctl/presets', async (req, res) => {
    const { name } = z.object({ name: nameInput }).strict().parse(req.body);
    const all = await plans(req.bot), live = all.map(pl => pl.id), named = new Map(all.map(pl => [pl.id, pl]));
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
      await client.query(`INSERT INTO bot_price_preset_prices(preset_id,plan_id,price_paise,reseller_price_paise,product_name,plan_label)
        SELECT $1,t.plan_id,t.price,t.reseller,t.product,t.label FROM unnest($2::uuid[],$3::bigint[],$4::bigint[],$5::text[],$6::text[]) AS t(plan_id,price,reseller,product,label)`,
      [id, prices.map(p => p.plan_id), prices.map(p => p.price_paise), prices.map(p => p.reseller_price_paise), prices.map(p => named.get(p.plan_id)?.product ?? ''), prices.map(p => named.get(p.plan_id)?.label ?? '')]);
      await logEvent(client, req.bot.id, `Price preset ${replaced ? 'updated' : 'saved'}: ${name} (${prices.length} plan price(s))`);
      return { id, name, plans: prices.length, replaced };
    });
    res.status(201).json(saved);
  });
  // Use a preset: every plan in it that the bot still sells gets the preset's user and reseller price. Other plans stay as they are.
  router.post('/ctl/presets/:presetId/apply', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const preset = await presetOf(pool, req);
    await relink(pool);
    const all = await plans(req.bot), live = all.map(pl => pl.id), floors = all.map(pl => Math.round(Number(pl.floor ?? 0)));
    const result = await transaction(pool, async client => {
      const total = Number((await client.query('SELECT count(*) AS n FROM bot_price_preset_prices WHERE preset_id=$1', [preset.id])).rows[0].n);
      const done = await client.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise)
        SELECT $1,x.plan_id,CASE WHEN x.price_paise>0 THEN GREATEST(x.price_paise,f.floor) ELSE 0 END,CASE WHEN x.reseller_price_paise>0 THEN GREATEST(x.reseller_price_paise,f.floor) ELSE 0 END
        FROM bot_price_preset_prices x JOIN unnest($3::uuid[],$4::bigint[]) AS f(plan_id,floor) ON f.plan_id=x.plan_id WHERE x.preset_id=$2
        ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise`, [req.bot.id, preset.id, live, floors]);
      await logEvent(client, req.bot.id, `Price preset used: ${preset.name} (${done.rowCount} plan price(s) set)`);
      return { ok: true, set: done.rowCount, missing: total - done.rowCount };
    });
    res.json(result);
  });
  // Use an official preset: the plans it names that this bot sells get its user and reseller price, never below what this owner
  // pays (`floor`). Plans are found by product and plan name. Nothing is copied: the admin's later changes count at the next Use.
  router.post('/ctl/presets/official/:presetId/apply', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const preset = one({ rows: await officialBotPresets(pool, idSchema.parse(req.params.presetId)) });
    const rows = matchShared(preset.prices, await plans(req.bot));
    if (!rows.length) throw new ApiError(400, 'None of the plans in this official preset are in your bot, so there is nothing to set.');
    let raised = 0;
    const lift = (paise, plan) => { const floor = Math.round(Number(plan.floor ?? 0)); if (paise <= 0) return 0; if (paise < floor) raised += 1; return Math.max(paise, floor); };
    const set = rows.map(row => ({ id: row.plan.id, price: lift(row.price_paise, row.plan), reseller: lift(row.reseller_price_paise, row.plan) }));
    await transaction(pool, async client => {
      await client.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise)
        SELECT $1,t.plan_id,t.price,t.reseller FROM unnest($2::uuid[],$3::bigint[],$4::bigint[]) AS t(plan_id,price,reseller)
        ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=EXCLUDED.price_paise,reseller_price_paise=EXCLUDED.reseller_price_paise`,
      [req.bot.id, set.map(r => r.id), set.map(r => r.price), set.map(r => r.reseller)]);
      await logEvent(client, req.bot.id, `Official price preset used: ${preset.name} (${set.length} plan price(s) set)`);
    });
    res.json({ ok: true, set: set.length, missing: preset.prices.length - set.length, raised });
  });
  // A preset's code (preset-share.js): pasted here, it adds a copy of that preset, whoever saved it.
  // The copy keeps only the plans this bot sells and changes no price: Use sets them, never below what this owner pays.
  router.post('/ctl/presets/import', async (req, res) => {
    const code = readShareCode('bot', shareInput.parse(req.body).code);
    await relink(pool);
    const all = await plans(req.bot);
    const made = await transaction(pool, async client => {
      await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [req.bot.id]);
      const shared = await sharedPrices(client, 'bot', code);
      const rows = matchShared(shared.rows, all);
      if (!rows.length) throw new ApiError(400, 'None of the plans in this preset are in your bot, so there is nothing to add.');
      const mine = (await client.query('SELECT name FROM bot_price_presets WHERE bot_id=$1', [req.bot.id])).rows.map(r => r.name);
      if (mine.length >= MAX_BOT_PRESETS) throw new ApiError(409, `You can save up to ${MAX_BOT_PRESETS} presets. Delete one first.`);
      const id = randomUUID(); const name = freeName(shared.name, mine);
      await client.query('INSERT INTO bot_price_presets(id,bot_id,name) VALUES ($1,$2,$3)', [id, req.bot.id, name]);
      for (const row of rows) await client.query('INSERT INTO bot_price_preset_prices(preset_id,plan_id,price_paise,reseller_price_paise,product_name,plan_label) VALUES ($1,$2,$3,$4,$5,$6)', [id, row.plan.id, row.price_paise, row.reseller_price_paise, row.plan.product, row.plan.label]);
      await logEvent(client, req.bot.id, `Price preset added from a code: ${name} (${rows.length} plan price(s))`);
      return { id, name, plans: rows.length };
    });
    res.status(201).json(made);
  });
  router.delete('/ctl/presets/:presetId', async (req, res) => {
    const preset = await presetOf(pool, req);
    await pool.query('DELETE FROM bot_price_presets WHERE id=$1', [preset.id]);
    await logEvent(pool, req.bot.id, `Price preset deleted: ${preset.name}`);
    res.status(204).end();
  });
}
