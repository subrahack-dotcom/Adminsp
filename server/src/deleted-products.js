// Owner's rule (2026-12-26): a supplier product (or one plan of it) that is deleted and later loaded again comes back with the margins
// it had, in the shop and in every bot. A delete remembers the ids and the margins by the supplier's own names; the Load that brings
// it back takes them from here, so the product and its plans get the same ids again. A bot's margins (bot_plan_prices) and its
// per-product switches (bot_products) are saved under those ids and are never removed by a delete, so they fit again by themselves.
// Products made by hand ("stock") have nothing to load again and are not remembered.
import { randomUUID } from 'node:crypto';
import { keepPlanNames, keepProductNames } from './bot/kept-stock.js';

const FROM_SUPPLIER = "p.source<>'stock' AND p.source_ref<>''";
/** Before plans are deleted: remembers each one's id and margins. */
export async function rememberPlans(client, planIds) {
  if (!planIds.length) return;
  await keepPlanNames(client, planIds);   // bot owners with keys of their own on these plans keep selling them
  await client.query(`INSERT INTO deleted_plans(source,source_ref,source_plan_id,plan_id,margins)
    SELECT DISTINCT ON (p.source,p.source_ref,pl.source_plan_id) p.source,p.source_ref,pl.source_plan_id,pl.id,pl.margins
      FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE pl.id = ANY($1::uuid[]) AND ${FROM_SUPPLIER} AND pl.source_plan_id<>''
    ON CONFLICT(source,source_ref,source_plan_id) DO UPDATE SET plan_id=EXCLUDED.plan_id,margins=EXCLUDED.margins`, [planIds]);
}
/** Before products are deleted: remembers each one's id and margins, and those of its plans. */
export async function rememberProducts(client, ids) {
  if (!ids.length) return;
  await keepProductNames(client, ids);
  await client.query(`INSERT INTO deleted_products(source,source_ref,product_id,margins)
    SELECT DISTINCT ON (p.source,p.source_ref) p.source,p.source_ref,p.id,p.margins FROM products p WHERE p.id = ANY($1::uuid[]) AND ${FROM_SUPPLIER}
    ON CONFLICT(source,source_ref) DO UPDATE SET product_id=EXCLUDED.product_id,margins=EXCLUDED.margins,deleted_at=now()`, [ids]);
  await rememberPlans(client, (await client.query('SELECT id FROM product_plans WHERE product_id = ANY($1::uuid[])', [ids])).rows.map(r => r.id));
}
const again = async (client, table, column, taken, values) => {
  const row = (await client.query(taken, values)).rows[0];
  // The old id is used again unless something else took it meanwhile.
  const free = row && !(await client.query(`SELECT 1 FROM ${table} WHERE id=$1`, [row[column]])).rowCount;
  return { id: free ? row[column] : randomUUID(), margins: row?.margins ? JSON.stringify(row.margins) : null };
};
/** For a product a Load is about to add: { id, margins } it had before it was deleted, or a new id and no margins. */
export const productAgain = (client, source, ref) => again(client, 'products', 'product_id',
  'DELETE FROM deleted_products WHERE source=$1 AND source_ref=$2 RETURNING product_id,margins', [source, ref]);
/** The same for one plan of a supplier product. */
export const planAgain = (client, source, ref, sourcePlanId) => again(client, 'product_plans', 'plan_id',
  'DELETE FROM deleted_plans WHERE source=$1 AND source_ref=$2 AND source_plan_id=$3 RETURNING plan_id,margins', [source, ref, sourcePlanId]);
