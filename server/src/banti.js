import { refusalKind, refusalMessage, refusalTexts, shownRefusal } from './refusals.js';
import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { marginFor, neatDuration } from './source-margins.js';
import { pickedPrices, rawPrices, sourcePrices } from './source-prices.js';
import { noteChange, previewRow, tierPrices, UNAVAILABLE } from './upstream.js';

// Bantibhaiya Shop: a second supplier beside the Parent Admin Shop. One local product per supplier product (PID), one plan per duration.
// Its API key and master key are stored server-side only and never returned to any client.
export const BANTI = 'bantibhaiya';
export const BANTI_DEFAULT_URL = 'https://bantibhaiya.to/api/reseller_v1.php';
const KEYS = ['banti_url', 'banti_api_key', 'banti_master_key', 'banti_credit_inr', 'banti_markup_pct', 'banti_markup_fixed', 'banti_markup_tiers', 'banti_duration_margins', 'banti_plan_margins', 'banti_price_pick', 'inr_per_usd'];
// Every price the supplier sends for a duration, with its unit.
export const BANTI_PRICES = [{ id: 'price_pro_credit', unit: 'credit' }, { id: 'price_pro_inr', unit: 'inr' }, { id: 'price_reseller', unit: 'inr' }, { id: 'price_user', unit: 'inr' }];
// The supplier asks for a browser-like caller.
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export async function bantiConfig(db) {
  const s = await readSettings(db, KEYS);
  return { pick: s.banti_price_pick ?? {}, url: s.banti_url || BANTI_DEFAULT_URL, apiKey: s.banti_api_key || '', masterKey: s.banti_master_key || '', creditInr: Number(s.banti_credit_inr ?? 0), inrPerUsd: Number(s.inr_per_usd ?? 0),
    pct: Number(s.banti_markup_pct ?? 0), fixed: Number(s.banti_markup_fixed ?? 0), tiers: s.banti_markup_tiers ?? {}, durationMargins: s.banti_duration_margins ?? {}, planMargins: s.banti_plan_margins ?? {} };
}
export async function saveBanti(db, input) {
  if (input.url !== undefined) await writeSetting(db, 'banti_url', input.url);
  if (input.apiKey) await writeSetting(db, 'banti_api_key', input.apiKey);
  if (input.masterKey) await writeSetting(db, 'banti_master_key', input.masterKey);
  if (input.creditInr !== undefined) await writeSetting(db, 'banti_credit_inr', input.creditInr);
  if (input.markupPct !== undefined) await writeSetting(db, 'banti_markup_pct', input.markupPct);
  if (input.markupFixed !== undefined) await writeSetting(db, 'banti_markup_fixed', input.markupFixed);
  if (input.markupTiers !== undefined) await writeSetting(db, 'banti_markup_tiers', input.markupTiers);
  if (input.durationMargins !== undefined) await writeSetting(db, 'banti_duration_margins', input.durationMargins);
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
  let response;
  try {
    response = await fetcher(cfg.url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-master-key': cfg.masterKey, Accept: 'application/json', 'User-Agent': AGENT },
      body: new URLSearchParams({ api_key: cfg.apiKey, ...fields }).toString(), redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  } catch { throw new ApiError(502, UNAVAILABLE, 'Bantibhaiya Shop could not be reached'); }
  let json; try { json = await response.json(); } catch { throw new ApiError(502, UNAVAILABLE, 'Bantibhaiya Shop sent an unreadable answer'); }
  if (!response.ok || json?.status !== 'success') {
    const error = new ApiError(502, UNAVAILABLE, `Bantibhaiya Shop: ${json?.msg ?? json?.message ?? json?.error ?? `HTTP ${response.status}`}`.slice(0, 300));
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
  .filter(d => d.label && Number.isFinite(d.credits) && d.credits >= 0 && d.credits <= 1000000);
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
    for (const d of itemPlans(item)) (detail[name] ??= []).push({ label: neatDuration(d.label), ...(rates ? { cost: bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd) } : {}), values: rawPrices(BANTI_PRICES, d.raw) });
    if (rates) for (const d of itemPlans(item)) {
      const plan = saved.get(`${itemRef(item)}\n${d.label}`), cost = bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd);
      noteChange(row, neatDuration(d.label), plan, cost);
    }
    byName.set(name, row);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Loads the supplier's price list. only: the product names the admin chose, every other product is left exactly as it is.
// knownOnly: refresh the products this shop already has and never add a new one.
// The margins are only read here, never written: a load brings the newest cost and keeps every saved margin.
export async function bantiSync(client, cfg, fetcher, { only = null, knownOnly = false } = {}) {
  ratesReady(cfg);
  const all = await priceList(cfg, fetcher);
  const wanted = only ? new Set([...only].map(name => String(name).trim().slice(0, 200))) : null;
  const items = wanted ? all.filter(item => wanted.has(itemName(item))) : all;
  let created = 0, updated = 0;
  try {
    for (const item of items) {
      const ref = itemRef(item), name = itemName(item), off = itemOff(item);
      let product = (await client.query('SELECT id FROM products WHERE source=$1 AND source_ref=$2', [BANTI, ref])).rows[0];
      if (!product && knownOnly) continue;
      if (!product) {
        const id = randomUUID();
        await client.query("INSERT INTO products(id,name,sku,badge,source,source_ref,active,price_cents) VALUES ($1,$2,$3,'',$4,$5,true,0)", [id, name, `bb-${id}`.slice(0, 100), BANTI, ref]);
        product = { id };
      }
      await client.query('UPDATE products SET disabled=$2 WHERE id=$1', [product.id, off]);
      for (const d of itemPlans(item)) {
        const cost = bantiCostCents(d.credits, cfg.creditInr, cfg.inrPerUsd);
        const plan = (await client.query('SELECT id FROM product_plans WHERE product_id=$1 AND source_plan_id=$2', [product.id, d.label])).rows[0];
        const sent = sourcePrices(BANTI_PRICES, d.raw, cfg), picked = pickedPrices(cfg.pick, sent, cost);
        const { price, reseller, pro } = tierPrices(cost, marginFor(cfg, d.label, plan?.id), picked);
        const extra = [JSON.stringify(sent), picked.bot, picked.botReseller];
        // The shown name is the tidy spelling ("7 DaYs" -> "7 Days"); source_plan_id keeps the supplier's own text, which a purchase sends back.
        // A plan still showing the supplier's raw text gets the tidy name too; a name the admin typed is never replaced.
        const label = neatDuration(d.label).slice(0, 60);
        if (plan) { await client.query('UPDATE product_plans SET cost_cents=$2,price_cents=$3,reseller_price_cents=COALESCE($4::bigint,reseller_price_cents),pro_price_cents=COALESCE($5::bigint,pro_price_cents),label=CASE WHEN label=source_plan_id THEN $6 ELSE label END,source_prices=$7::jsonb,bot_price_paise=$8,bot_reseller_price_paise=$9 WHERE id=$1', [plan.id, cost, price, reseller, pro, label, ...extra]); updated++; }
        else { await client.query('INSERT INTO product_plans(id,product_id,label,price_cents,cost_cents,source_plan_id,reseller_price_cents,pro_price_cents,source_prices,bot_price_paise,bot_reseller_price_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)', [randomUUID(), product.id, label, price, cost, d.label, reseller, pro, ...extra]); created++; }
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, `Load failed: ${error.code ?? ''} ${error.message ?? ''}`.trim().slice(0, 300));
  }
  return { created, updated, skipped: 0, total: items.length };
}

// Buys one key. Returns the key text, or throws: the caller keeps the order waiting for the admin, never refunds by itself.
export async function bantiBuy(cfg, { pid, duration }, fetcher) {
  const data = await bantiCall(cfg, { action: 'buy', product_id: pid, duration, quantity: '1' }, fetcher, 20000);
  const first = Array.isArray(data?.keys) ? data.keys[0] : data?.key;
  const key = typeof first === 'string' ? first : typeof first?.key === 'string' ? first.key : '';
  if (!key.trim()) throw new ApiError(502, UNAVAILABLE, 'Bantibhaiya Shop answered success without a key');
  return key.trim().slice(0, 2000);
}
