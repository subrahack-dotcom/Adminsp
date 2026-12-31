// Own stock survives the main shop (owner's rule, 2026-12-30). While a bot owner has keys of their own for a shop plan, that plan does
// not leave their bot when the shop removes it: it is sold from those keys alone, at its last selling price, and nothing is ever ordered
// for it. When its keys run out customers no longer see it; its owner still does, to add keys or remove it. The bot owner can also add a
// plan of their own to a shop product, which sells the same way. `bot_kept_plans` (migration 083) keeps the names, so they outlive the shop's rows.
const low = text => String(text ?? '').trim().toLowerCase();

/** Remembers the names of a plan its owner puts keys on. Names follow the shop while it still has the plan (`live`). */
export const keepPlan = (db, botId, { id, product_id, product_name, label, custom = false, live = false }) => db.query(
  `INSERT INTO bot_kept_plans(bot_id,plan_id,product_id,product_name,label,custom) VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT(bot_id,plan_id) DO UPDATE SET product_id=EXCLUDED.product_id,product_name=EXCLUDED.product_name,label=EXCLUDED.label WHERE $7::boolean`,
  [botId, id, product_id, product_name, label, custom, live]);

/** Before the shop deletes plans: every bot with keys on them keeps their last names. */
export const keepPlanNames = (client, planIds) => client.query(`INSERT INTO bot_kept_plans(bot_id,plan_id,product_id,product_name,label)
  SELECT DISTINCT b.bot_id,pl.id,p.id,p.name,pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id
    JOIN (SELECT bot_id,plan_id FROM bot_own_keys WHERE plan_id = ANY($1::uuid[]) UNION SELECT bot_id,plan_id FROM bot_kept_plans WHERE plan_id = ANY($1::uuid[])) b ON b.plan_id=pl.id
  ON CONFLICT(bot_id,plan_id) DO UPDATE SET product_id=EXCLUDED.product_id,product_name=EXCLUDED.product_name,label=EXCLUDED.label`, [planIds]);
/** Before the shop deletes products: the plans bot owners added to them keep the product's last name. */
export const keepProductNames = (client, productIds) => client.query(`UPDATE bot_kept_plans k SET product_name=p.name FROM products p
  WHERE p.id=k.product_id AND k.custom AND p.id = ANY($1::uuid[])`, [productIds]);

/**
 * The shop's products as this bot lists them, with the plans that live on own stock put in. Each of those is { own: true, stock } (so no
 * path can order it) and also says: custom (added by the bot owner), left (the shop no longer has it), ends (customers stop seeing it at 0 keys).
 *  - A plan goes back into its own product, or into the one visible shop product with exactly the same name, so customers see one button.
 *  - A product the shop no longer has is listed by itself: { own: true, left: true }.
 *  - A left plan whose exact twin (same product and plan name, only one) is on sale in the bot is not listed; `moves` says where its keys belong.
 */
export async function keptCatalog(db, botId, fromShop) {
  // The shop's own row, while it exists, has the newest names.
  const rows = (await db.query(`SELECT k.plan_id,k.product_id,k.custom,COALESCE(sp.name,dp.name,k.product_name) AS product,CASE WHEN k.custom THEN k.label ELSE COALESCE(sl.label,dl.label,k.label) END AS label,
      (SELECT count(*) FROM bot_own_keys o WHERE o.bot_id=k.bot_id AND o.plan_id=k.plan_id AND o.purchase_id IS NULL) AS stock,COALESCE(pr.price_paise,0)>0 AS priced
    FROM bot_kept_plans k LEFT JOIN products sp ON sp.id=k.product_id LEFT JOIN bot_direct_products dp ON dp.id=k.product_id AND dp.bot_id=k.bot_id
      LEFT JOIN product_plans sl ON sl.id=k.plan_id LEFT JOIN bot_direct_plans dl ON dl.id=k.plan_id AND dl.bot_id=k.bot_id
      LEFT JOIN bot_plan_prices pr ON pr.bot_id=k.bot_id AND pr.plan_id=k.plan_id
    WHERE k.bot_id=$1 ORDER BY priced DESC,k.created_at,k.plan_id`, [botId])).rows.map(r => ({ ...r, stock: Number(r.stock) }));
  if (!rows.length) return { catalog: fromShop, moves: [] };
  // A product the real admin shop dropped altogether is still listed as "under maintenance"; with own keys left it is sold from those instead.
  const alive = p => !(p.gone && rows.some(r => r.stock > 0 && (r.product_id === p.id || p.plans.some(pl => pl.id === r.plan_id))));
  const shop = fromShop.filter(alive).map(p => ({ ...p, plans: [...p.plans] }));
  const listed = new Set(shop.flatMap(p => p.plans.map(pl => pl.id)));
  const waiting = rows.filter(r => r.custom || !listed.has(r.plan_id));
  if (!waiting.length) return { catalog: shop, moves: [] };
  const hidden = new Set((await db.query('SELECT product_id FROM bot_products WHERE bot_id=$1 AND hidden', [botId])).rows.map(r => r.product_id));
  const onSale = new Set((await db.query('SELECT plan_id FROM bot_plan_prices WHERE bot_id=$1 AND price_paise>0', [botId])).rows.map(r => r.plan_id));
  const homeOf = row => {
    const same = shop.find(p => p.id === row.product_id);
    if (same) return same;
    const named = shop.filter(p => low(p.name) === low(row.product));
    return named.length === 1 && !hidden.has(named[0].id) ? named[0] : null;
  };
  const moves = [], alone = new Map();
  for (const row of waiting) {
    const plan = { id: row.plan_id, label: row.label, cost_cents: 0, guild: false, own: true, stock: row.stock, ...(row.custom ? { custom: true } : { left: true }) };
    const home = homeOf(row);
    if (home) {
      const twins = row.custom ? [] : home.plans.filter(pl => listed.has(pl.id) && low(pl.label) === low(row.label));
      if (twins.length === 1 && !twins[0].guild && onSale.has(twins[0].id) && !hidden.has(home.id)) moves.push({ from: row.plan_id, to: twins[0].id, product_id: home.id, product: home.name, label: twins[0].label });
      else home.plans.push({ ...plan, ends: !row.custom });
      continue;
    }
    const key = low(row.product), left = alone.get(key) ?? { id: row.product_id, name: row.product, source: 'own', own: true, left: true, disabled: false, plans: [] };
    alone.set(key, left);
    // The same product and plan left the shop twice, under two ids: one plan is listed and it holds the keys of both.
    const first = row.custom ? null : left.plans.find(pl => pl.left && low(pl.label) === low(row.label));
    if (first) moves.push({ from: row.plan_id, to: first.id, product_id: left.id, product: left.name, label: first.label });
    else left.plans.push({ ...plan, ends: true });
  }
  return { catalog: [...shop, ...alone.values()].sort((a, b) => a.name.localeCompare(b.name)), moves };
}
