// A preset's code (owner's rule 2026-12-22): every saved price list ("preset") has one code of its own, for as long as it exists.
// Its owner copies the code; whoever pastes it gets a copy of the preset. There is no "sharing" to switch on or off.
// A copy is a snapshot: later changes on either side never reach the other. It holds only the plans the taker can sell, and changes
// nobody's price by itself: it is used like any preset of their own, with the same price floors.
// A sub-seller preset's code starts with SP and a bot preset's with BP, because their prices are not the same kind ($ and ₹).
// `shareCode` in src/lib/price-presets.ts mirrors the code's shape; change both together.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from './errors.js';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I, so a code can be read out and typed
export const SHARE_KINDS = { sub: 'SP', bot: 'BP' };
const TABLES = { sub: 'sub_price_presets', bot: 'bot_price_presets' };
export const newShareCode = kind => `${SHARE_KINDS[kind]}-${[...randomBytes(10)].map(b => LETTERS[b % LETTERS.length]).join('')}`;
export const shareInput = z.object({ code: z.string().trim().min(1).max(40) }).strict();

/** The typed code as stored. Says which kind it is when it belongs to the other kind of preset. */
export function readShareCode(kind, typed) {
  const code = String(typed).trim().toUpperCase().replace(/\s+/g, '');
  const other = kind === 'sub' ? 'bot' : 'sub';
  if (code.startsWith(`${SHARE_KINDS[other]}-`)) throw new ApiError(400, other === 'bot' ? 'This code is for a bot price preset. Add it in your bot: Products → Price presets.' : 'This code is for a sub-seller price preset. Add it in Sub-sellers → prices.');
  if (!new RegExp(`^${SHARE_KINDS[kind]}-[${LETTERS}]{10}$`).test(code)) throw new ApiError(400, 'This code is not right. Check it and try again.');
  return code;
}
/** Gives every listed preset ({ id, share_code }) that has no code yet its own code, and returns the rows with their codes. */
export async function withCodes(db, kind, rows) {
  for (const row of rows) {
    if (row.share_code) continue;
    row.share_code = (await db.query(`UPDATE ${TABLES[kind]} SET share_code=COALESCE(share_code,$2) WHERE id=$1 RETURNING share_code`, [row.id, newShareCode(kind)])).rows[0]?.share_code ?? null;
  }
  return rows;
}
const PRICES = { sub: 'sub_price_preset_prices', bot: 'bot_price_preset_prices' };
/**
 * The shared preset behind a code as { name, rows }, or a 404 that says so. It is a seller's or a bot owner's own preset.
 */
export async function sharedPrices(db, kind, code) {
  const own = (await db.query(`SELECT id,name FROM ${TABLES[kind]} WHERE share_code=$1`, [code])).rows[0];
  if (!own) throw new ApiError(404, 'No preset has this code. Check it, or ask for the code again.');
  return { name: own.name, rows: (await db.query(`SELECT * FROM ${PRICES[kind]} WHERE preset_id=$1`, [own.id])).rows };
}
/** A free name for the copy: the shared name, or the name with (2), (3)… when the taker already has it. */
export function freeName(name, taken) {
  const used = new Set(taken.map(n => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n += 1) { const tail = ` (${n})`; const next = name.slice(0, 40 - tail.length).trimEnd() + tail; if (!used.has(next.toLowerCase())) return next; }
}
const key = (product, label) => `${String(product).trim().toLowerCase()}\n${String(label).trim().toLowerCase()}`;
/**
 * The shared prices the taker can use: `saved` are the shared preset's rows ({ plan_id, product_name, plan_label, … }), `plans` the
 * taker's own plans ({ id, product, label }). A plan is found by its id, else by its product and plan name; each of the taker's plans once.
 */
export function matchShared(saved, plans) {
  const byId = new Map(plans.map(pl => [pl.id, pl])); const byName = new Map(plans.map(pl => [key(pl.product, pl.label), pl]));
  const out = new Map();
  for (const row of saved) {
    const plan = byId.get(row.plan_id) ?? (row.product_name ? byName.get(key(row.product_name, row.plan_label)) : undefined);
    if (plan && !out.has(plan.id)) out.set(plan.id, { ...row, plan });
  }
  return [...out.values()];
}

/**
 * A bot owner's or a seller's preset keeps plan ids. When a product was deleted and loaded again its plans have new ids:
 * this points each saved price whose plan is gone at the plan that now carries the same product and plan name.
 * `table` is one of the two preset price tables; `alive` is extra SQL naming plans that still exist outside product_plans.
 */
export async function relinkPresetPrices(db, table, alive = 'false') {
  if (!['bot_price_preset_prices', 'sub_price_preset_prices'].includes(table)) throw new Error('Unknown preset table');
  await db.query(`UPDATE ${table} x SET plan_id=s.new_id FROM (
      SELECT DISTINCT ON (x.preset_id,m.id) x.preset_id,x.plan_id AS old_id,m.id AS new_id
      FROM ${table} x JOIN (
        SELECT DISTINCT ON (lower(btrim(p.name)),lower(btrim(pl.label))) pl.id,lower(btrim(p.name)) AS pk,lower(btrim(pl.label)) AS lk
        FROM product_plans pl JOIN products p ON p.id=pl.product_id ORDER BY lower(btrim(p.name)),lower(btrim(pl.label)),pl.created_at DESC,pl.id
      ) m ON m.pk=lower(btrim(x.product_name)) AND m.lk=lower(btrim(x.plan_label))
      WHERE x.product_name<>'' AND x.plan_id<>m.id
        AND NOT EXISTS (SELECT 1 FROM product_plans o WHERE o.id=x.plan_id) AND NOT (${alive})
        AND NOT EXISTS (SELECT 1 FROM ${table} y WHERE y.preset_id=x.preset_id AND y.plan_id=m.id)
      ORDER BY x.preset_id,m.id,x.plan_id
    ) s WHERE x.preset_id=s.preset_id AND x.plan_id=s.old_id`);
}
