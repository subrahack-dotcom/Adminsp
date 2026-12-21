// Exception list of the automatic Load (owner's rule, 2026-12-21). A plan with product_plans.auto_load_skip keeps its
// original (cost_cents) and every price through an automatic refresh, whatever the supplier's price does; because the
// original does not move, nobody is told and no hosted bot follows. A Load the admin presses by hand still updates it.
// Any automatic refresh of a supplier (knownOnly sync) must run inside keepExceptions.
const KEPT = ['cost_cents', 'price_cents', 'reseller_price_cents', 'pro_price_cents', 'source_prices', 'bot_price_paise', 'bot_reseller_price_paise'];

/** Runs `work` (a supplier refresh on `client`) and puts the excepted plans of that supplier back exactly as they were. */
export async function keepExceptions(client, source, work) {
  const saved = (await client.query(`SELECT pl.id,${KEPT.map(c => `pl.${c}`).join(',')} FROM product_plans pl JOIN products p ON p.id=pl.product_id
    WHERE p.source=$1 AND pl.auto_load_skip`, [source])).rows;
  const result = await work();
  for (const row of saved) {
    await client.query(`UPDATE product_plans SET cost_cents=$2,price_cents=$3,reseller_price_cents=$4,pro_price_cents=$5,source_prices=$6::jsonb,
      bot_price_paise=$7,bot_reseller_price_paise=$8 WHERE id=$1`,
      [row.id, row.cost_cents, row.price_cents, row.reseller_price_cents, row.pro_price_cents,
        row.source_prices === null ? null : JSON.stringify(row.source_prices), row.bot_price_paise, row.bot_reseller_price_paise]);
  }
  return result;
}
