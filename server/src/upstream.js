import { refusalKind, refusalMessage, refusalTexts, shownRefusal } from './refusals.js';
import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { marginFor, neatDuration } from './source-margins.js';
import { pickedPrices, rawPrices, sourcePrices } from './source-prices.js';

// A plan's shown name is the tidy spelling ("7 DaYs" -> "7 Days"), the same neatDuration rule as the Bantibhaiya load.
// Parent Admin Shop connection. The token is stored server-side only and never returned to any client.
export const UPSTREAM_KEYS = ['upstream_url', 'upstream_token', 'upstream_markup_pct', 'upstream_markup_fixed', 'upstream_markup_tiers', 'upstream_duration_margins', 'upstream_plan_margins', 'upstream_usd_inr'];
export async function upstreamConfig(db) {
  const s = await readSettings(db, [...UPSTREAM_KEYS, 'upstream_price_pick', 'inr_per_usd']);
  return { pick: s.upstream_price_pick ?? {}, inrPerUsd: Number(s.inr_per_usd ?? 0), usdInr: Number(s.upstream_usd_inr ?? 0), url: s.upstream_url || '', token: s.upstream_token || '', pct: Number(s.upstream_markup_pct ?? 0), fixed: Number(s.upstream_markup_fixed ?? 0), tiers: s.upstream_markup_tiers ?? {}, durationMargins: s.upstream_duration_margins ?? {}, planMargins: s.upstream_plan_margins ?? {} };
}
export async function saveUpstream(db, input) {
  if (input.url !== undefined) await writeSetting(db, 'upstream_url', input.url.replace(/\/+$/, ''));
  if (input.token) await writeSetting(db, 'upstream_token', input.token);
  if (input.usdInr !== undefined) await writeSetting(db, 'upstream_usd_inr', input.usdInr);
  if (input.markupPct !== undefined) await writeSetting(db, 'upstream_markup_pct', input.markupPct);
  if (input.markupFixed !== undefined) await writeSetting(db, 'upstream_markup_fixed', input.markupFixed);
  if (input.markupTiers !== undefined) await writeSetting(db, 'upstream_markup_tiers', input.markupTiers);
  if (input.durationMargins !== undefined) await writeSetting(db, 'upstream_duration_margins', input.durationMargins);
}
// Selling price from parent cost: cost + pct% + fixed amount, in whole cents.
export const retailCents = (costCents, pct, fixed) => Math.max(0, Math.round(costCents * (1 + pct / 100) + fixed * 100));
// The three selling prices of a plan from one margin: user, reseller, pro reseller. null = that tier has no margin saved, keep its price.
// picked: a supplier price the admin chose for a role (source-prices.js) replaces that role's margin price.
export const tierPrices = (costCents, margin, picked = {}) => {
  const tier = m => (m ? retailCents(costCents, Number(m.pct), Number(m.fixed)) : null);
  return { price: picked.price ?? retailCents(costCents, margin.pct, margin.fixed), reseller: picked.reseller ?? tier(margin.reseller), pro: picked.pro ?? tier(margin.pro) };
};
const PRICE_SET = 'price_cents=$2,reseller_price_cents=COALESCE($3::bigint,reseller_price_cents),pro_price_cents=COALESCE($4::bigint,pro_price_cents),bot_price_paise=$5,bot_reseller_price_paise=$6';
// Puts a plan's prices on it again from its last synced cost: the supplier price picked for a role, else the margin.
export async function repricePlan(db, plan, margin, pick = {}) {
  const picked = pickedPrices(pick, plan.source_prices, plan.cost_cents);
  const p = tierPrices(Number(plan.cost_cents), margin, picked);
  await db.query(`UPDATE product_plans SET ${PRICE_SET} WHERE id=$1`, [plan.id, p.price, p.reseller, p.pro, picked.bot, picked.botReseller]);
}
// Every price the Parent Admin Shop sends for a plan, with its unit.
export const UPSTREAM_PRICES = [{ id: 'price_usd', unit: 'usd' }, { id: 'price', unit: 'inr' }, { id: 'default_user_price', unit: 'inr' }, { id: 'default_reseller_price', unit: 'inr' }];

// Sellers, API users and bot customers must never learn where products come from: they get UNAVAILABLE, the main admin gets the real reason.
export const UNAVAILABLE = 'This service is temporarily unavailable. Please try again later.';
// A supplier may need well over 10 seconds to generate a key; cutting it off earlier leaves a paid order waiting for a person.
export const UPSTREAM_TIMEOUT_MS = 60000;
export async function upstreamCall(cfg, method, path, body, fetcher = fetch) {
  if (!cfg.url || !cfg.token) throw new ApiError(409, UNAVAILABLE, 'Parent shop is not connected: add its URL and token in Sources');
  let response;
  try {
    response = await fetcher(`${cfg.url}${path}`, { method, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch { throw new ApiError(502, UNAVAILABLE, 'Parent shop could not be reached'); }
  let json; try { json = await response.json(); } catch { throw new ApiError(502, UNAVAILABLE, 'Parent shop sent an unreadable answer'); }
  if (!response.ok || json?.ok === false) {
    const error = new ApiError(502, UNAVAILABLE, `Parent shop: ${json?.error?.message ?? json?.error ?? `HTTP ${response.status}`}`.slice(0, 300));
    // A clear "out of stock" / "insufficient balance" from the supplier itself (never a 5xx): the one case an order is refunded by itself.
    const kind = refusalKind(refusalTexts(json));
    if (response.status < 500 || kind === 'unavailable') error.refusal = kind;
    error.said = shownRefusal(kind, refusalMessage(json));   // the supplier's exact answer, shown with the order (refusals.js)
    throw error;
  }
  return json.data ?? json;
}

// Parent cost in whole US cents: only price_usd is used (the shop's balances are in USD); other price fields are ignored.
export const usdCents = item => Math.round(Number(item?.price_usd) * 100);
// Owner's rule: the parent shop's dollar is not this shop's dollar. With "₹ for $1" saved on the Parent shop card (cfg.usdInr),
// a plan's cost in this shop's dollars = price_usd x that rate / this shop's "₹ for $1" (cfg.inrPerUsd), the same way as Bantibhaiya credits.
// Example: $1 at ₹25 in a shop where $1 is ₹1 costs $25. With no parent rate saved the parent's dollar counts as this shop's dollar.
export const parentCostCents = (item, cfg = {}) => (cfg.usdInr > 0 ? Math.round(Number(item?.price_usd) * cfg.usdInr / cfg.inrPerUsd * 100) : usdCents(item));
export const PARENT_RATE_FIRST = 'Set "₹ for $1 of balance (users)" in Settings first: the Parent shop\'s dollar prices are turned into your shop\'s dollars with it';
const parentRatesReady = cfg => !(cfg.usdInr > 0) || cfg.inrPerUsd > 0;
export const isDisabled = item => item?.disable === true || item?.disabled === true || item?.disable === 'true' || item?.disabled === 'true';

const catalogItems = async (cfg, fetcher) => { const data = await upstreamCall(cfg, 'GET', '/catalog?include=glory', null, fetcher); return Array.isArray(data?.products) ? data.products : []; };
const itemName = item => String(item?.product_name ?? '').trim().slice(0, 200);
const itemValid = item => { const cost = usdCents(item); return Boolean(String(item?.product_id ?? '') && itemName(item) && Number.isFinite(cost) && cost >= 0); };

// One line of the Load pop-up. up/down count the plans a Load would change; changes lists them (admin only).
export const previewRow = (name, loaded) => ({ name, plans: 0, loaded, off: true, up: 0, down: 0, changes: [] });
// Owner's rule: the supplier's original is kept apart from this shop's selling price and is the only thing compared:
// the original at the last Load (saved.cost_cents) against the original now. A margin or a price typed by hand never counts.
// saved: the plan's row in this shop (none = not loaded, nothing to compare).
export function noteChange(row, label, saved, cost) {
  if (!saved) return;
  const what = 'original', from = saved.cost_cents === null ? NaN : Number(saved.cost_cents), to = cost;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return;
  if (to > from) row.up++; else row.down++;
  if (row.changes.length < 20) row.changes.push({ label, from, to, what });
}

// What the parent shop offers, one line per product, for the admin to choose what to load. `loaded` marks a product already in this shop.
// detail (optional) is filled with every price the supplier sends: product name -> [{ label, values }].
export async function catalogPreview(db, cfg, fetcher, detail = {}) {
  const items = await catalogItems(cfg, fetcher);
  const have = new Set((await db.query("SELECT source_ref FROM products WHERE source='upstream'")).rows.map(r => r.source_ref));
  const saved = new Map((await db.query("SELECT pl.id,pl.source_plan_id,pl.cost_cents,pl.price_cents FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source='upstream'")).rows.map(r => [r.source_plan_id, r]));
  const byName = new Map();
  for (const item of items) {
    if (!itemValid(item)) continue;
    const name = itemName(item), row = byName.get(name) ?? previewRow(name, have.has(name.slice(0, 100)));
    const ref = String(item.product_id).slice(0, 100);
    const label = neatDuration(String(item.duration ?? ref)).slice(0, 60) || ref;
    // Without the shop's own rate a converted cost cannot be worked out, so nothing is compared.
    const rates = parentRatesReady(cfg), cost = rates ? parentCostCents(item, cfg) : null, plan = saved.get(ref);
    row.plans++; row.off = row.off && isDisabled(item); if (rates) noteChange(row, label, plan, cost); byName.set(name, row);
    // cost: the supplier's original for this plan in this shop's cents, shown plainly in the Load pop-up.
    (detail[name] ??= []).push({ label, ...(rates ? { cost } : {}), values: rawPrices(UPSTREAM_PRICES, item) });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Pulls the parent catalog: one local product per product_name, one plan per parent product_id (duration).
// only: the product names the admin chose; every other product is left exactly as it is.
// knownOnly: refresh the products this shop already has and never add a new product (used by automatic refreshes, so they cannot undo the admin's choice).
export async function syncCatalog(client, cfg, fetcher, { only = null, knownOnly = false } = {}) {
  if (!parentRatesReady(cfg)) throw new ApiError(409, PARENT_RATE_FIRST);
  const all = await catalogItems(cfg, fetcher);
  const wanted = only ? new Set([...only].map(name => String(name).trim().slice(0, 200))) : null;
  const items = wanted ? all.filter(item => wanted.has(itemName(item))) : all;
  let created = 0, updated = 0, skipped = 0;
  const productState = new Map(); // product id -> true while every plan seen is disabled
  try {
    for (const item of items) {
      const ref = String(item.product_id ?? '').slice(0, 100); const name = String(item.product_name ?? '').trim().slice(0, 200);
      const cost = parentCostCents(item, cfg);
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
      const label = neatDuration(String(item.duration ?? ref)).slice(0, 60) || ref;
      const plan = (await client.query('SELECT pl.id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 AND pl.source_plan_id=$2', ['upstream', ref])).rows[0];
      const margin = marginFor(cfg, label, plan?.id);
      // The margin is only read here, never written: a sync brings the parent's newest cost and keeps every saved margin.
      const sent = sourcePrices(UPSTREAM_PRICES, item, cfg), picked = pickedPrices(cfg.pick, sent, cost);
      const { price, reseller, pro } = tierPrices(cost, margin, picked);
      const extra = [JSON.stringify(sent), picked.bot, picked.botReseller];
      if (plan) { await client.query('UPDATE product_plans SET label=$2,cost_cents=$3,price_cents=$4,disabled=$5,needs_guild_id=$6,reseller_price_cents=COALESCE($7::bigint,reseller_price_cents),pro_price_cents=COALESCE($8::bigint,pro_price_cents),source_prices=$9::jsonb,bot_price_paise=$10,bot_reseller_price_paise=$11 WHERE id=$1', [plan.id, label, cost, price, off, item.needs_guild_id === true, reseller, pro, ...extra]); updated++; }
      else { await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,cost_cents,source_plan_id,disabled,needs_guild_id,reseller_price_cents,pro_price_cents,source_prices,bot_price_paise,bot_reseller_price_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)', [randomUUID(), product.id, label, price, cost, ref, off, item.needs_guild_id === true, reseller, pro, ...extra]); created++; }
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
