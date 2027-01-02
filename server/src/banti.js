import { refusalKind, refusalMessage, refusalTexts, shownRefusal } from './refusals.js';
import { ApiError } from './errors.js';
import { gotReply, noReply, readReply, tidyReply } from './supplier-reply.js';
import { readSettings, writeSetting } from './settings.js';
import { neatDuration } from './durations.js';
import { repricePlans } from './margins.js';
import { planAgain, productAgain } from './deleted-products.js';
import { loadGate, noteChange, previewRow, skipList, UNAVAILABLE } from './upstream.js';

// Bantibhaiya Shop: a second supplier beside the Parent Admin Shop. One local product per supplier product (PID), one plan per duration.
// Its API key and master key are stored server-side only and never returned to any client.
export const BANTI = 'bantibhaiya';
export const BANTI_DEFAULT_URL = 'https://bantibhaiya.to/api/reseller_v1.php';
const KEYS = ['banti_url', 'banti_api_key', 'banti_master_key', 'banti_credit_inr', 'inr_per_usd'];
// The supplier asks for a browser-like caller.
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export async function bantiConfig(db) {
  const s = await readSettings(db, KEYS);
  return { url: s.banti_url || BANTI_DEFAULT_URL, apiKey: s.banti_api_key || '', masterKey: s.banti_master_key || '', creditInr: Number(s.banti_credit_inr ?? 0), inrPerUsd: Number(s.inr_per_usd ?? 0) };
}
export async function saveBanti(db, input) {
  if (input.url !== undefined) await writeSetting(db, 'banti_url', input.url);
  if (input.apiKey) await writeSetting(db, 'banti_api_key', input.apiKey);
  if (input.masterKey) await writeSetting(db, 'banti_master_key', input.masterKey);
  if (input.creditInr !== undefined) await writeSetting(db, 'banti_credit_inr', input.creditInr);
}
export const bantiConnected = cfg => Boolean(cfg.url && cfg.apiKey && cfg.masterKey);

// Owner's rule: the supplier prices in credits. Cost in this shop's dollars = credits x the admin's "₹ per credit" / the shop's "₹ for $1".
// Example: 2 credits x ₹15 = ₹30; at ₹25 per $1 that is $1.20. Both rates are the admin's settings, never fixed in code.
export const bantiCostCents = (credits, creditInr, inrPerUsd) => Math.round(Number(credits) * creditInr / inrPerUsd * 100);
function ratesReady(cfg) {
  if (!(cfg.creditInr > 0)) throw new ApiError(409, 'Set "₹ per credit" on the Bantibhaiya Shop card first');
  if (!(cfg.inrPerUsd > 0)) throw new ApiError(409, 'Set "₹ for $1 of balance (users)" in Settings first: the credit price is turned into dollars with it');
}

// Sellers, API users and bot customers get UNAVAILABLE; only the main admin sees the supplier's own words.
export async function bantiCall(cfg, fields, fetcher = fetch, timeout = 30000) {
  if (!bantiConnected(cfg)) throw new ApiError(409, UNAVAILABLE, 'Bantibhaiya Shop is not connected: add its API key and master key in Sources');
  let response; const started = Date.now(), secrets = [cfg.apiKey, cfg.masterKey];
  const fail = (detail, reply) => Object.assign(new ApiError(502, UNAVAILABLE, detail), { reply });   // see supplier-reply.js
  try {
    response = await fetcher(cfg.url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-master-key': cfg.masterKey, Accept: 'application/json', 'User-Agent': AGENT },
      body: new URLSearchParams({ api_key: cfg.apiKey, ...fields }).toString(), redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  } catch (error) { throw fail('Bantibhaiya Shop could not be reached', noReply(error, started)); }
  const { json, text } = await readReply(response);
  if (json === undefined) throw fail('Bantibhaiya Shop sent an unreadable answer', gotReply(response, started, text, secrets, ', not JSON'));
  if (!response.ok || json?.status !== 'success') {
    const error = fail(`Bantibhaiya Shop: ${json?.msg ?? json?.message ?? json?.error ?? `HTTP ${response.status}`}`.slice(0, 300), gotReply(response, started, text, secrets));
    const kind = refusalKind(refusalTexts(json));   // see refusals.js
    if (response.status < 500 || kind === 'unavailable') error.refusal = kind;
    error.said = shownRefusal(kind, refusalMessage(json));
    throw error;
  }
  return json;
}

const itemName = item => String(item?.name ?? '').trim().slice(0, 200);
const itemRef = item => String(item?.product_id ?? '').trim().slice(0, 100);
const itemOff = item => String(item?.status ?? 'active').toLowerCase() !== 'active' || Number(item?.maintenance) > 0 || item?.maintenance === true;
// One plan per duration that has a name and a credit price.
const itemPlans = item => (Array.isArray(item?.durations) ? item.durations : [])
  .map(d => ({ label: String(d?.duration ?? '').trim().slice(0, 60), credits: Number(d?.price_pro_credit), raw: d }))
  .filter(d => d.label && Number.isFinite(d.credits) && d.credits > 0 && d.credits <= 1000000);
const priceList = async (cfg, fetcher) => { const data = await bantiCall(cfg, { action: 'price_list' }, fetcher); return (Array.isArray(data?.products) ? data.products : []).filter(item => itemRef(item) && itemName(item) && itemPlans(item).length); };

// What the supplier offers, one line per product name, for the admin to choose what to load. `loaded` marks a product already in this shop.
export async function bantiPreview(db, cfg, fetcher, detail = {}) {
  const items = await priceList(cfg, fetcher);
  const have = new Set((await db.query('SELECT source_ref FROM products WHERE source=$1', [BANTI])).rows.map(r => r.source_ref));
  const saved = new Map((await db.query('SELECT p.source_ref,pl.id,pl.source_plan_id,pl.cost_cents,pl.price_cents FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1', [BANTI])).rows.map(r => [`${r.source_ref}\n${r.source_plan_id}`, r]));
  // Without both rupee rates a cost cannot be worked out, so nothing is compared.
  const rates = cfg.creditInr > 0 && cfg.inrPerUsd > 0;
  const byName = new Map();
  for (const item of items) {
    const name = itemName(item), row = byName.get(name) ?? previewRow(name, false);
    row.plans += itemPlans(item).length; row.loaded = row.loaded || have.has(itemRef(item)); row.off = row.off && itemOff(item);
    for (const d of itemPlans(item)) (detail[name] ??= []).push({ label: neatDuration(d.label), ...(rates ? { cost: bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd) } : {}) });
    if (rates) for (const d of itemPlans(item)) {
      const plan = saved.get(`${itemRef(item)}\n${d.label}`), cost = bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd);
      noteChange(row, neatDuration(d.label), plan, cost);
    }
    byName.set(name, row);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Loads the supplier's price list. only: the product names the admin chose, every other product is left exactly as it is. mode: see loadGate (upstream.js).
// Only the supplier's price is written; the selling prices follow from the margins, and a Load never changes a margin.
export async function bantiSync(client, cfg, fetcher, { only = null, mode = 'chosen' } = {}) {
  ratesReady(cfg);
  const all = await priceList(cfg, fetcher);
  const wanted = only ? new Set([...only].map(name => String(name).trim().slice(0, 200))) : null;
  const items = wanted ? all.filter(item => wanted.has(itemName(item))) : all;
  let created = 0, updated = 0, waiting = 0;
  const skip = skipList(), fresh = [];
  try {
    const gate = await loadGate(client, BANTI, mode, all.map(itemRef));
    for (const item of items) {
      const ref = itemRef(item), name = itemName(item), off = itemOff(item);
      let product = (await client.query('SELECT id,awaiting_margin FROM products WHERE source=$1 AND source_ref=$2', [BANTI, ref])).rows[0];
      if (!product && !gate.mayAdd(ref)) continue;
      // Never a product without a plan: one whose every plan comes out at no cost is not made at all, only reported.
      if (!product && !itemPlans(item).some(d => bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd) > 0)) { for (const d of itemPlans(item)) skip.add('no_price', name, neatDuration(d.label)); continue; }
      if (!product) {
        // Deleted before and loaded again: the same id and the margins it had (deleted-products.js).
        const { id, margins } = await productAgain(client, BANTI, ref);
        await client.query("INSERT INTO products(id,name,sku,badge,source,source_ref,active,awaiting_margin,price_cents,margins) VALUES ($1,$2,$3,'',$4,$5,$6,$7,0,$8::jsonb)", [id, name, `bb-${id}`.slice(0, 100), BANTI, ref, gate.priced, !gate.priced, margins]);
        product = { id, awaiting_margin: !gate.priced }; fresh.push(name); if (!gate.priced) waiting++;
      }
      await client.query('UPDATE products SET disabled=$2 WHERE id=$1', [product.id, off]);
      for (const d of itemPlans(item)) {
        const cost = bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd);
        if (!(cost > 0)) { skip.add('no_price', name, neatDuration(d.label)); continue; }
        const plan = (await client.query('SELECT id FROM product_plans WHERE product_id=$1 AND source_plan_id=$2', [product.id, d.label])).rows[0];
        // The shown name is the tidy spelling ("7 DaYs" -> "7 Days"); source_plan_id keeps the supplier's own text, which a purchase sends back.
        // A plan still showing the supplier's raw text gets the tidy name too; a name the admin typed is never replaced.
        const label = neatDuration(d.label).slice(0, 60);
        if (plan) { await client.query('UPDATE product_plans SET cost_cents=$2,label=CASE WHEN label=source_plan_id THEN $3 ELSE label END WHERE id=$1', [plan.id, cost, label]); updated++; }
        else if (!gate.priced && !product.awaiting_margin) skip.add('no_margin', name, label);
        else {
          const old = await planAgain(client, BANTI, ref, d.label);
          await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,cost_cents,source_plan_id,margins) VALUES ($1,$2,$3,$4,$4,$5,$6::jsonb)', [old.id, product.id, label, cost, d.label, old.margins]); created++;
        }
      }
    }
    await gate.remember();
    await repricePlans(client, { source: BANTI });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, `Load failed: ${error.code ?? ''} ${error.message ?? ''}`.trim().slice(0, 300));
  }
  return { created, updated, skipped: skip.count, skippedWhy: skip.why, skippedPlans: skip.plans, total: items.length, fresh, waiting };
}

// Buys one key. Returns the key text, or throws: the caller keeps the order waiting for the admin, never refunds by itself.
export async function bantiBuy(cfg, { pid, duration }, fetcher) {
  const data = await bantiCall(cfg, { action: 'buy', product_id: pid, duration, quantity: '1' }, fetcher, 20000);
  const first = Array.isArray(data?.keys) ? data.keys[0] : data?.key;
  const key = typeof first === 'string' ? first : typeof first?.key === 'string' ? first.key : '';
  if (!key.trim()) throw Object.assign(new ApiError(502, UNAVAILABLE, 'Bantibhaiya Shop answered success without a key'),
    { reply: tidyReply(`Answered success, but no key was in it: ${JSON.stringify(data)}`, [cfg.apiKey, cfg.masterKey]) });
  return key.trim().slice(0, 2000);
}
