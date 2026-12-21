import { transaction } from './db/pool.js';
import { syncCatalog, upstreamConfig } from './upstream.js';
import { BANTI, bantiConfig, bantiConnected, bantiSync } from './banti.js';
import { reapplyActivePreset } from './master-presets.js';
import { keepExceptions } from './price-exceptions.js';
import { NOTICE, systemNotice } from './notices.js';
import { publicSettings, readSettings } from './settings.js';
import { costRupees, logEvent, shopCatalog, toPaise } from './routes/bot-shop.js';
import { directOn, loadDirect } from './bot/direct.js';

// Automatic Load (owner's rules, 2026-12-21). Every AUTO_LOAD_MINUTES:
//  1. the shop refreshes, from each connected supplier, only the products the admin already loaded (never adds one),
//     and prices them exactly as a Load by hand does: the saved "Supplier prices" choice (source-prices.js) decides which
//     supplier price becomes each selling price and bot default, the margin where nothing is chosen;
//     except the plans in the admin's exception list (price-exceptions.js), which are neither updated nor told about;
//     a supplier original that went up or down is told to the main admin;
//  2. a hosted bot's own prices are NEVER changed by the round. For the plans a bot already sells, its owner is told when the
//     price they pay (by their own role: user, reseller or pro reseller) went up or down, with a warning where the bot now
//     sells below it, and is told about a product that is new in the shop (only announced, never put on sale by itself).
// A problem with one supplier or one bot is logged and never stops the others.
export const AUTO_LOAD_MINUTES = 30;

const usd = cents => `$${(Number(cents) / 100).toFixed(2)}`;
const inr = paise => `₹${(Number(paise) / 100).toFixed(2)}`;
/** One line per changed plan: ▲ went up, ▼ went down. */
export const changeLines = (changes, money) => changes.map(c => `${c.to > c.from ? '▲' : '▼'} ${c.name} · ${c.label}: ${money(c.from)} → ${money(c.to)}`);
/** As many whole lines as fit a notification, then how many were left out. */
export function fitBody(head, lines, max = NOTICE.bodyMax) {
  let body = head, used = 0;
  for (const line of lines) {
    const rest = lines.length - used - 1, tail = rest ? `\n…and ${rest} more` : '';
    if (body.length + 1 + line.length + tail.length > max - 20) break;
    body += `\n${line}`; used++;
  }
  return used < lines.length ? `${body}\n…and ${lines.length - used} more` : body;
}
const SUPPLIERS = [
  { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: cfg => Boolean(cfg.url && cfg.token), sync: syncCatalog },
  { source: BANTI, name: 'Bantibhaiya Shop', lock: 'banti-settings', config: bantiConfig, ready: bantiConnected, sync: bantiSync },
];
const costs = async (db, source) => new Map((await db.query(`SELECT pl.id,p.name,pl.label,pl.cost_cents FROM product_plans pl JOIN products p ON p.id=pl.product_id
  WHERE p.source=$1 ORDER BY p.name,pl.label`, [source])).rows.map(r => [r.id, r]));

/** Refreshes one supplier's already loaded products. Returns the changed plans, or null when the supplier is not connected. */
export async function refreshSupplier(pool, fetcher, supplier) {
  return transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [supplier.lock]);
    const cfg = await supplier.config(client);
    if (!supplier.ready(cfg)) return null;
    const before = await costs(client, supplier.source);
    if (!before.size) return [];
    // Plans in the admin's exception list come out exactly as they went in: not updated, so not told about below either.
    await keepExceptions(client, supplier.source, async () => {
      await supplier.sync(client, cfg, fetcher, { knownOnly: true });
      await reapplyActivePreset(client, supplier.source);   // the active master preset keeps its prices, as after a Load by hand
    });
    const changes = [];
    for (const [id, now] of await costs(client, supplier.source)) {
      const old = before.get(id);
      if (!old || old.cost_cents === null || now.cost_cents === null) continue;
      const from = Number(old.cost_cents), to = Number(now.cost_cents);
      if (from !== to) changes.push({ name: now.name, label: now.label, from, to });
    }
    if (changes.length) await systemNotice(client, { title: `Price update: ${supplier.name}`,
      body: fitBody(`${changes.length} plan price(s) changed at the supplier. Your shop prices were updated by your saved supplier price choice and margins.`, changeLines(changes, usd)) });
    return changes;
  });
}

/** One bot: tells its owner which plans it sells now cost them more or less (its prices stay as they are), and finds products that are new in its shop. */
export async function refreshBot(pool, fetcher, bot, settings) {
  const direct = directOn(bot);
  // Same rule as Load by hand: products come only from an API whose key is set.
  if (!direct && !String(bot.settings?.store_api_key ?? '').trim()) return { changes: [], fresh: [] };
  if (direct) await loadDirect(pool, fetcher, bot);
  const catalog = (await shopCatalog(pool, bot)).filter(p => !p.own);
  return transaction(pool, async client => {
    const prices = new Map((await client.query('SELECT plan_id,price_paise,reseller_price_paise,loaded_cost_paise,told_cost_paise FROM bot_plan_prices WHERE bot_id=$1 FOR UPDATE', [bot.id])).rows.map(r => [r.plan_id, r]));
    const changes = [], lines = [];
    for (const p of catalog) for (const pl of p.plans) {
      const set = prices.get(pl.id);
      if (!set || !(Number(set.price_paise) > 0)) continue;   // only what this bot already sells
      const cost = toPaise(costRupees(pl.cost_cents, settings.inr_per_usd));
      if (!(cost > 0)) continue;
      // No original saved yet (a price typed by hand, never loaded): remember it now, there is nothing to compare.
      if (!(Number(set.loaded_cost_paise ?? 0) > 0)) { await client.query('UPDATE bot_plan_prices SET loaded_cost_paise=$3 WHERE bot_id=$1 AND plan_id=$2', [bot.id, pl.id, cost]); continue; }
      const was = Number(set.told_cost_paise ?? set.loaded_cost_paise);
      if (cost === was) continue;
      // Only what was told is remembered: the bot's prices and its loaded original stay, so its price list still shows the move.
      await client.query('UPDATE bot_plan_prices SET told_cost_paise=$3 WHERE bot_id=$1 AND plan_id=$2', [bot.id, pl.id, cost]);
      const change = { name: p.name, label: pl.label, from: was, to: cost };
      changes.push(change);
      const low = [set.price_paise, set.reseller_price_paise].map(Number).filter(v => v > 0 && v < cost);
      lines.push(`${changeLines([change], inr)[0]}${low.length ? ` ⚠ you sell at ${inr(Math.min(...low))}, below your cost` : ''}`);
    }
    // New in the shop: only announced. The first look at a bot just remembers what is there.
    const seen = new Set((await client.query('SELECT product_id FROM bot_seen_products WHERE bot_id=$1', [bot.id])).rows.map(r => r.product_id));
    const unseen = catalog.filter(p => !seen.has(p.id));
    for (const p of unseen) await client.query('INSERT INTO bot_seen_products(bot_id,product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [bot.id, p.id]);
    const fresh = seen.size ? unseen.filter(p => !p.disabled).map(p => p.name) : [];
    if (changes.length) {
      await systemNotice(client, { userId: bot.user_id, title: `Price update: ${bot.name}`.slice(0, NOTICE.titleMax),
        body: fitBody(`The price you pay changed for ${changes.length} plan(s) your bot sells. Your bot's prices were NOT changed: open your bot and set them yourself.`, lines) });
      await logEvent(client, bot.id, `Automatic load: ${changes.length} plan cost(s) changed, bot prices kept`);
    }
    if (fresh.length) await systemNotice(client, { userId: bot.user_id, title: `New products: ${bot.name}`.slice(0, NOTICE.titleMax),
      body: fitBody(`${fresh.length} new product(s) in the shop. Open Load products in your bot to put them on sale.`, fresh.map(name => `• ${name}`)) });
    return { changes, fresh };
  });
}

/** The whole round. Returns a short line of what happened (kept in auto_load_state for the admin). */
export async function runAutoLoad(pool, fetcher = fetch) {
  let moved = 0, failed = 0, bots = 0;
  for (const supplier of SUPPLIERS) {
    try { moved += (await refreshSupplier(pool, fetcher, supplier))?.length ?? 0; }
    catch (error) { failed++; console.warn(`Automatic load: ${supplier.name} failed:`, error?.detail ?? error?.message ?? error); }
  }
  const settings = await publicSettings(pool);
  for (const bot of (await pool.query('SELECT * FROM hosted_bots WHERE expires_at>now() ORDER BY created_at,id')).rows) {
    try { const r = await refreshBot(pool, fetcher, bot, settings); if (r.changes.length || r.fresh.length) bots++; }
    catch (error) { failed++; console.warn(`Automatic load: bot ${bot.id} failed:`, error?.message ?? error); }
  }
  return `${moved} supplier price(s) changed, ${bots} bot(s) told, ${failed} problem(s)`;
}

/** Called often by the server's timer; does the round only when AUTO_LOAD_MINUTES passed since the last one, on one server copy,
 *  and never while the admin has switched the automatic Load off. */
export async function autoLoadTick(pool, fetcher = fetch) {
  // The admin's switch (settings.auto_load_on): while it is off no round is claimed, so turning it on runs one within a minute.
  if ((await readSettings(pool, ['auto_load_on'])).auto_load_on === false) return null;
  const claimed = await pool.query('UPDATE auto_load_state SET last_run=now() WHERE last_run IS NULL OR last_run <= now() - make_interval(mins => $1) RETURNING only_row', [AUTO_LOAD_MINUTES]);
  if (!claimed.rowCount) return null;
  const note = await runAutoLoad(pool, fetcher);
  await pool.query('UPDATE auto_load_state SET last_note=$1', [note.slice(0, 300)]);
  return note;
}
