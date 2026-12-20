import { priceFor } from './validation.js';

const byPlan = rows => new Map(rows.map(row => [row.plan_id, Number(row.price_cents)]));
const specials = async (db, userId) => byPlan((await db.query('SELECT plan_id,price_cents FROM custom_prices WHERE user_id=$1', [userId])).rows);

// What a seller pays per plan. A sub-seller pays the price their parent chose (special price, else the parent's
// default, else the normal price) and never less than the parent's own price; the difference is the parent's bonus.
export async function pricing(db, user) {
  const own = await specials(db, user.id);
  const direct = { parent: null, quote: plan => ({ price: priceFor(user, plan, own.get(plan.id)), bonus: 0 }) };
  if (!user.parent_id) return direct;
  const parent = (await db.query('SELECT id,username,tier,at_cost FROM users WHERE id=$1', [user.parent_id])).rows[0];
  if (!parent) return direct;
  const parentOwn = await specials(db, parent.id);
  const defaults = byPlan((await db.query('SELECT plan_id,price_cents FROM sub_default_prices WHERE user_id=$1', [parent.id])).rows);
  return { parent, quote: plan => {
    const floor = priceFor(parent, plan, parentOwn.get(plan.id));
    if (user.use_parent_price) return { price: floor, bonus: 0 };
    const price = Math.max(floor, own.get(plan.id) ?? defaults.get(plan.id) ?? priceFor(user, plan, null));
    return { price, bonus: price - floor };
  } };
}
