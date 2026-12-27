// Pricing by margin only (owner's rule 2026-12-25). Every selling price of a supplier product = the supplier's price + a margin.
// A margin is a percentage or a fixed amount, one per role, and is looked for in three places: the plan, else its product, else the
// default for everything. Each role is looked up on its own, so a plan may change only the reseller's margin.
// - A Load brings the newest supplier price and calls repricePlans; it never writes a margin.
// - A margin is never negative, so a price can never be below what the supplier charges.
// - Until the default margin is saved for the first time prices stay as they are, only lifted to cost where they were below it.
// Shop roles are priced in US cents, the two bot roles in paise (a bot sells in rupees); a bot's fixed margin is in rupees.
// src/lib/margins.ts mirrors the roles, the limits and the sum; change both together.
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { audit, idSchema, one, paged, pagination } from './validation.js';

export const MARGIN_ROLES = ['user', 'reseller', 'pro', 'bot', 'bot_reseller'];
const DEFAULT_KEY = 'margin_default';
export const marginSchema = z.object({ kind: z.enum(['pct', 'fixed']), value: z.number().min(0).max(1000000) }).strict()
  .refine(m => m.kind === 'fixed' || m.value <= 1000, 'A percentage margin can be at most 1000%');
const margin = marginSchema;
export const defaultMarginSchema = z.object({ user: margin, reseller: margin, pro: margin, bot: margin.optional(), bot_reseller: margin.optional() }).strict();
export const ownMarginSchema = z.object(Object.fromEntries(MARGIN_ROLES.map(role => [role, margin.optional()]))).strict()
  .refine(v => Object.keys(v).length > 0, 'Set at least one margin');

/** Cost + margin in the smallest unit (cents or paise). Rounded up, so even a tiny percentage earns something; never below cost. */
export function withMargin(cost, m) {
  const price = m.kind === 'pct' ? Math.ceil(cost * (1 + m.value / 100) - 1e-6) : cost + Math.round(m.value * 100);
  return Math.max(cost, price);
}
/** The margin each role gets for one plan: the plan's own, else its product's, else the default. */
export const effectiveMargins = (general, product, plan) => Object.fromEntries(MARGIN_ROLES.map(role => [role, plan?.[role] ?? product?.[role] ?? general?.[role] ?? null]));
/** The five prices of a plan. A bot price is null when it has no margin or the ₹ rate is not set. */
export function pricesFor(costCents, margins, inrPerUsd) {
  const cost = Number(costCents), paise = Math.round(cost * Number(inrPerUsd || 0));
  const shop = m => withMargin(cost, m), bot = m => (m && paise > 0 ? withMargin(paise, m) : null);
  return { user: shop(margins.user), reseller: shop(margins.reseller), pro: shop(margins.pro), bot: bot(margins.bot), bot_reseller: bot(margins.bot_reseller) };
}

export const defaultMargin = async db => (await readSettings(db, [DEFAULT_KEY]))[DEFAULT_KEY];
// Everything that writes a supplier's prices takes that supplier's lock; a margin change concerns both, always in this order.
export async function lockSuppliers(client) {
  for (const name of ['upstream-settings', 'banti-settings']) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [name]);
}

const COLUMNS = { user: 'price_cents', reseller: 'reseller_price_cents', pro: 'pro_price_cents', bot: 'bot_price_paise', bot_reseller: 'bot_reseller_price_paise' };
const num = v => (v === null || v === undefined ? null : Number(v));
/** Puts the margins on every supplier plan (or one supplier's / product's / plan's). Returns what moved, judged by the user price or, when that stayed, any other. */
export async function repricePlans(client, { source = null, productId = null, planId = null } = {}) {
  const settings = await readSettings(client, [DEFAULT_KEY, 'inr_per_usd']), general = settings[DEFAULT_KEY];
  const rows = (await client.query(`SELECT pl.id,pl.cost_cents,${Object.values(COLUMNS).map(c => `pl.${c}`).join(',')},pl.margins AS plan_margins,p.margins AS product_margins
    FROM product_plans pl JOIN products p ON p.id=pl.product_id
    WHERE p.source<>'stock' AND pl.cost_cents>0 AND ($1::text IS NULL OR p.source=$1) AND ($2::uuid IS NULL OR p.id=$2) AND ($3::uuid IS NULL OR pl.id=$3)
    ORDER BY pl.id`, [source, productId, planId])).rows;
  const out = { plans: rows.length, changed: 0, up: 0, down: 0 }, changed = [];
  for (const row of rows) {
    const cost = Number(row.cost_cents), was = Object.fromEntries(MARGIN_ROLES.map(role => [role, num(row[COLUMNS[role]])]));
    const lift = v => (v === null ? null : Math.max(v, cost));
    const now = general ? pricesFor(cost, effectiveMargins(general, row.product_margins, row.plan_margins), settings.inr_per_usd)
      : { ...was, user: lift(was.user), reseller: lift(was.reseller), pro: lift(was.pro) };
    const moved = MARGIN_ROLES.filter(role => now[role] !== was[role]);
    if (!moved.length) continue;
    out.changed++;
    const role = moved.includes('user') ? 'user' : moved[0];
    if ((now[role] ?? 0) > (was[role] ?? 0)) out.up++; else out.down++;
    changed.push({ id: row.id, ...now });
  }
  if (changed.length) await client.query(`UPDATE product_plans pl SET price_cents=t.a,reseller_price_cents=t.b,pro_price_cents=t.c,bot_price_paise=t.d,bot_reseller_price_paise=t.e
    FROM unnest($1::uuid[],$2::bigint[],$3::bigint[],$4::bigint[],$5::bigint[],$6::bigint[]) AS t(id,a,b,c,d,e) WHERE pl.id=t.id`,
  [changed.map(c => c.id), ...MARGIN_ROLES.map(role => changed.map(c => c[role]))]);
  return out;
}

// A dry run does the whole change and then undoes it, so the numbers shown before saving are exactly what saving will do.
class Undo extends Error {}
async function change(pool, dry, work) {
  let result;
  try {
    await transaction(pool, async client => { await lockSuppliers(client); result = await work(client); if (dry) throw new Undo('dry run'); });
  } catch (error) { if (!(error instanceof Undo)) throw error; }
  return { ...result, dry };
}

export function marginsRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const s = await readSettings(pool, [DEFAULT_KEY, 'inr_per_usd', 'auto_load_on', 'upstream_markup_pct', 'upstream_markup_fixed', 'banti_markup_pct', 'banti_markup_fixed']);
    const n = one(await pool.query(`SELECT count(*) FILTER (WHERE pl.cost_cents>0) AS plans,count(DISTINCT p.id) AS products,
      count(DISTINCT p.id) FILTER (WHERE p.margins IS NOT NULL) AS product_margins,count(*) FILTER (WHERE pl.margins IS NOT NULL) AS plan_margins,
      count(DISTINCT p.id) FILTER (WHERE p.awaiting_margin) AS awaiting
      FROM products p LEFT JOIN product_plans pl ON pl.product_id=p.id WHERE p.source<>'stock'`));
    const round = (await pool.query('SELECT last_run,last_note FROM auto_load_state')).rows[0];
    // Only a starting point for the first save: the user margin the shop used before pricing by margin only.
    const old = [['upstream_markup_pct', 'pct'], ['upstream_markup_fixed', 'fixed'], ['banti_markup_pct', 'pct'], ['banti_markup_fixed', 'fixed']].find(([key]) => Number(s[key] ?? 0) > 0);
    res.json({ default: s[DEFAULT_KEY], suggested: old ? { kind: old[1], value: Number(s[old[0]]) } : null, inrPerUsd: Number(s.inr_per_usd ?? 0), plans: Number(n.plans), products: Number(n.products),
      productMargins: Number(n.product_margins), planMargins: Number(n.plan_margins), awaiting: Number(n.awaiting), autoLoad: { on: s.auto_load_on !== false, lastRun: round?.last_run ?? null, note: round?.last_note ?? '' } });
  });
  // Supplier products with their plans: what the supplier charges, whose margin counts and the five prices.
  router.get('/products', async (req, res) => {
    const p = pagination(req.query), own = req.query.own === 'yes';
    const where = `WHERE p.source<>'stock' AND EXISTS (SELECT 1 FROM product_plans x WHERE x.product_id=p.id AND x.cost_cents>0) AND strpos(lower(p.name),$1)>0
      AND ($2::boolean IS FALSE OR p.margins IS NOT NULL OR EXISTS (SELECT 1 FROM product_plans x WHERE x.product_id=p.id AND x.margins IS NOT NULL))`;
    const count = await pool.query(`SELECT count(*) AS total FROM products p ${where}`, [p.q.toLowerCase(), own]);
    const products = (await pool.query(`SELECT p.id,p.name,p.source,p.active,p.disabled,p.awaiting_margin,p.margins FROM products p ${where} ORDER BY lower(p.name),p.id LIMIT $3 OFFSET $4`, [p.q.toLowerCase(), own, p.limit, p.offset])).rows;
    const plans = (await pool.query('SELECT * FROM product_plans WHERE product_id = ANY($1::uuid[]) AND cost_cents>0 ORDER BY cost_cents,position,created_at', [products.map(r => r.id)])).rows;
    res.json(paged(products.map(r => ({ ...r, plans: plans.filter(pl => pl.product_id === r.id).map(pl => ({ id: pl.id, label: pl.label, cost_cents: Number(pl.cost_cents), margins: pl.margins,
      prices: Object.fromEntries(MARGIN_ROLES.map(role => [role, num(pl[COLUMNS[role]])])) })) })), count, p));
  });
  const body = schema => z.object({ margins: schema, dry: z.boolean().default(false) }).strict();
  router.put('/default', async (req, res) => {
    const input = body(defaultMarginSchema).parse(req.body);
    res.json(await change(pool, input.dry, async client => {
      await writeSetting(client, DEFAULT_KEY, input.margins);
      const moved = await repricePlans(client);
      const opened = (await client.query('UPDATE products SET active=true,awaiting_margin=false WHERE awaiting_margin')).rowCount;
      await audit(client, req, 'margin_default', 'setting', DEFAULT_KEY, { ...input.margins, changed: moved.changed });
      return { ...moved, opened };
    }));
  });
  // A product's or one plan's own margin; null puts it back under the margin above it.
  const own = (table, target) => async (req, res) => {
    const id = idSchema.parse(req.params.id), input = body(ownMarginSchema.nullable()).parse(req.body);
    res.json(await change(pool, input.dry, async client => {
      if (!(await defaultMargin(client))) throw new ApiError(409, 'Save the default margin first');
      one(await client.query(`UPDATE ${table} SET margins=$2::jsonb WHERE id=$1 RETURNING id`, [id, input.margins === null ? null : JSON.stringify(input.margins)]));
      const moved = await repricePlans(client, { [target]: id });
      await audit(client, req, target === 'planId' ? 'margin_plan' : 'margin_product', target === 'planId' ? 'plan' : 'product', id, { margins: input.margins, changed: moved.changed });
      return moved;
    }));
  };
  router.put('/products/:id', own('products', 'productId'));
  router.put('/plans/:id', own('product_plans', 'planId'));
  return router;
}
