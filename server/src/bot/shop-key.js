// Whose account a hosted bot works with (owner's rule 2027-01-01): "the API key's owner" - the products, the prices and the wallet that pays
// are those of the account the bot's Shop Collection API key belongs to, whoever hosts the bot. The bot owner's wallet is never used in its place.
import { tokenHash } from '../auth.js';
import { directOn } from './direct.js';

export const KEY_PROBLEMS = {
  unknown: 'This Shop Collection API key does not belong to any account in this shop. Copy the full key again and save it in the Payment tab.',
  ended: 'This Shop Collection API key has expired or was removed by its owner. Save a new key in the Payment tab.',
  inactive: 'The account this Shop Collection API key belongs to is not active. Save another key in the Payment tab.',
  off: 'API access is switched off for the account this Shop Collection API key belongs to. Ask the shop admin, or save another key in the Payment tab.',
};

/**
 * { userId, own, username, problem }: the account this bot loads from and buys with. `problem` ('' = fine) is a key of KEY_PROBLEMS: then
 * userId is null and nothing from the shop is listed or ordered.
 *  - No key, or a bot on the Real Admin Shop API (its own-stock products come from this shop): the bot owner's own account.
 *  - The bot owner's own key, also one that has ended: their own account; no permission of anyone else is used.
 *  - Another account's key: that account, for as long as the key would work in the reseller API (routes/reseller.js).
 */
export async function shopPayer(db, bot) {
  const key = String(bot.settings?.store_api_key ?? '').trim();
  if (!key || directOn(bot)) return { userId: bot.user_id, own: true, username: '', problem: '' };
  const row = (await db.query(`SELECT u.id,u.username,u.status,u.api_enabled,(k.revoked_at IS NULL AND k.expires_at>now()) AS live
    FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.token_hash=$1`, [tokenHash(key)])).rows[0];
  if (row?.id === bot.user_id) return { userId: row.id, own: true, username: row.username, problem: '' };
  const problem = !row ? 'unknown' : !row.live ? 'ended' : row.status !== 'active' ? 'inactive' : !row.api_enabled ? 'off' : '';
  return { userId: problem ? null : row.id, own: false, username: row?.username ?? '', problem };
}
