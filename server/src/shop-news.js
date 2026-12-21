import { transaction } from './db/pool.js';
import { groupNotice } from './notices.js';
import { pricing } from './pricing.js';
import { priceFor } from './validation.js';
import { changeLines, fitBody } from './auto-load.js';

// Shop news for every shop user (owner's rule, 2026-12-21): whatever moved a price (automatic Load, Load by hand, a preset,
// an edit by the admin), each user is told when the price THEY pay for a plan went up or down, and everyone is told when a
// product is new in the shop. Nothing is changed here; it only compares the shop with what was told last (plan_told_prices,
// products.announced_at) and writes notifications. Only what a user can see in their shop is told: the sources of the
// user catalogue, switched on, not disabled, not hidden from that user.
const SHOWN = "p.active AND NOT p.disabled AND p.source IN ('upstream','stock','bantibhaiya')";
const TIERS = ['user', 'reseller', 'pro'];
const usd = cents => `$${(Number(cents) / 100).toFixed(2)}`;
const priceLines = (moved, quote) => changeLines(moved.map(m => ({ name: m.name, label: m.label, from: quote(m.old), to: quote(m.now) })).filter(c => c.from !== c.to), usd);
const priceBody = lines => fitBody(`Your price changed for ${lines.length} plan(s) in the shop.`, lines);
const freshBody = names => fitBody(`${names.length} new product(s) in the shop.`, names.map(name => `• ${name}`));

/** Tells the shop users what changed since the last look. Returns how many price moves and new products were told about. */
export async function announceShop(pool) {
  return transaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('shop-news'))");
    // New: never announced, and on sale now with at least one plan. A product added switched off is announced when it goes on sale.
    const fresh = (await client.query(`UPDATE products p SET announced_at=now() WHERE p.announced_at IS NULL AND ${SHOWN}
      AND EXISTS (SELECT 1 FROM product_plans pl WHERE pl.product_id=p.id AND NOT pl.disabled) RETURNING p.id,p.name`)).rows
      .sort((a, b) => a.name.localeCompare(b.name));
    const freshIds = new Set(fresh.map(p => p.id));
    // A new plan is only remembered; a plan whose price differs from what was told is a move.
    await client.query(`INSERT INTO plan_told_prices(plan_id,price_cents,reseller_price_cents,pro_price_cents,cost_cents)
      SELECT pl.id,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.cost_cents FROM product_plans pl
      WHERE NOT EXISTS (SELECT 1 FROM plan_told_prices t WHERE t.plan_id=pl.id)`);
    const rows = (await client.query(`SELECT pl.id,p.id AS product_id,p.name,pl.label,(${SHOWN} AND NOT pl.disabled) AS shown,
        pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.cost_cents,
        t.price_cents AS t_price,t.reseller_price_cents AS t_reseller,t.pro_price_cents AS t_pro,t.cost_cents AS t_cost
      FROM product_plans pl JOIN products p ON p.id=pl.product_id JOIN plan_told_prices t ON t.plan_id=pl.id
      WHERE (pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.cost_cents) IS DISTINCT FROM (t.price_cents,t.reseller_price_cents,t.pro_price_cents,t.cost_cents)
      ORDER BY p.name,pl.position,pl.created_at`)).rows;
    if (rows.length) await client.query(`UPDATE plan_told_prices t SET price_cents=pl.price_cents,reseller_price_cents=pl.reseller_price_cents,
      pro_price_cents=pl.pro_price_cents,cost_cents=pl.cost_cents FROM product_plans pl WHERE pl.id=t.plan_id AND pl.id = ANY($1::uuid[])`, [rows.map(r => r.id)]);
    const moved = rows.filter(r => r.shown && !freshIds.has(r.product_id)).map(r => ({ id: r.id, product_id: r.product_id, name: r.name, label: r.label,
      old: { id: r.id, price_cents: r.t_price, reseller_price_cents: r.t_reseller, pro_price_cents: r.t_pro, cost_cents: r.t_cost },
      now: { id: r.id, price_cents: r.price_cents, reseller_price_cents: r.reseller_price_cents, pro_price_cents: r.pro_price_cents, cost_cents: r.cost_cents } }));
    if (!moved.length && !fresh.length) return { moved: 0, fresh: 0 };

    const users = (await client.query("SELECT id,username,tier,at_cost,parent_id,use_parent_price FROM users WHERE status='active' ORDER BY created_at,id")).rows;
    const products = [...new Set([...moved.map(m => m.product_id), ...freshIds])];
    const hidden = new Map();
    for (const h of (await client.query('SELECT user_id,product_id FROM hidden_products WHERE product_id = ANY($1::uuid[])', [products])).rows) {
      if (!hidden.has(h.user_id)) hidden.set(h.user_id, new Set());
      hidden.get(h.user_id).add(h.product_id);
    }
    const special = new Set((await client.query('SELECT DISTINCT user_id FROM custom_prices WHERE plan_id = ANY($1::uuid[])', [moved.map(m => m.id)])).rows.map(r => r.user_id));
    // Most users pay the plain price of their role: one notification per role. A user with a price of their own for a moved
    // plan, a sub-seller, an "at cost" user or one with a hidden product gets their own, worked out the way the shop charges them.
    const own = u => u.at_cost || u.parent_id || special.has(u.id) || hidden.has(u.id);
    const plain = users.filter(u => !own(u));
    if (moved.length) {
      for (const tier of TIERS) {
        const ids = plain.filter(u => u.tier === tier).map(u => u.id);
        const lines = ids.length ? priceLines(moved, plan => priceFor({ tier, at_cost: false }, plan, null)) : [];
        if (lines.length) await groupNotice(client, { title: 'Price update', body: priceBody(lines), userIds: ids });
      }
    }
    if (fresh.length) await groupNotice(client, { title: 'New products', body: freshBody(fresh.map(p => p.name)), userIds: plain.map(u => u.id) });
    for (const u of users.filter(own)) {
      const shown = id => !hidden.get(u.id)?.has(id);
      const mine = moved.filter(m => shown(m.product_id));
      if (mine.length) {
        const { quote } = await pricing(client, u);
        const lines = priceLines(mine, plan => quote(plan).price);
        if (lines.length) await groupNotice(client, { title: 'Price update', body: priceBody(lines), userIds: [u.id] });
      }
      const names = fresh.filter(p => shown(p.id)).map(p => p.name);
      if (names.length) await groupNotice(client, { title: 'New products', body: freshBody(names), userIds: [u.id] });
    }
    return { moved: moved.length, fresh: fresh.length };
  });
}
