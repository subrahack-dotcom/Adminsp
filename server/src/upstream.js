import { refusalKind, refusalMessage, refusalTexts, shownRefusal } from './refusals.js';
import { ApiError } from './errors.js';
import { gotReply, noReply, readReply } from './supplier-reply.js';
import { readSettings, writeSetting } from './settings.js';
import { neatDuration } from './durations.js';
import { defaultMargin, repricePlans } from './margins.js';
import { planAgain, productAgain } from './deleted-products.js';

// A plan's shown name is the tidy spelling ("7 DaYs" -> "7 Days"), the same neatDuration rule as the Bantibhaiya load.
// Parent Admin Shop connection. The token is stored server-side only and never returned to any client.
export async function upstreamConfig(db) {
  const s = await readSettings(db, ['upstream_url', 'upstream_token', 'upstream_usd_inr', 'inr_per_usd']);
  return { inrPerUsd: Number(s.inr_per_usd ?? 0), usdInr: Number(s.upstream_usd_inr ?? 0), url: s.upstream_url || '', token: s.upstream_token || '' };
}
export async function saveUpstream(db, input) {
  if (input.url !== undefined) await writeSetting(db, 'upstream_url', input.url.replace(/\/+$/, ''));
  if (input.token) await writeSetting(db, 'upstream_token', input.token);
  if (input.usdInr !== undefined) await writeSetting(db, 'upstream_usd_inr', input.usdInr);
}

// Sellers, API users and bot customers must never learn where products come from: they get UNAVAILABLE, the main admin gets the real reason.
export const UNAVAILABLE = 'This service is temporarily unavailable. Please try again later.';
// A supplier may need well over 10 seconds to generate a key; cutting it off earlier leaves a paid order waiting for a person.
export const UPSTREAM_TIMEOUT_MS = 60000;
export async function upstreamCall(cfg, method, path, body, fetcher = fetch) {
  if (!cfg.url || !cfg.token) throw new ApiError(409, UNAVAILABLE, 'Parent shop is not connected: add its URL and token in Sources');
  let response; const started = Date.now(), secrets = [cfg.token];
  // `reply` on every failure: what really came back, for the main admin's order list only (supplier-reply.js).
  const fail = (detail, reply) => Object.assign(new ApiError(502, UNAVAILABLE, detail), { reply });
  try {
    response = await fetcher(`${cfg.url}${path}`, { method, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch (error) { throw fail('Parent shop could not be reached', noReply(error, started)); }
  const { json, text } = await readReply(response);
  if (json === undefined) throw fail('Parent shop sent an unreadable answer', gotReply(response, started, text, secrets, ', not JSON'));
  if (!response.ok || json?.ok === false) {
    const error = fail(`Parent shop: ${json?.error?.message ?? json?.error ?? `HTTP ${response.status}`}`.slice(0, 300), gotReply(response, started, text, secrets));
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
const itemValid = item => { const cost = usdCents(item); return Boolean(String(item?.product_id ?? '') && itemName(item) && Number.isFinite(cost) && cost > 0); };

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
// detail (optional) is filled with each plan's original in this shop's cents: product name -> [{ label, cost }].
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
    (detail[name] ??= []).push({ label, ...(rates ? { cost } : {}) });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Which supplier products a Load may add. Shared by both suppliers.
 * - by hand (mode 'chosen'): every product it was asked for; without a default margin they are kept off sale (products.awaiting_margin).
 * - 'known': none, only the products the shop already has are refreshed.
 * - 'auto' (automatic Load): only what the supplier did not offer before, and only once a default margin prices it. The first look just remembers.
 */
export async function loadGate(client, source, mode, refs) {
  const priced = Boolean(await defaultMargin(client));
  const seen = mode === 'known' ? new Set() : new Set((await client.query('SELECT ref FROM supplier_seen WHERE source=$1', [source])).rows.map(r => r.ref));
  const first = seen.size === 0;
  return { priced, mayAdd: ref => mode === 'chosen' || (mode === 'auto' && priced && !first && !seen.has(ref)),
    // While nothing prices a new product it is not remembered, so it is still added once the default margin exists.
    remember: () => (mode === 'known' || (mode === 'auto' && !priced && !first) || !refs.length ? null
      : client.query('INSERT INTO supplier_seen(source,ref) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING', [source, [...new Set(refs)]])) };
}

/**
 * Owner's rule (2026-12-25): a product the supplier no longer offers is hidden in this shop (active=false) by every Load, by hand
 * or automatic. It is never deleted, so its margins and every bot's own price stay; gone_at marks that the Load hid it, and the
 * Load shows it again when the supplier brings it back (syncCatalog). A product the admin shows again by hand stays shown.
 * offered: every product name in the supplier's answer. Guards against a broken answer: an empty list hides nothing, and so
 * does a list that would take away more than GONE_MAX products and more than half of what this shop loaded (held = how many).
 */
export const GONE_MAX = 5;
export async function hideGone(client, source, offered) {
  if (!offered.length) return { hidden: [], held: 0 };
  const have = (await client.query('SELECT id,name,source_ref,active,gone_at FROM products WHERE source=$1', [source])).rows;
  const names = new Set(offered), gone = have.filter(p => p.active && !p.gone_at && !names.has(p.source_ref));
  if (!gone.length) return { hidden: [], held: 0 };
  if (gone.length > GONE_MAX && gone.length * 2 > have.length) return { hidden: [], held: gone.length };
  // Still on sale at this moment: a product the admin hid meanwhile stays the admin's.
  const hid = await client.query('UPDATE products SET active=false,gone_at=now(),updated_at=now() WHERE id = ANY($1::uuid[]) AND active RETURNING name', [gone.map(p => p.id)]);
  return { hidden: hid.rows.map(p => p.name), held: 0 };
}

/**
 * What a Load left out, for the admin: `skipped` counts the plans, `skippedWhy` counts them by reason and `skippedPlans` names the
 * first of them. Reasons: 'no_price' (the supplier sent no price, or 0: it could only be sold at a loss), 'no_margin' (a new plan of a
 * product on sale while no default margin prices it) and 'incomplete' (the supplier's line has no id or no name).
 * `loadedText` in src/components/admin/load-box.tsx puts the same reasons into words.
 */
export function skipList() {
  const why = {}, plans = [];
  return { why, plans, get count() { return Object.values(why).reduce((a, b) => a + b, 0); },
    add(reason, name, label) { why[reason] = (why[reason] ?? 0) + 1; if (plans.length < 20) plans.push({ name: String(name || '(no name)').slice(0, 200), label: String(label || '').slice(0, 60), reason }); } };
}

/**
 * The product a supplier's line belongs to, found by the supplier's product name; null when the shop has none under that name.
 * Owner's report (2027-01-02): "a product loads, its plans do not". A plan is known by the supplier's own id for it and a product
 * by its name, so when the supplier renamed a product the Load made a new, empty product under the new name and the plans stayed
 * with the old one, which was then hidden as "no longer offered". The plan's old product is therefore looked at first:
 *  - the supplier no longer offers a product under the old name (a rename): the old product takes the new name and keeps its id,
 *    plans, margins and every bot's prices. An empty product a former Load left under the new name (or one this Load just made)
 *    gives its plans to it and is removed;
 *  - otherwise (the supplier moved one plan to another product it still offers) the plan itself moves, keeping its id and margins.
 * `offered`: every product name in the supplier's answer. `added`: the product ids this Load made. `renamed` collects { from, to }.
 */
async function productOf(client, name, ref, offered, { added, fresh, renamed, productState }) {
  const key = name.slice(0, 100);
  const find = async () => (await client.query("SELECT id,awaiting_margin,gone_at FROM products WHERE source='upstream' AND source_ref=$1 ORDER BY created_at,id LIMIT 1", [key])).rows[0];
  const product = await find();
  const holder = (await client.query(`SELECT pl.id AS plan_id,p.id,p.name,p.source_ref FROM product_plans pl JOIN products p ON p.id=pl.product_id
    WHERE p.source='upstream' AND pl.source_plan_id=$1 ORDER BY pl.created_at,pl.id LIMIT 1`, [ref])).rows[0];
  if (!holder || holder.id === product?.id) return product ?? null;
  const twinPlans = product ? Number((await client.query('SELECT count(*) AS n FROM product_plans WHERE product_id=$1', [product.id])).rows[0].n) : 0;
  if (!offered.has(holder.source_ref) && (!product || !twinPlans || added.has(product.id))) {
    if (product) {
      await client.query('UPDATE product_plans SET product_id=$2 WHERE product_id=$1', [product.id, holder.id]);
      // A margin set on the empty twin meanwhile is kept where the old product has none of its own.
      await client.query('UPDATE products o SET margins=t.margins FROM products t WHERE o.id=$1 AND t.id=$2 AND o.margins IS NULL AND t.margins IS NOT NULL', [holder.id, product.id]);
      await client.query('DELETE FROM products WHERE id=$1', [product.id]);
      if (added.delete(product.id)) { const at = fresh.lastIndexOf(name); if (at >= 0) fresh.splice(at, 1); }
      productState.delete(product.id);
    }
    // A name the admin typed over the supplier's stays; the supplier's own name follows the supplier.
    await client.query('UPDATE products SET source_ref=$2,name=CASE WHEN left(name,100)=source_ref THEN $3 ELSE name END,updated_at=now() WHERE id=$1', [holder.id, key, name]);
    renamed.push({ from: holder.name, to: name });
    return find();
  }
  if (product) await client.query('UPDATE product_plans SET product_id=$2 WHERE id=$1', [holder.plan_id, product.id]);
  return product ?? null;
}

// Pulls the parent catalog: one local product per product_name, one plan per parent product_id (duration). Only the supplier's price
// (cost_cents) is written here; the selling prices follow from the margins (repricePlans) and no margin is ever touched.
// only: the product names the admin chose; every other product is left exactly as it is. mode: see loadGate.
// A plan the supplier sends without a price, or at zero, is skipped: it could only be sold at a loss.
export async function syncCatalog(client, cfg, fetcher, { only = null, mode = 'chosen' } = {}) {
  if (!parentRatesReady(cfg)) throw new ApiError(409, PARENT_RATE_FIRST);
  const all = await catalogItems(cfg, fetcher);
  const wanted = only ? new Set([...only].map(name => String(name).trim().slice(0, 200))) : null;
  const items = wanted ? all.filter(item => wanted.has(itemName(item))) : all;
  let created = 0, updated = 0;
  const skip = skipList(), renamed = [];
  const fresh = [], back = [], productState = new Map(); // product id -> true while every plan seen is disabled
  const offered = new Set(all.map(item => itemName(item).slice(0, 100)).filter(Boolean));
  try {
    const gate = await loadGate(client, 'upstream', mode, all.filter(itemValid).map(item => itemName(item).slice(0, 100)));
    const added = new Set();
    for (const item of items) {
      const ref = String(item.product_id ?? '').slice(0, 100); const name = itemName(item);
      const cost = parentCostCents(item, cfg);
      if (!ref || !name) { skip.add('incomplete', name, item?.duration ?? ref); continue; }
      const label = neatDuration(String(item.duration ?? ref)).slice(0, 60) || ref;
      if (!Number.isFinite(cost) || cost <= 0) { skip.add('no_price', name, label); continue; }
      const off = isDisabled(item);
      let product = await productOf(client, name, ref, offered, { added, fresh, renamed, productState });
      if (!product && !gate.mayAdd(name.slice(0, 100))) continue;
      if (!product) {
        // Deleted before and loaded again: the same id and the margins it had (deleted-products.js).
        const { id, margins } = await productAgain(client, 'upstream', name.slice(0, 100));
        await client.query("INSERT INTO products(id,name,sku,badge,source,source_ref,active,awaiting_margin,price_cents,margins) VALUES ($1,$2,$3,'','upstream',$4,$5,$6,0,$7::jsonb)", [id, name, `up-${id}`.slice(0, 100), name.slice(0, 100), gate.priced, !gate.priced, margins]);
        product = { id, awaiting_margin: !gate.priced }; added.add(id); fresh.push(name);
      }
      // Hidden by hideGone and offered again: back on sale with the margins it had.
      if (product.gone_at) { if ((await client.query('UPDATE products SET active=true,gone_at=NULL,updated_at=now() WHERE id=$1 AND gone_at IS NOT NULL', [product.id])).rowCount) back.push(name); product.gone_at = null; }
      productState.set(product.id, (productState.get(product.id) ?? true) && off);
      const plan = (await client.query('SELECT pl.id,pl.product_id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 AND pl.source_plan_id=$2 ORDER BY pl.created_at,pl.id LIMIT 1', ['upstream', ref])).rows[0];
      if (plan) {
        // The plan follows its product (a product this Load just made for it, when the supplier split one off): never an empty product.
        await client.query('UPDATE product_plans SET product_id=$6,label=$2,cost_cents=$3,disabled=$4,needs_guild_id=$5 WHERE id=$1', [plan.id, label, cost, off, item.needs_guild_id === true, product.id]); updated++;
      }
      // A new plan of a product on sale needs a margin to be priced; repricePlans below replaces the cost it starts with.
      else if (!gate.priced && !product.awaiting_margin) skip.add('no_margin', name, label);
      else {
        const old = await planAgain(client, 'upstream', name.slice(0, 100), ref);
        await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,cost_cents,source_plan_id,disabled,needs_guild_id,margins) VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8::jsonb)', [old.id, product.id, label, cost, ref, off, item.needs_guild_id === true, old.margins]); created++;
      }
    }
    for (const [id, off] of productState) await client.query('UPDATE products SET disabled=$2 WHERE id=$1', [id, off]);
    const { hidden, held } = await hideGone(client, 'upstream', [...offered]);
    await gate.remember();
    await repricePlans(client, { source: 'upstream' });
    return { created, updated, skipped: skip.count, skippedWhy: skip.why, skippedPlans: skip.plans, renamed, total: items.length, fresh, waiting: gate.priced ? 0 : added.size, hidden, back, held };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Admin-only route: show the database reason so the owner can act on it.
    throw new ApiError(500, `Sync failed: ${error.code ?? ''} ${error.message ?? ''}`.trim().slice(0, 300));
  }
}

// Purchases must use placeOrder in orders.js so wallet reservations survive uncertain delivery.
