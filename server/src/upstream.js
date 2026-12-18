import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { marginFor } from './source-margins.js';

// Parent Admin Shop connection. The token is stored server-side only and never returned to any client.
export const UPSTREAM_KEYS = ['upstream_url', 'upstream_token', 'upstream_markup_pct', 'upstream_markup_fixed', 'upstream_markup_tiers', 'upstream_duration_margins', 'upstream_plan_margins'];
export async function upstreamConfig(db) {
  const s = await readSettings(db, UPSTREAM_KEYS);
  return { url: s.upstream_url || '', token: s.upstream_token || '', pct: Number(s.upstream_markup_pct ?? 0), fixed: Number(s.upstream_markup_fixed ?? 0), tiers: s.upstream_markup_tiers ?? {}, durationMargins: s.upstream_duration_margins ?? {}, planMargins: s.upstream_plan_margins ?? {} };
}
export async function saveUpstream(db, input) {
  if (input.url !== undefined) await writeSetting(db, 'upstream_url', input.url.replace(/\/+$/, ''));
  if (input.token) await writeSetting(db, 'upstream_token', input.token);
  if (input.markupPct !== undefined) await writeSetting(db, 'upstream_markup_pct', input.markupPct);
  if (input.markupFixed !== undefined) await writeSetting(db, 'upstream_markup_fixed', input.markupFixed);
  if (input.markupTiers !== undefined) await writeSetting(db, 'upstream_markup_tiers', input.markupTiers);
  if (input.durationMargins !== undefined) await writeSetting(db, 'upstream_duration_margins', input.durationMargins);
}
// Selling price from parent cost: cost + pct% + fixed amount, in whole cents.
export const retailCents = (costCents, pct, fixed) => Math.max(0, Math.round(costCents * (1 + pct / 100) + fixed * 100));
// The three selling prices of a plan from one margin: user, reseller, pro reseller. null = that tier has no margin saved, keep its price.
export const tierPrices = (costCents, margin) => {
  const tier = m => (m ? retailCents(costCents, Number(m.pct), Number(m.fixed)) : null);
  return { price: retailCents(costCents, margin.pct, margin.fixed), reseller: tier(margin.reseller), pro: tier(margin.pro) };
};
const PRICE_SET = 'price_cents=$2,reseller_price_cents=COALESCE($3::bigint,reseller_price_cents),pro_price_cents=COALESCE($4::bigint,pro_price_cents)';
// Puts a margin's three prices on a plan from its last synced cost.
export async function repricePlan(db, plan, margin) {
  const p = tierPrices(Number(plan.cost_cents), margin);
  await db.query(`UPDATE product_plans SET ${PRICE_SET} WHERE id=$1`, [plan.id, p.price, p.reseller, p.pro]);
}

// Sellers, API users and bot customers must never learn where products come from: they get UNAVAILABLE, the main admin gets the real reason.
export const UNAVAILABLE = 'This service is temporarily unavailable. Please try again later.';
export async function upstreamCall(cfg, method, path, body, fetcher = fetch) {
  if (!cfg.url || !cfg.token) throw new ApiError(409, UNAVAILABLE, 'Parent shop is not connected: add its URL and token in Sources');
  let response;
  try {
    response = await fetcher(`${cfg.url}${path}`, { method, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(10000) });
  } catch { throw new ApiError(502, UNAVAILABLE, 'Parent shop could not be reached'); }
  let json; try { json = await response.json(); } catch { throw new ApiError(502, UNAVAILABLE, 'Parent shop sent an unreadable answer'); }
  if (!response.ok || json?.ok === false) throw new ApiError(502, UNAVAILABLE, `Parent shop: ${json?.error?.message ?? json?.error ?? `HTTP ${response.status}`}`.slice(0, 300));
  return json.data ?? json;
}

// Parent cost in whole US cents: only price_usd is used (the shop's balances are in USD); other price fields are ignored.
export const usdCents = item => Math.round(Number(item?.price_usd) * 100);
export const isDisabled = item => item?.disable === true || item?.disabled === true || item?.disable === 'true' || item?.disabled === 'true';

const catalogItems = async (cfg, fetcher) => { const data = await upstreamCall(cfg, 'GET', '/catalog?include=glory', null, fetcher); return Array.isArray(data?.products) ? data.products : []; };
const itemName = item => String(item?.product_name ?? '').trim().slice(0, 200);
const itemValid = item => { const cost = usdCents(item); return Boolean(String(item?.product_id ?? '') && itemName(item) && Number.isFinite(cost) && cost >= 0); };

// What the parent shop offers, one line per product, for the admin to choose what to load. `loaded` marks a product already in this shop.
export async function catalogPreview(db, cfg, fetcher) {
  const items = await catalogItems(cfg, fetcher);
  const have = new Set((await db.query("SELECT source_ref FROM products WHERE source='upstream'")).rows.map(r => r.source_ref));
  const byName = new Map();
  for (const item of items) {
    if (!itemValid(item)) continue;
    const name = itemName(item), row = byName.get(name) ?? { name, plans: 0, loaded: have.has(name.slice(0, 100)), off: true };
    row.plans++; row.off = row.off && isDisabled(item); byName.set(name, row);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Pulls the parent catalog: one local product per product_name, one plan per parent product_id (duration).
// only: the product names the admin chose; every other product is left exactly as it is.
// knownOnly: refresh the products this shop already has and never add a new product (used by automatic refreshes, so they cannot undo the admin's choice).
export async function syncCatalog(client, cfg, fetcher, { only = null, knownOnly = false } = {}) {
  const all = await catalogItems(cfg, fetcher);
  const wanted = only ? new Set([...only].map(name => String(name).trim().slice(0, 200))) : null;
  const items = wanted ? all.filter(item => wanted.has(itemName(item))) : all;
  let created = 0, updated = 0, skipped = 0;
  const productState = new Map(); // product id -> true while every plan seen is disabled
  try {
    for (const item of items) {
      const ref = String(item.product_id ?? '').slice(0, 100); const name = String(item.product_name ?? '').trim().slice(0, 200);
      const cost = usdCents(item);
      if (!ref || !name || !Number.isFinite(cost) || cost < 0) { skipped++; continue; }
      const off = isDisabled(item);
      let product = (await client.query("SELECT id FROM products WHERE source='upstream' AND source_ref=$1", [name.slice(0, 100)])).rows[0];
      if (!product && knownOnly) continue;
      if (!product) {
        const id = randomUUID();
        await client.query("INSERT INTO products(id,name,sku,badge,source,source_ref,active,price_cents) VALUES ($1,$2,$3,'','upstream',$4,true,0)", [id, name, `up-${id}`.slice(0, 100), name.slice(0, 100)]);
        product = { id };
      }
      productState.set(product.id, (productState.get(product.id) ?? true) && off);
      const label = String(item.duration ?? ref).trim().slice(0, 60) || ref;
      const plan = (await client.query('SELECT pl.id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 AND pl.source_plan_id=$2', ['upstream', ref])).rows[0];
      const margin = marginFor(cfg, label, plan?.id);
      // The margin is only read here, never written: a sync brings the parent's newest cost and keeps every saved margin.
      const { price, reseller, pro } = tierPrices(cost, margin);
      if (plan) { await client.query('UPDATE product_plans SET label=$2,cost_cents=$3,price_cents=$4,disabled=$5,needs_guild_id=$6,reseller_price_cents=COALESCE($7::bigint,reseller_price_cents),pro_price_cents=COALESCE($8::bigint,pro_price_cents) WHERE id=$1', [plan.id, label, cost, price, off, item.needs_guild_id === true, reseller, pro]); updated++; }
      else { await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,cost_cents,source_plan_id,disabled,needs_guild_id,reseller_price_cents,pro_price_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [randomUUID(), product.id, label, price, cost, ref, off, item.needs_guild_id === true, reseller, pro]); created++; }
    }
    for (const [id, off] of productState) await client.query('UPDATE products SET disabled=$2 WHERE id=$1', [id, off]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Admin-only route: show the database reason so the owner can act on it.
    throw new ApiError(500, `Sync failed: ${error.code ?? ''} ${error.message ?? ''}`.trim().slice(0, 300));
  }
  return { created, updated, skipped, total: items.length };
}

// Purchases must use placeOrder in orders.js so wallet reservations survive uncertain delivery.
