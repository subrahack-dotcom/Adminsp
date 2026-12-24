import { z } from 'zod';

const amount = z.number().min(0).max(1000000000).nullable();
// Shop-wide values the admin edits. Credentials are stored under other keys and never listed here.
export const settingSchema = {
  shop_name: z.string().trim().min(1).max(80),
  subseller_start_balance: amount,
  inr_per_usd: amount,
  usdt_to_inr: amount,
  pro_inr_per_usd: amount,
  add_funds_map: z.string().trim().max(500).regex(/^(\s*\d+(\.\d+)?(\s*=\s*\d+(\.\d+)?)?\s*(,\s*\d+(\.\d+)?(\s*=\s*\d+(\.\d+)?)?\s*)*)?$/, 'Use amounts like 100=3, 250=8'),
  maintenance_on: z.boolean(),
  maintenance_message: z.string().trim().max(500),
  hosting_enabled: z.boolean(),
  hosting_max_bots: z.number().int().min(1).max(50),
  hosting_markup_user: amount,
  hosting_markup_reseller: amount,
  api_default_limit: z.number().int().min(1).max(6000),
  // The admin's switch for the 30-minute automatic Load (auto-load.js). Off: no round runs until it is turned on again.
  auto_load_on: z.boolean(),
  // The admin's switch for browser push (push.js). Off: nothing is pushed to any phone or browser; the bell list still fills.
  push_on: z.boolean(),
};
export const settingDefaults = { shop_name: 'Admin Shops', subseller_start_balance: null, inr_per_usd: null, usdt_to_inr: null,
  pro_inr_per_usd: null, add_funds_map: '', maintenance_on: false, maintenance_message: '', hosting_enabled: false,
  hosting_max_bots: 3, hosting_markup_user: null, hosting_markup_reseller: null, api_default_limit: 60, auto_load_on: true, push_on: true };

export async function readSettings(db, keys) {
  const result = await db.query('SELECT key,value FROM settings');
  // Values are stored wrapped as {"v": ...} so every driver returns the same shape.
  const all = Object.fromEntries(result.rows.map(r => [r.key, (typeof r.value === 'string' ? JSON.parse(r.value) : r.value).v]));
  return Object.fromEntries(keys.map(k => [k, all[k] ?? settingDefaults[k] ?? null]));
}
export const publicSettings = db => readSettings(db, Object.keys(settingSchema));
export async function writeSetting(db, key, value) {
  await db.query('DELETE FROM settings WHERE key=$1', [key]);
  if (value !== undefined) await db.query('INSERT INTO settings(key,value) VALUES ($1,$2)', [key, JSON.stringify({ v: value })]);
}
