import { transaction } from './db/pool.js';
import { syncCatalog, upstreamConfig } from './upstream.js';
import { BANTI, bantiConfig, bantiConnected, bantiSync } from './banti.js';
import { NOTICE, systemNotice } from './notices.js';
import { publicSettings, readSettings } from './settings.js';
import { costRupees, logEvent, setDefaultPrices, settleStock, shopCatalog, toPaise } from './routes/bot-shop.js';
import { directOn, loadDirect } from './bot/direct.js';
import { syncPrices } from './bot/plan-margins.js';
import { KEY_PROBLEMS, shopPayer } from './bot/shop-key.js';

// Automatic Load (owner's rules, 2026-12-21). Every AUTO_LOAD_MINUTES:
//  1. from each connected supplier the shop takes the newest price of every product it has, and every selling price follows by its
//     margin (margins.js). No margin is ever changed. A product the supplier did not offer before is added and put on sale at the
//     default margin (owner's rule 2026-12-25); one the admin deleted or never chose is not brought back (loadGate in upstream.js).
//     A product the Parent Shop no longer offers is hidden in the shop, margins kept, and shown again when it returns (hideGone in
//     upstream.js; owner's rule 2026-12-25).
//     The main admin is told which supplier prices moved and which products were added, hidden or shown again;
//  2. a hosted bot's prices follow its owner's cost by the owner's own margins (bot/plan-margins.js, owner's rule 2026-12-25); the
//     margins are never changed by the round. For the plans a bot already sells, its owner is told when the price they pay (by their
//     own role: user, reseller or pro reseller) went up or down, and a product that is new in the shop is added to the bot hidden and marked new, with the admin's
//     default price where one is set (never shown to customers by itself).
//     A new plan of a product the bot already sells shows in the bot at once, at the admin's default price (owner's rule 2027-01-02).
// A problem with one supplier or one bot is logged and never stops the others.
export const AUTO_LOAD_MINUTES = 15;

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

/** Refreshes one supplier. Returns { changes, fresh }: the plans whose supplier price moved and the products added; null when the supplier is not connected. */
export async function refreshSupplier(pool, fetcher, supplier) {
  return transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [supplier.lock]);
    const cfg = await supplier.config(client);
    if (!supplier.ready(cfg)) return null;
    const before = await costs(client, supplier.source);
    // Nothing was ever loaded from this supplier: the admin starts it with a Load by hand.
    if (!before.size) return { changes: [], fresh: [] };
    const { fresh, hidden = [], back = [], held = 0 } = await supplier.sync(client, cfg, fetcher, { mode: 'auto' });
    const changes = [];
    for (const [id, now] of await costs(client, supplier.source)) {
      const old = before.get(id);
      if (!old || old.cost_cents === null || now.cost_cents === null) continue;
      const from = Number(old.cost_cents), to = Number(now.cost_cents);
      if (from !== to) changes.push({ name: now.name, label: now.label, from, to });
    }
    if (changes.length) await systemNotice(client, { title: `Price update: ${supplier.name}`,
      body: fitBody(`${changes.length} plan price(s) changed at the supplier. Your selling prices moved with them; your margins stayed the same.`, changeLines(changes, usd)) });
    if (fresh.length) await systemNotice(client, { title: `New products: ${supplier.name}`,
      body: fitBody(`${fresh.length} new product(s) added and put on sale at your default margin.`, fresh.map(name => `• ${name}`)) });
    if (hidden.length) await systemNotice(client, { title: `Products hidden: ${supplier.name}`,
      body: fitBody(`${hidden.length} product(s) are no longer at the supplier and were hidden in your shop. Their margins are kept.`, hidden.map(name => `• ${name}`)) });
    if (back.length) await systemNotice(client, { title: `Products back: ${supplier.name}`,
      body: fitBody(`${back.length} product(s) are at the supplier again and are back on sale with the same margins.`, back.map(name => `• ${name}`)) });
    if (held) console.warn(`auto-load: ${held} ${supplier.name} products are missing at the supplier; too many at once, nothing hidden`);
    return { changes, fresh, ...(hidden.length ? { hidden } : {}), ...(back.length ? { back } : {}) };
  });
}

/** One bot: its prices follow its owner's cost by their margins, the owner is told which plans now cost them more or less, and products new in its shop are found. */
export async function refreshBot(pool, fetcher, bot, settings) {
  const direct = directOn(bot);
  // Same rule as Load by hand: products come only from an API whose key is set.
  if (!direct && !String(bot.settings?.store_api_key ?? '').trim()) return { changes: [], fresh: [] };
  // The key stopped working: nothing is read or sold with it, and the bot owner is told once.
  const { problem } = await shopPayer(pool, bot);
  if (problem !== (bot.key_problem_told ?? '')) await transaction(pool, async client => {
    await client.query('UPDATE hosted_bots SET key_problem_told=$2 WHERE id=$1', [bot.id, problem]);
    if (problem) await systemNotice(client, { userId: bot.user_id, title: `API key problem: ${bot.name}`.slice(0, NOTICE.titleMax), body: `${KEY_PROBLEMS[problem]} Until then your bot does not sell the shop's products.` });
  });
  if (problem) return { changes: [], fresh: [] };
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
      // Only what was told is remembered: the loaded original stays, so the bot's price list still shows the move.
      await client.query('UPDATE bot_plan_prices SET told_cost_paise=$3 WHERE bot_id=$1 AND plan_id=$2', [bot.id, pl.id, cost]);
      const change = { name: p.name, label: pl.label, from: was, to: cost };
      changes.push(change);
      lines.push(changeLines([change], inr)[0]);
    }
    // Bot prices by margin (owner's rule 2026-12-25): a price follows its owner's cost up, the saved margins and minimums stay;
    // a lower cost never lowers a price (owner's rule 2026-12-31, plan-margins.js).
    await syncPrices(client, bot.id, catalog.flatMap(p => p.plans.map(pl => [pl.id, toPaise(costRupees(pl.cost_cents, settings.inr_per_usd))])));
    // New in the shop (owner's rule 2026-12-26): the product goes into the bot hidden and marked new; its owner sets the margins and
    // shows it. Nothing is put on sale by itself. The first look at a bot just remembers what is there; a product the bot already sells is left alone.
    const seen = new Set((await client.query('SELECT product_id FROM bot_seen_products WHERE bot_id=$1', [bot.id])).rows.map(r => r.product_id));
    const unseen = catalog.filter(p => !seen.has(p.id));
    for (const p of unseen) await client.query('INSERT INTO bot_seen_products(bot_id,product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [bot.id, p.id]);
    const added = seen.size ? unseen.filter(p => !p.plans.some(pl => !pl.own && Number(prices.get(pl.id)?.price_paise) > 0)) : [];
    for (const p of added) await client.query(`INSERT INTO bot_products(bot_id,product_id,hidden,is_new) VALUES ($1,$2,true,true)
      ON CONFLICT(bot_id,product_id) DO UPDATE SET hidden=true,is_new=true`, [bot.id, p.id]);
    // Its first load: the admin's default price where one is set, none otherwise. It stays hidden, so nothing is sold yet.
    if (added.length) await setDefaultPrices(client, bot, added.flatMap(p => p.plans.filter(pl => !pl.own)), settings.inr_per_usd, { onlyDefaults: true });
    const fresh = added.map(p => p.name);
    // A new plan of a product this bot already sells (owner's rule 2027-01-02): it shows in the bot at once, at the admin's default bot
    // price, never below what the bot owner pays. Where the admin set no default it gets no price, as on a Load by hand. Only a plan the
    // bot has no saved row for counts, so a price its owner removed stays removed. The first look at a bot just remembers what is there.
    const seenPlans = new Set((await client.query('SELECT plan_id FROM bot_seen_plans WHERE bot_id=$1', [bot.id])).rows.map(r => r.plan_id));
    const shopPlans = catalog.flatMap(p => p.plans.filter(pl => !pl.own).map(pl => ({ p, pl })));
    const unseenPlans = shopPlans.filter(x => !seenPlans.has(x.pl.id));
    if (unseenPlans.length) await client.query('INSERT INTO bot_seen_plans(bot_id,plan_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING', [bot.id, unseenPlans.map(x => x.pl.id)]);
    const sells = p => p.plans.some(pl => Number(prices.get(pl.id)?.price_paise) > 0);
    const newPlans = seenPlans.size ? unseenPlans.filter(x => !prices.has(x.pl.id) && sells(x.p)) : [];
    let shownPlans = [];
    if (newPlans.length) {
      await setDefaultPrices(client, bot, newPlans.map(x => x.pl), settings.inr_per_usd, { onlyDefaults: true });
      const priced = new Set((await client.query('SELECT plan_id FROM bot_plan_prices WHERE bot_id=$1 AND price_paise>0 AND plan_id = ANY($2::uuid[])', [bot.id, newPlans.map(x => x.pl.id)])).rows.map(r => r.plan_id));
      shownPlans = newPlans.filter(x => priced.has(x.pl.id)).map(x => `${x.p.name} · ${x.pl.label}`);
    }
    if (shownPlans.length) {
      await systemNotice(client, { userId: bot.user_id, title: `New plans: ${bot.name}`.slice(0, NOTICE.titleMax),
        body: fitBody(`${shownPlans.length} new plan(s) of products your bot sells are now on sale in it at the default price. Open Products to set your own margin.`, shownPlans.map(line => `• ${line}`)) });
      await logEvent(client, bot.id, `Automatic load: ${shownPlans.length} new plan(s) put on sale at the default price`);
    }
    if (changes.length) {
      await systemNotice(client, { userId: bot.user_id, title: `Price update: ${bot.name}`.slice(0, NOTICE.titleMax),
        body: fitBody(`The price you pay changed for ${changes.length} plan(s) your bot sells. A higher cost raised your bot's prices by the same amount; a lower cost left them as they were, so you earn more.`, lines) });
      await logEvent(client, bot.id, `Automatic load: ${changes.length} plan cost(s) changed, bot prices moved with them`);
    }
    if (fresh.length) await systemNotice(client, { userId: bot.user_id, title: `New products: ${bot.name}`.slice(0, NOTICE.titleMax),
      body: fitBody(`${fresh.length} new product(s) from the shop were added to your bot, hidden and marked New. Open Products, check your margins and tap Hidden to show them.`, fresh.map(name => `• ${name}`)) });
    return { changes, fresh, ...(shownPlans.length ? { newPlans: shownPlans } : {}) };
  });
}

/** The whole round. Returns a short line of what happened (kept in auto_load_state for the admin). */
export async function runAutoLoad(pool, fetcher = fetch) {
  let moved = 0, added = 0, failed = 0, bots = 0;
  for (const supplier of SUPPLIERS) {
    try { const r = await refreshSupplier(pool, fetcher, supplier); moved += r?.changes.length ?? 0; added += r?.fresh.length ?? 0; }
    catch (error) { failed++; console.warn(`Automatic load: ${supplier.name} failed:`, error?.detail ?? error?.message ?? error); }
  }
  const settings = await publicSettings(pool);
  for (const bot of (await pool.query('SELECT * FROM hosted_bots WHERE expires_at>now() ORDER BY created_at,id')).rows) {
    try { const r = await refreshBot(pool, fetcher, bot, settings); if (r.changes.length || r.fresh.length || r.newPlans?.length) bots++; }
    catch (error) { failed++; console.warn(`Automatic load: bot ${bot.id} failed:`, error?.message ?? error); }
    // Keys whose plan came back under a new id join it by themselves (bot/kept-stock.js), for every bot, with or without an API key.
    try { await settleStock(pool, bot); }
    catch (error) { failed++; console.warn(`Automatic load: saved keys of bot ${bot.id} failed:`, error?.message ?? error); }
  }
  return `${moved} supplier price(s) changed, ${added} product(s) added, ${bots} bot(s) told, ${failed} problem(s)`;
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
