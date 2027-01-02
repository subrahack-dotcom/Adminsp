import { transaction } from './db/pool.js';
import { groupNotice } from './notices.js';
import { pricing } from './pricing.js';
import { priceFor, heldFromSub, hiddenFrom } from './validation.js';
import { changeLines, fitBody } from './auto-load.js';

// Shop news for every shop user (owner's rule, 2026-12-21): whatever moved a price (automatic Load, Load by hand, a preset,
// an edit by the admin), each user is told when the price THEY pay for a plan went up or down, and everyone is told when a
// product is new in the shop.
// Who is told about a price (owner's rules, 2026-12-21, second set):
// - only the accounts whose own price moved: a user-price change reaches users, a reseller-price change resellers, a pro
//   price change pro resellers (a role with no price of its own pays the next one down, so it moves with that one);
// - everybody is told the price THEY pay and no other (owner's rule 2027-01-02). A sub-seller's price comes from their seller,
//   so a sub-seller is told only when their own price moved, with their own old and new price (pricing.js); the price their
//   seller buys at is never written into their notification. They are also told when their seller changes their price
//   (tellPriceChange, subsellers.js). A product their seller has not shown them yet is not mentioned at all;
// - a special price set for one user is told to that user alone, worded like any other price update;
// - an edit saved with "Silent update" tells nobody (markTold). Nothing is changed here; it only compares the shop with what was told last (plan_told_prices,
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
      ORDER BY p.name,pl.position,pl.cost_cents,pl.created_at`)).rows;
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
    // A product new in the shop is hidden from a sub-seller until their seller shows it (heldFromSub).
    for (const h of (await client.query(`SELECT me.id AS user_id,p.id AS product_id FROM users me JOIN products p ON p.id = ANY($1::uuid[])
      WHERE me.parent_id IS NOT NULL AND ${heldFromSub('me.id', 'p')}`, [products])).rows) {
      if (!hidden.has(h.user_id)) hidden.set(h.user_id, new Set());
      hidden.get(h.user_id).add(h.product_id);
    }
    // A product hidden from a seller is hidden from that seller's sub-sellers too.
    const hiddenFor = (u, id) => Boolean(hidden.get(u.id)?.has(id) || (u.parent_id && hidden.get(u.parent_id)?.has(id)));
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
      const shown = id => !hiddenFor(u, id);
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

/** Silent update: the plans' prices of this moment count as told, so the next look finds nothing to announce for them. */
export async function markTold(db, planIds) {
  if (!planIds.length) return;
  await db.query(`INSERT INTO plan_told_prices(plan_id,price_cents,reseller_price_cents,pro_price_cents,cost_cents)
    SELECT pl.id,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.cost_cents FROM product_plans pl WHERE pl.id = ANY($1::uuid[])
    ON CONFLICT (plan_id) DO UPDATE SET price_cents=EXCLUDED.price_cents,reseller_price_cents=EXCLUDED.reseller_price_cents,
      pro_price_cents=EXCLUDED.pro_price_cents,cost_cents=EXCLUDED.cost_cents`, [planIds]);
}

/** What one account pays right now for the plans they can see in their shop (all of them, or only `planIds`). */
export async function ownPrices(db, user, planIds = null) {
  const hidden = new Set((await db.query(`SELECT product_id FROM hidden_products WHERE user_id IN ${hiddenFrom('$1')}`, [user.id])).rows.map(r => r.product_id));
  const { quote } = await pricing(db, user);
  const plans = (await db.query(`SELECT pl.*,p.name FROM product_plans pl JOIN products p ON p.id=pl.product_id
    WHERE ${SHOWN} AND NOT pl.disabled AND ($1::uuid[] IS NULL OR pl.id = ANY($1::uuid[])) AND NOT ${heldFromSub('$2', 'p')}
    ORDER BY p.name,pl.position,pl.cost_cents,pl.created_at`, [planIds, user.id])).rows;
  return plans.filter(pl => !hidden.has(pl.product_id)).map(pl => ({ id: pl.id, name: pl.name, label: pl.label, cents: quote(pl).price }));
}

/**
 * Tells ONE account that the price they pay changed, after someone changed it for them on purpose (the admin's special
 * price, or a seller's price for their sub-seller). `before` and `after` come from ownPrices. Only that account gets it,
 * it reads like every other price update, and it never says why the price is what it is. Returns how many plans were told.
 */
export async function tellPriceChange(db, user, before, after) {
  if (user.status !== 'active') return 0;
  const was = new Map(before.map(p => [p.id, p.cents]));
  const lines = changeLines(after.filter(p => was.has(p.id) && was.get(p.id) !== p.cents).map(p => ({ name: p.name, label: p.label, from: was.get(p.id), to: p.cents })), usd);
  if (!lines.length) return 0;
  await groupNotice(db, { title: 'Price update', body: priceBody(lines), userIds: [user.id] });
  return lines.length;
}

/** Tells a seller's sub-sellers that products are new for them, once their seller showed them. Only the names, never a price. */
export async function tellNewForSubs(db, sellerId, names) {
  if (!names.length) return 0;
  const subs = (await db.query("SELECT id FROM users WHERE parent_id=$1 AND status='active'", [sellerId])).rows.map(r => r.id);
  await groupNotice(db, { title: 'New products', body: freshBody([...names].sort((a, b) => a.localeCompare(b))), userIds: subs });
  return subs.length;
}
