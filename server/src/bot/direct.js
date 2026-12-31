// A hosted bot the shop admin switched to the real admin shop's API. Its owner pastes their own real-shop token in Manage My Shop;
// the bot then lists the real shop's products at the real shop's price and orders with that token. This shop adds no margin and
// the owner's wallet here is never touched: the real shop charges the token's own account.
import { randomUUID } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { refusalKind, refusalMessage, refusalTexts } from '../refusals.js';
import { isDisabled, UPSTREAM_TIMEOUT_MS, upstreamConfig, usdCents } from '../upstream.js';

// The real shop's default user / reseller price is in rupees; kept in paise, 0 when it sent none (or something unreadable).
export const rupeePaise = value => { const n = Number(value); return value !== null && value !== undefined && value !== '' && Number.isFinite(n) && n > 0 && n <= 10000000 ? Math.round(n * 100) : 0; };
export const DIRECT_KEY = 'real_api_key';
/** True when the admin allowed it for this bot AND the owner saved a token. */
export const directOn = bot => Boolean(bot?.direct_api && bot.settings?.[DIRECT_KEY]);
/** The real shop's address comes from this shop's own connection; only the token is the bot owner's. */
export async function directConfig(db, bot) {
  return { url: (await upstreamConfig(db)).url, token: String(bot.settings?.[DIRECT_KEY] ?? '') };
}

/**
 * One call to the real shop with the bot owner's token. Three outcomes, kept apart because money depends on them:
 *  { data }               the real shop answered yes;
 *  { refused, message, kind }   the real shop clearly said no (4xx, or ok: false); kind is 'stock', 'balance' or 'unavailable' when it said out of stock,
 *                         insufficient balance or key service temporarily unavailable (refusals.js), else ''. `unsent: true` when nothing was sent at all;
 *  throws                 no clear answer (unreachable, timeout, 5xx, unreadable): the order may or may not exist there.
 */
export async function directCall(cfg, method, path, body, fetcher = fetch) {
  if (!cfg.url || !cfg.token) return { refused: true, unsent: true, kind: '', message: 'The real admin shop API is not connected' };
  const response = await fetcher(`${cfg.url}${path}`, { method, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  if (response.status < 200 || (response.status >= 300 && response.status < 400)) throw new Error(`real shop HTTP ${response.status}`);
  const failed = response.status >= 500;
  const json = failed ? await response.json().catch(() => null) : await response.json();
  const kind = json && typeof json === 'object' ? refusalKind(refusalTexts(json)) : '';
  // A 5xx is no clear answer, except the real shop's own "Key service is temporarily unavailable" (refusals.js): no key was made.
  if (failed && kind !== 'unavailable') { const error = new Error(`real shop HTTP ${response.status}`); error.said = json && typeof json === 'object' ? refusalMessage(json) : ''; throw error; }
  if (!json || typeof json !== 'object') throw new Error('real shop sent an unreadable answer');
  if (response.status >= 400 || json.ok === false) return { refused: true, kind, message: String(json?.error?.message ?? json?.error ?? json?.message ?? `HTTP ${response.status}`).slice(0, 200) };
  return { data: json.data ?? json };
}

/** The real shop's catalogue saved for this bot, in the same shape as the seller's own catalogue. cost_cents is the real shop's price. */
export async function directCatalog(pool, botId) {
  const products = await pool.query('SELECT id,name,disabled FROM bot_direct_products WHERE bot_id=$1 ORDER BY name,id', [botId]);
  const plans = await pool.query('SELECT * FROM bot_direct_plans WHERE bot_id=$1 ORDER BY position,id', [botId]);
  // gone: the real shop no longer lists any plan of it (kept-stock.js).
  const gone = id => { const mine = plans.rows.filter(pl => pl.product_id === id); return mine.length > 0 && mine.every(pl => pl.gone); };
  return products.rows.map(p => ({ id: p.id, name: p.name, disabled: Boolean(p.disabled), ...(p.disabled && gone(p.id) ? { gone: true } : {}),
    plans: plans.rows.filter(pl => pl.product_id === p.id && (p.disabled || !pl.disabled)).map(pl => ({ id: pl.id, label: pl.label, cost_cents: Number(pl.cost_cents), guild: Boolean(pl.needs_guild_id), ref: pl.ref })) }));
}

/** Load products: reads the real shop's catalogue with the bot owner's token and saves it for this bot. What the real shop no longer lists is switched off, not deleted. */
export async function loadDirect(pool, fetcher, bot) {
  let answer;
  try { answer = await directCall(await directConfig(pool, bot), 'GET', '/catalog?include=glory', null, fetcher); }
  catch { throw new ApiError(502, 'The real admin shop could not be reached. Try again in a moment.'); }
  if (answer.refused) throw new ApiError(409, `Real admin shop: ${answer.message}`);
  const items = (Array.isArray(answer.data?.products) ? answer.data.products : []).slice(0, 3000);
  return transaction(pool, async client => {
    await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [bot.id]);
    const seen = []; let position = 0;
    for (const item of items) {
      const ref = String(item.product_id ?? ''); const name = String(item.product_name ?? '').trim().slice(0, 200); const cost = usdCents(item);
      if (!/^\d{1,18}$/.test(ref) || !name || !Number.isFinite(cost) || cost < 0 || cost > 9999999999) continue;
      const product = (await client.query(`INSERT INTO bot_direct_products(id,bot_id,name) VALUES ($1,$2,$3)
        ON CONFLICT(bot_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [randomUUID(), bot.id, name])).rows[0];
      await client.query(`INSERT INTO bot_direct_plans(id,bot_id,product_id,ref,label,cost_cents,disabled,needs_guild_id,position,default_price_paise,default_reseller_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(bot_id,ref) DO UPDATE SET product_id=EXCLUDED.product_id,label=EXCLUDED.label,cost_cents=EXCLUDED.cost_cents,disabled=EXCLUDED.disabled,gone=false,needs_guild_id=EXCLUDED.needs_guild_id,position=EXCLUDED.position,
          default_price_paise=EXCLUDED.default_price_paise,default_reseller_paise=EXCLUDED.default_reseller_paise`,
      [randomUUID(), bot.id, product.id, ref, (String(item.duration ?? ref).trim().slice(0, 60)) || ref, cost, isDisabled(item), item.needs_guild_id === true, position++,
        rupeePaise(item.default_user_price), rupeePaise(item.default_reseller_price)]);
      seen.push(ref);
    }
    await client.query('UPDATE bot_direct_plans SET disabled=true,gone=true WHERE bot_id=$1 AND NOT (ref = ANY($2::text[]))', [bot.id, seen]);
    await client.query(`UPDATE bot_direct_products p SET disabled=NOT EXISTS (SELECT 1 FROM bot_direct_plans pl WHERE pl.product_id=p.id AND NOT pl.disabled) WHERE p.bot_id=$1`, [bot.id]);
    return { total: seen.length };
  });
}
