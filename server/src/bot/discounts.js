// Event discount: what a bot owner saves in Manage My Shop → Products → Event discount (bot_discounts).
// The sums are in plan-margins.js; the bot applies them in catalog.js, so the list, the buttons and the checkout all use one price.
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { idSchema } from '../validation.js';
import { botCatalog } from './catalog.js';
import { ALL_PRODUCTS, MAX_DISCOUNT_LABEL, MAX_DISCOUNT_PCT, discountInput } from './plan-margins.js';

const shape = r => ({ kind: r.kind, value: Number(r.value), label: r.label, active: r.active });
const words = d => `${d.kind === 'pct' ? `${d.value}%` : `₹${d.value}`} off${d.label ? ` (${d.label})` : ''}`;

/** A bot's saved discounts: { all, byProduct } with the rows as the sums read them. */
export async function botDiscounts(db, botId) {
  const rows = (await db.query('SELECT * FROM bot_discounts WHERE bot_id=$1', [botId])).rows.map(r => ({ ...r, value: Number(r.value) }));
  return { all: rows.find(r => r.product_id === ALL_PRODUCTS) ?? null, byProduct: new Map(rows.filter(r => r.product_id !== ALL_PRODUCTS).map(r => [r.product_id, r])) };
}

export function discountRoutes(router, pool, { logEvent, shopCatalog }) {
  const view = async bot => {
    const saved = await botDiscounts(pool, bot.id);
    const names = new Map((await shopCatalog(pool, bot)).map(p => [p.id, p.name]));
    // How many plans the cost stops short of the full discount, as an ordinary customer sees the shop now.
    const plans = (await botCatalog(pool, bot, { tg_user_id: 0 })).flatMap(p => p.plans);
    return { max_label: MAX_DISCOUNT_LABEL, max_pct: MAX_DISCOUNT_PCT, all: saved.all ? shape(saved.all) : null,
      products: [...saved.byProduct.values()].filter(r => names.has(r.product_id)).map(r => ({ pid: r.product_id, name: names.get(r.product_id), ...shape(r) })),
      discounted: plans.filter(pl => pl.was).length, cut_short: plans.filter(pl => pl.short).length };
  };
  const target = async (bot, raw) => {
    if (raw === 'all') return ALL_PRODUCTS;
    const pid = idSchema.parse(raw);
    if (pid === ALL_PRODUCTS || !(await shopCatalog(pool, bot)).some(p => p.id === pid)) throw new ApiError(404, 'This product is not in your shop');
    return pid;
  };
  router.get('/ctl/discounts', async (req, res) => res.json(await view(req.bot)));
  // `:pid` is a product of this bot, or the word "all" for the all-products discount.
  router.post('/ctl/discounts/:pid', async (req, res) => {
    const pid = await target(req.bot, req.params.pid), d = discountInput.parse(req.body);
    await transaction(pool, async client => {
      await client.query(`INSERT INTO bot_discounts(bot_id,product_id,kind,value,label,active) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(bot_id,product_id) DO UPDATE SET kind=$3,value=$4,label=$5,active=$6,updated_at=now()`, [req.bot.id, pid, d.kind, d.value, d.label, d.active]);
      await logEvent(client, req.bot.id, `Event discount ${d.active ? 'on' : 'off'}: ${words(d)} for ${pid === ALL_PRODUCTS ? 'all products' : `product ${pid}`}`);
    });
    res.json(await view(req.bot));
  });
  router.delete('/ctl/discounts/:pid', async (req, res) => {
    const pid = req.params.pid === 'all' ? ALL_PRODUCTS : idSchema.parse(req.params.pid);
    const gone = await pool.query('DELETE FROM bot_discounts WHERE bot_id=$1 AND product_id=$2', [req.bot.id, pid]);
    if (gone.rowCount) await logEvent(pool, req.bot.id, `Event discount removed for ${pid === ALL_PRODUCTS ? 'all products' : `product ${pid}`}`);
    res.json(await view(req.bot));
  });
}
