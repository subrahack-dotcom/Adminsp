import { catalogPreview, saveUpstream, syncCatalog, UPSTREAM_PRICES, upstreamCall, upstreamConfig } from '../upstream.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PERMISSIONS } from '../auth.js';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { hashPassword } from '../security.js';
import { publicSettings, settingSchema, writeSetting } from '../settings.js';
import { audit, idSchema, money, one, passwordSchema, toCents, usernameSchema } from '../validation.js';
import { durationMarginsSchema, groupDurations, marginFor, marginSchema, tiersSchema } from '../source-margins.js';
import { readSettings } from '../settings.js';
import { repricePlan } from '../upstream.js';
import { pickNeedsRate, pickSchema, RATE_FIRST } from '../source-prices.js';
import { endActivePreset, reapplyActivePreset } from '../master-presets.js';

// A Load may carry the admin's choice of which supplier price goes to which role. It is saved first, the Load uses it, and
// every other plan of that supplier is priced again with it, so the whole supplier follows one choice.
const savePick = (client, name, pick) => (pick ? writeSetting(client, `${name}_price_pick`, pick) : null);
async function repriceAll(client, source, cfg) {
  const plans = await client.query('SELECT pl.id,pl.label,pl.cost_cents,pl.source_prices FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 AND pl.cost_cents IS NOT NULL FOR UPDATE OF pl', [source]);
  for (const plan of plans.rows) await repricePlan(client, plan, marginFor(cfg, plan.label, plan.id), cfg.pick);
}
import { BANTI, BANTI_PRICES, bantiCall, bantiConfig, bantiConnected, bantiPreview, bantiSync, saveBanti } from '../banti.js';
import { paged, pagination } from '../validation.js';

export function settingsRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => res.json(await publicSettings(pool)));
  router.put('/', async (req, res) => {
    const input = z.object(settingSchema).partial().strict().refine(v => Object.keys(v).length > 0).parse(req.body);
    // These decide how much balance a payment buys, so only the main admin changes them.
    if (req.admin.role !== 'admin' && ['inr_per_usd', 'pro_inr_per_usd', 'usdt_to_inr', 'add_funds_map', 'subseller_start_balance'].some(key => key in input)) throw new ApiError(403, 'Only the main admin can change money rates');
    if (req.admin.role !== 'admin' && 'auto_load_on' in input) throw new ApiError(403, 'Only the main admin can switch the automatic load');
    await transaction(pool, async client => {
      for (const [key, value] of Object.entries(input)) await writeSetting(client, key, value === null ? undefined : value);
      const action = 'maintenance_on' in input ? (input.maintenance_on ? 'maintenance_on' : 'maintenance_off')
        : 'auto_load_on' in input ? (input.auto_load_on ? 'auto_load_on' : 'auto_load_off') : 'settings_update';
      await audit(client, req, action, 'settings', null, { keys: Object.keys(input) });
    });
    res.json(await publicSettings(pool));
  });
  return router;
}

export function hostingPlansRouter(pool) {
  const router = Router();
  const fields = { label: z.string().trim().min(1).max(40), days: z.number().int().min(1).max(3650), price: money, enabled: z.boolean() };
  router.get('/', async (req, res) => res.json({ data: (await pool.query('SELECT * FROM hosting_plans ORDER BY days,created_at')).rows }));
  router.post('/', async (req, res) => {
    const input = z.object({ ...fields, enabled: fields.enabled.default(true) }).strict().parse(req.body); const id = randomUUID();
    const row = await transaction(pool, async client => {
      const created = one(await client.query('INSERT INTO hosting_plans(id,label,days,price_cents,enabled) VALUES ($1,$2,$3,$4,$5) RETURNING *', [id, input.label, input.days, toCents(input.price), input.enabled]));
      await audit(client, req, 'hosting_plan_create', 'hosting_plan', id, { label: input.label }); return created;
    });
    res.status(201).json(row);
  });
  router.patch('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object(fields).partial().strict().refine(v => Object.keys(v).length > 0).parse(req.body);
    const row = await transaction(pool, async client => {
      const old = one(await client.query('SELECT * FROM hosting_plans WHERE id=$1 FOR UPDATE', [id]));
      const updated = one(await client.query('UPDATE hosting_plans SET label=$2,days=$3,price_cents=$4,enabled=$5 WHERE id=$1 RETURNING *',
        [id, input.label ?? old.label, input.days ?? old.days, input.price === undefined ? old.price_cents : toCents(input.price), input.enabled ?? old.enabled]));
      await audit(client, req, 'hosting_plan_update', 'hosting_plan', id, { label: updated.label }); return updated;
    });
    res.json(row);
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = one(await client.query('DELETE FROM hosting_plans WHERE id=$1 RETURNING label', [id]));
      await audit(client, req, 'hosting_plan_delete', 'hosting_plan', id, { label: row.label });
    });
    res.status(204).end();
  });
  return router;
}

// Extra staff logins with only the areas the admin ticks. Only the main admin manages them.
export function managersRouter(pool) {
  const router = Router();
  const COLUMNS = 'id,username,permissions,disabled,totp_enabled,last_login_at,created_at';
  const shape = row => ({ ...row, permissions: typeof row.permissions === 'string' ? JSON.parse(row.permissions) : row.permissions });
  router.get('/', async (req, res) => res.json({ data: (await pool.query(`SELECT ${COLUMNS} FROM managers ORDER BY created_at DESC,id`)).rows.map(shape), permissions: PERMISSIONS }));
  router.post('/', async (req, res) => {
    const input = z.object({ username: usernameSchema, password: passwordSchema.min(8) }).strict().parse(req.body);
    const username = input.username.toLowerCase(); const id = randomUUID();
    if (username === 'admin') throw new ApiError(409, 'A record with this value already exists');
    const row = await transaction(pool, async client => {
      const created = one(await client.query(`INSERT INTO managers(id,username,password_hash) VALUES ($1,$2,$3) RETURNING ${COLUMNS}`, [id, username, hashPassword(input.password)]));
      await audit(client, req, 'manager_create', 'manager', id, { username }); return created;
    });
    res.status(201).json(shape(row));
  });
  router.patch('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length), disabled: z.boolean() }).partial().strict().refine(v => Object.keys(v).length > 0).parse(req.body);
    const row = await transaction(pool, async client => {
      const old = one(await client.query('SELECT * FROM managers WHERE id=$1 FOR UPDATE', [id]));
      const permissions = input.permissions ? JSON.stringify([...new Set(input.permissions)]) : JSON.stringify(shape(old).permissions);
      const updated = one(await client.query(`UPDATE managers SET permissions=$2,disabled=$3 WHERE id=$1 RETURNING ${COLUMNS}`, [id, permissions, input.disabled ?? old.disabled]));
      if (input.disabled) await client.query('DELETE FROM admin_sessions WHERE actor=$1', [old.username]);
      await audit(client, req, input.disabled === undefined ? 'manager_permissions' : input.disabled ? 'manager_disable' : 'manager_enable', 'manager', id, { username: old.username });
      return updated;
    });
    res.json(shape(row));
  });
  router.post('/:id/password', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { password } = z.object({ password: passwordSchema.min(8) }).strict().parse(req.body);
    await transaction(pool, async client => {
      const row = one(await client.query('UPDATE managers SET password_hash=$2 WHERE id=$1 RETURNING username', [id, hashPassword(password)]));
      await audit(client, req, 'manager_password', 'manager', id, { username: row.username });
    });
    res.json({ ok: true });
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = one(await client.query('DELETE FROM managers WHERE id=$1 RETURNING username', [id]));
      await client.query('DELETE FROM admin_sessions WHERE actor=$1', [row.username]);
      await audit(client, req, 'manager_delete', 'manager', id, { username: row.username });
    });
    res.status(204).end();
  });
  return router;
}

// Third-party key providers. Their credentials live only in server variables and are never returned.
const PROVIDERS = [
  { id: 'haxxcker', name: 'Haxxcker Pro API', variables: ['HAXXCKER_API_KEY', 'HAXXCKER_API_SECRET', 'HAXXCKER_BASE_URL'] },
  { id: 'license', name: 'License Dashboard API', variables: ['LICENSE_DASH_TOKEN', 'LICENSE_DASH_BASE_URL'] },
  { id: 'apex', name: 'Apex Admin API', variables: ['APEX_USERNAME', 'APEX_API_TOKEN', 'APEX_BASE_URL'] },
  { id: 'seller', name: 'Seller Dashboard API', variables: ['SELLER_DASH_TOKEN', 'SELLER_DASH_BASE_URL'] },
  { id: 'elitehaxx', name: 'EliteHaxX API', variables: ['ELITEHAXX_API_KEY', 'ELITEHAXX_BASE_URL'] },
  { id: 'dolphin', name: 'Dolphin Bot API', variables: ['DOLPHIN_API_KEY', 'DOLPHIN_BASE_URL'] },
];
// Margin screens shared by both suppliers (Parent Admin Shop = 'upstream', Bantibhaiya Shop = 'banti'): the plan list, a plan's individual
// margin, Apply and Remove. `name` is the address and settings prefix, `source` the products.source value, `config` reads that supplier's settings.
function marginRoutes(router, pool, { name, source, config }) {
  const lock = client => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${name}-settings`]);
  const marginsKey = `${name}_plan_margins`;
  const PLANS = 'SELECT pl.id,pl.label,pl.cost_cents,pl.source_prices FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 AND pl.cost_cents IS NOT NULL';
  router.get(`/${name}/plans`, async (req, res) => {
    const p = pagination(req.query), cfg = await config(pool);
    const filter = 'FROM product_plans pl JOIN products pr ON pr.id=pl.product_id WHERE pr.source=$4 AND (strpos(lower(pr.name),$1)>0 OR strpos(lower(pl.label),$1)>0)';
    // only=individual lists just the plans that carry an individual margin.
    const only = req.query.only === 'individual', marked = Object.keys(cfg.planMargins).filter(id => idSchema.safeParse(id).success);
    const where = `${filter} AND ($3::boolean IS FALSE OR pl.id = ANY($2::uuid[]))`, values = [p.q.toLowerCase(), marked, only, source];
    const count = await pool.query(`SELECT count(*) AS total ${where}`, values);
    const plans = await pool.query(`SELECT pl.id,pl.label,pl.cost_cents,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pr.name AS product_name ${where} ORDER BY pr.name,pl.position,pl.id LIMIT $5 OFFSET $6`, [...values, p.limit, p.offset]);
    res.json(paged(plans.rows.map(plan => ({ ...plan, margin: cfg.planMargins[plan.id] ?? null, effectiveMargin: marginFor(cfg, plan.label, plan.id) })), count, p));
  });
  router.put(`/${name}/plans/:id/margin`, async (req, res) => {
    const id = idSchema.parse(req.params.id), input = z.object({ margin: marginSchema.nullable() }).strict().parse(req.body);
    await transaction(pool, async client => {
      await lock(client);
      one(await client.query('SELECT pl.id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE pl.id=$1 AND p.source=$2 FOR UPDATE OF pl', [id, source]));
      const settings = await readSettings(client, [marginsKey]);
      const margins = { ...(settings[marginsKey] ?? {}) };
      if (input.margin === null) delete margins[id]; else margins[id] = input.margin;
      await writeSetting(client, marginsKey, margins);
      await audit(client, req, `${name}_plan_margin`, 'plan', id, input);
    });
    res.json({ ok: true });
  });
  router.post(`/${name}/apply-margins`, async (req, res) => {
    const updated = await transaction(pool, async client => {
      await lock(client);
      const cfg = await config(client);
      const plans = await client.query(`${PLANS} FOR UPDATE OF pl`, [source]);
      for (const plan of plans.rows) await repricePlan(client, plan, marginFor(cfg, plan.label, plan.id), cfg.pick);
      // Margins rule these prices again, so no master preset is active any more.
      await endActivePreset(client);
      await audit(client, req, `${name}_apply_margins`, 'setting', name, { updated: plans.rows.length });
      return plans.rows.length;
    });
    res.json({ updated });
  });
  // Removes individual margins in one go: the given plans, or every plan when no ids are sent. Those plans go back under the
  // duration / default margin and are repriced right away; plans that keep an individual margin are not touched.
  router.post(`/${name}/plan-margins/clear`, async (req, res) => {
    const input = z.object({ ids: z.array(idSchema).min(1).max(5000).optional() }).strict().parse(req.body ?? {});
    const cleared = await transaction(pool, async client => {
      await lock(client);
      const cfg = await config(client);
      const drop = (input.ids ?? Object.keys(cfg.planMargins)).filter(id => cfg.planMargins[id]);
      if (!drop.length) return 0;
      cfg.planMargins = Object.fromEntries(Object.entries(cfg.planMargins).filter(([id]) => !drop.includes(id)));
      await writeSetting(client, marginsKey, cfg.planMargins);
      const plans = await client.query(`${PLANS} AND pl.id = ANY($2::uuid[]) FOR UPDATE OF pl`, [source, drop.filter(id => idSchema.safeParse(id).success)]);
      for (const plan of plans.rows) await repricePlan(client, plan, marginFor(cfg, plan.label, plan.id), cfg.pick);
      if (plans.rows.length) await endActivePreset(client);
      await audit(client, req, `${name}_plan_margins_clear`, 'setting', name, { cleared: drop.length, all: !input.ids });
      return drop.length;
    });
    res.json({ cleared });
  });
}
export function sourcesRouter(pool, env = process.env, fetcher = fetch) {
  const router = Router();
  // Parent Admin Shop: the admin sets URL, token and margin here; the token is write-only.
  router.get('/upstream', async (req, res) => {
    const cfg = await upstreamConfig(pool);
    const plans = await pool.query("SELECT pl.id,pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source='upstream'");
    res.json({ url: cfg.url, connected: Boolean(cfg.url && cfg.token), usdInr: cfg.usdInr, inrPerUsd: cfg.inrPerUsd, markupPct: cfg.pct, markupFixed: cfg.fixed, markupTiers: cfg.tiers, plans: plans.rows.length,
      individualMargins: plans.rows.filter(pl => cfg.planMargins[pl.id]).length,
      durations: groupDurations(plans.rows, cfg.durationMargins), durationMargins: cfg.durationMargins });
  });
  router.put('/upstream', async (req, res) => {
    const input = z.object({ url: z.string().trim().url().refine(u => u.startsWith('https://'), 'Must start with https://').optional(),
      token: z.string().trim().max(500).optional(), usdInr: z.number().positive().max(100000).optional(), markupPct: z.number().min(0).max(1000).optional(), markupFixed: z.number().min(0).max(1000000).optional(), markupTiers: tiersSchema.optional(), durationMargins: durationMarginsSchema.optional() }).strict().parse(req.body);
    await transaction(pool, async client => { await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))"); await saveUpstream(client, input); await audit(client, req, 'upstream_update', 'setting', 'upstream', { url: input.url ? 'changed' : undefined, usdInr: input.usdInr, markupPct: input.markupPct, markupFixed: input.markupFixed, markupTiers: input.markupTiers, durationMargins: input.durationMargins, token: input.token ? 'changed' : undefined }); });
    res.json({ ok: true });
  });
  router.get('/upstream/balance', async (req, res) => res.json(await upstreamCall(await upstreamConfig(pool), 'GET', '/balance', null, fetcher)));
  marginRoutes(router, pool, { name: 'upstream', source: 'upstream', config: upstreamConfig });
  // The parent shop's products for the Load pop-up: nothing is saved here.
  router.get('/upstream/catalog', async (req, res) => { const cfg = await upstreamConfig(pool), prices = {}; res.json({ products: await catalogPreview(pool, cfg, fetcher, prices), fields: UPSTREAM_PRICES, pick: cfg.pick, prices }); });
  // Loads the chosen products (names) and leaves every other product as it is; with no names it loads everything.
  router.post('/upstream/sync', async (req, res) => {
    const input = z.object({ names: z.array(z.string().trim().min(1).max(200)).min(1, 'Choose at least one product').max(5000).optional(), pick: pickSchema(UPSTREAM_PRICES).optional() }).strict().parse(req.body ?? {});
    const out = await transaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))");
      await savePick(client, 'upstream', input.pick);
      const cfg = await upstreamConfig(client);
      // Without the rate a rupee price cannot become a dollar price, and every role would quietly get the original price.
      if (pickNeedsRate(UPSTREAM_PRICES, cfg.pick) && !(cfg.inrPerUsd > 0)) throw new ApiError(409, RATE_FIRST);
      const r = await syncCatalog(client, cfg, fetcher, { only: input.names ?? null });
      if (input.names && !r.total) throw new ApiError(404, 'The chosen products are no longer in the parent shop. Open Load again.');
      if (input.pick) await repriceAll(client, 'upstream', cfg);
      // The active master preset keeps its prices through a Load: the Load brings the new cost, the preset the selling prices.
      const kept = await reapplyActivePreset(client, 'upstream'); if (kept) r.preset = kept;
      await audit(client, req, 'upstream_sync', 'setting', 'upstream', { ...r, chosen: input.names ? input.names.length : 'all', ...(input.pick ? { pick: input.pick } : {}) });
      return r;
    });
    res.json(out);
  });
  // Bantibhaiya Shop: a second supplier. Its two keys are write-only; the card only learns whether they are saved and their last characters.
  const mask = key => (key ? `••••${key.length >= 12 ? key.slice(-4) : ''}` : '');
  const bantiLock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('banti-settings'))");
  router.get('/banti', async (req, res) => {
    const cfg = await bantiConfig(pool);
    const plans = await pool.query('SELECT pl.id,pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1', [BANTI]);
    res.json({ url: cfg.url, connected: bantiConnected(cfg), apiKeyMask: mask(cfg.apiKey), masterKeyMask: mask(cfg.masterKey), creditInr: cfg.creditInr, inrPerUsd: cfg.inrPerUsd,
      markupPct: cfg.pct, markupFixed: cfg.fixed, markupTiers: cfg.tiers, plans: plans.rows.length,
      individualMargins: plans.rows.filter(pl => cfg.planMargins[pl.id]).length,
      durations: groupDurations(plans.rows, cfg.durationMargins), durationMargins: cfg.durationMargins, planMargins: cfg.planMargins });
  });
  router.put('/banti', async (req, res) => {
    const secret = z.string().trim().max(500).optional();
    const input = z.object({ url: z.string().trim().max(500).url().refine(u => u.startsWith('https://'), 'Must start with https://').optional(), apiKey: secret, masterKey: secret,
      creditInr: z.number().positive().max(100000).optional(), markupPct: z.number().min(0).max(1000).optional(), markupFixed: z.number().min(0).max(1000000).optional(),
      markupTiers: tiersSchema.optional(), durationMargins: durationMarginsSchema.optional() }).strict().parse(req.body);
    await transaction(pool, async client => { await bantiLock(client); await saveBanti(client, input);
      await audit(client, req, 'banti_update', 'setting', 'banti', { url: input.url ? 'changed' : undefined, apiKey: input.apiKey ? 'changed' : undefined, masterKey: input.masterKey ? 'changed' : undefined,
        creditInr: input.creditInr, markupPct: input.markupPct, markupFixed: input.markupFixed, markupTiers: input.markupTiers, durationMargins: input.durationMargins }); });
    res.json({ ok: true });
  });
  // Asks the supplier for its price list with the saved keys; nothing is saved.
  router.post('/banti/test', async (req, res) => {
    const data = await bantiCall(await bantiConfig(pool), { action: 'price_list' }, fetcher);
    res.json({ ok: true, products: Array.isArray(data?.products) ? data.products.length : 0 });
  });
  router.get('/banti/catalog', async (req, res) => { const cfg = await bantiConfig(pool), prices = {}; res.json({ products: await bantiPreview(pool, cfg, fetcher, prices), fields: BANTI_PRICES, pick: cfg.pick, prices }); });
  // Loads the chosen products (names) and leaves every other product as it is; with no names it loads everything.
  router.post('/banti/sync', async (req, res) => {
    const input = z.object({ names: z.array(z.string().trim().min(1).max(200)).min(1, 'Choose at least one product').max(5000).optional(), pick: pickSchema(BANTI_PRICES).optional() }).strict().parse(req.body ?? {});
    const out = await transaction(pool, async client => {
      await bantiLock(client);
      await savePick(client, 'banti', input.pick);
      const cfg = await bantiConfig(client);
      const r = await bantiSync(client, cfg, fetcher, { only: input.names ?? null });
      if (input.names && !r.total) throw new ApiError(404, 'The chosen products are no longer in Bantibhaiya Shop. Open Load again.');
      if (input.pick) await repriceAll(client, BANTI, cfg);
      const kept = await reapplyActivePreset(client, BANTI); if (kept) r.preset = kept;
      await audit(client, req, 'banti_sync', 'setting', 'banti', { ...r, chosen: input.names ? input.names.length : 'all', ...(input.pick ? { pick: input.pick } : {}) });
      return r;
    });
    res.json(out);
  });
  marginRoutes(router, pool, { name: 'banti', source: BANTI, config: bantiConfig });
  const describe = p => ({ id: p.id, name: p.name, variables: p.variables, configured: p.variables.every(v => Boolean(env[v])),
    // Selling from providers needs each provider's API contract; only own stock delivers keys today.
    delivery: false });
  router.get('/', async (req, res) => {
    const stock = await pool.query('SELECT count(*) AS total FROM stock_keys WHERE sale_id IS NULL');
    res.json({ providers: PROVIDERS.map(describe), stockLeft: Number(stock.rows[0].total) });
  });
  router.post('/:id/test', async (req, res) => {
    const provider = PROVIDERS.find(p => p.id === req.params.id);
    if (!provider) throw new ApiError(404, 'Record not found');
    if (!describe(provider).configured) throw new ApiError(409, `Not set up: add ${provider.variables.join(', ')} to the server variables`);
    let url;
    try { url = new URL(env[provider.variables.at(-1)]); } catch { throw new ApiError(409, 'The base URL in the server variables is not a valid URL'); }
    if (url.protocol !== 'https:') throw new ApiError(409, 'The base URL must start with https://');
    try {
      const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      res.json({ reachable: true, status: response.status });
    } catch { res.json({ reachable: false }); }
  });
  return router;
}
