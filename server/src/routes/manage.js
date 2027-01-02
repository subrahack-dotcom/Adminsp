import { catalogPreview, saveUpstream, syncCatalog, upstreamCall, upstreamConfig } from '../upstream.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PERMISSIONS } from '../auth.js';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { hashPassword } from '../security.js';
import { publicSettings, settingSchema, writeSetting } from '../settings.js';
import { audit, idSchema, money, one, passwordSchema, toCents, usernameSchema } from '../validation.js';
import { lockSuppliers, repricePlans } from '../margins.js';
import { BANTI, bantiCall, bantiConfig, bantiConnected, bantiPreview, bantiSync, saveBanti } from '../banti.js';

// A rupee rate decides what a supplier's price is in this shop's dollars. After it changes the next automatic round runs within a
// minute, so no product keeps an old cost; bot prices, which are in rupees, follow at once.
const refreshSoon = client => client.query('UPDATE auto_load_state SET last_run=NULL');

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
      if ('inr_per_usd' in input) { await lockSuppliers(client); await repricePlans(client); await refreshSoon(client); }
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
export function sourcesRouter(pool, env = process.env, fetcher = fetch) {
  const router = Router();
  // Parent Admin Shop: the admin sets URL and token here; the token is write-only. Margins are on the Pricing page (margins.js).
  router.get('/upstream', async (req, res) => {
    const cfg = await upstreamConfig(pool);
    const plans = await pool.query("SELECT count(*) AS n FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source='upstream'");
    res.json({ url: cfg.url, connected: Boolean(cfg.url && cfg.token), usdInr: cfg.usdInr, inrPerUsd: cfg.inrPerUsd, plans: Number(plans.rows[0].n) });
  });
  router.put('/upstream', async (req, res) => {
    const input = z.object({ url: z.string().trim().url().refine(u => u.startsWith('https://'), 'Must start with https://').optional(),
      token: z.string().trim().max(500).optional(), usdInr: z.number().positive().max(100000).optional() }).strict().parse(req.body);
    await transaction(pool, async client => { await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))"); await saveUpstream(client, input); if (input.usdInr !== undefined) await refreshSoon(client); await audit(client, req, 'upstream_update', 'setting', 'upstream', { url: input.url ? 'changed' : undefined, usdInr: input.usdInr, token: input.token ? 'changed' : undefined }); });
    res.json({ ok: true });
  });
  router.get('/upstream/balance', async (req, res) => res.json(await upstreamCall(await upstreamConfig(pool), 'GET', '/balance', null, fetcher)));
  // The parent shop's products for the Load pop-up: nothing is saved here.
  router.get('/upstream/catalog', async (req, res) => { const cfg = await upstreamConfig(pool), prices = {}; res.json({ products: await catalogPreview(pool, cfg, fetcher, prices), prices }); });
  // Loads the chosen products (names) and leaves every other product as it is; with no names it loads everything.
  router.post('/upstream/sync', async (req, res) => {
    const input = z.object({ names: z.array(z.string().trim().min(1).max(200)).min(1, 'Choose at least one product').max(5000).optional() }).strict().parse(req.body ?? {});
    const out = await transaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('upstream-settings'))");
      const cfg = await upstreamConfig(client);
      const r = await syncCatalog(client, cfg, fetcher, { only: input.names ?? null });
      if (input.names && !r.total) throw new ApiError(404, 'The chosen products are no longer in the parent shop. Open Load again.');
      await audit(client, req, 'upstream_sync', 'setting', 'upstream', { created: r.created, updated: r.updated, skipped: r.skipped, chosen: input.names ? input.names.length : 'all', ...(r.hidden.length ? { hidden: r.hidden.slice(0, 20) } : {}), ...(r.back.length ? { back: r.back.slice(0, 20) } : {}),
        ...(r.renamed.length ? { renamed: r.renamed.slice(0, 20) } : {}), ...(r.skipped ? { skippedWhy: r.skippedWhy } : {}) });
      return r;
    });
    res.json(out);
  });
  // Bantibhaiya Shop: a second supplier. Its two keys are write-only; the card only learns whether they are saved and their last characters.
  const mask = key => (key ? `••••${key.length >= 12 ? key.slice(-4) : ''}` : '');
  const bantiLock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('banti-settings'))");
  router.get('/banti', async (req, res) => {
    const cfg = await bantiConfig(pool);
    const plans = await pool.query('SELECT count(*) AS n FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1', [BANTI]);
    res.json({ url: cfg.url, connected: bantiConnected(cfg), apiKeyMask: mask(cfg.apiKey), masterKeyMask: mask(cfg.masterKey), creditInr: cfg.creditInr, inrPerUsd: cfg.inrPerUsd, plans: Number(plans.rows[0].n) });
  });
  router.put('/banti', async (req, res) => {
    const secret = z.string().trim().max(500).optional();
    const input = z.object({ url: z.string().trim().max(500).url().refine(u => u.startsWith('https://'), 'Must start with https://').optional(), apiKey: secret, masterKey: secret,
      creditInr: z.number().positive().max(100000).optional() }).strict().parse(req.body);
    await transaction(pool, async client => { await bantiLock(client); await saveBanti(client, input); if (input.creditInr !== undefined) await refreshSoon(client);
      await audit(client, req, 'banti_update', 'setting', 'banti', { url: input.url ? 'changed' : undefined, apiKey: input.apiKey ? 'changed' : undefined, masterKey: input.masterKey ? 'changed' : undefined,
        creditInr: input.creditInr }); });
    res.json({ ok: true });
  });
  // Asks the supplier for its price list with the saved keys; nothing is saved.
  router.post('/banti/test', async (req, res) => {
    const data = await bantiCall(await bantiConfig(pool), { action: 'price_list' }, fetcher);
    res.json({ ok: true, products: Array.isArray(data?.products) ? data.products.length : 0 });
  });
  router.get('/banti/catalog', async (req, res) => { const cfg = await bantiConfig(pool), prices = {}; res.json({ products: await bantiPreview(pool, cfg, fetcher, prices), prices }); });
  // Loads the chosen products (names) and leaves every other product as it is; with no names it loads everything.
  router.post('/banti/sync', async (req, res) => {
    const input = z.object({ names: z.array(z.string().trim().min(1).max(200)).min(1, 'Choose at least one product').max(5000).optional() }).strict().parse(req.body ?? {});
    const out = await transaction(pool, async client => {
      await bantiLock(client);
      const cfg = await bantiConfig(client);
      const r = await bantiSync(client, cfg, fetcher, { only: input.names ?? null });
      if (input.names && !r.total) throw new ApiError(404, 'The chosen products are no longer in Bantibhaiya Shop. Open Load again.');
      await audit(client, req, 'banti_sync', 'setting', 'banti', { created: r.created, updated: r.updated, skipped: r.skipped, chosen: input.names ? input.names.length : 'all', ...(r.skipped ? { skippedWhy: r.skippedWhy } : {}) });
      return r;
    });
    res.json(out);
  });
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
