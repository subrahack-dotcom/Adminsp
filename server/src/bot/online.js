// Whether a hosted bot may be online (owner's rules 2027-01-02): never while the main admin switched it off, never while its
// owner's account is banned, never after its plan ended, never while its owner stopped it. Read live, so an unban or the
// admin's switch brings the bot back by itself. `bot` is a hosted_bots row with `owner_status` (users.status of its owner).
export const BOT_WITH_OWNER = 'SELECT b.*,u.status AS owner_status FROM hosted_bots b JOIN users u ON u.id=b.user_id';
// The same rule in SQL, for a query over `hosted_bots b JOIN users u`.
export const OFF_SQL = "(b.stopped OR b.admin_off OR u.status<>'active' OR b.expires_at<=now())";

/** '' while the bot may be online, else the line for its log that says why it is off. */
export function offReason(bot, now = new Date()) {
  if (new Date(bot.expires_at) <= now) return 'Bot stopped: the hosting plan ended';
  if (bot.owner_status !== 'active') return "Bot stopped: its owner's account is banned";
  if (bot.admin_off) return 'Bot switched off by the admin';
  if (bot.stopped) return 'Bot stopped by its owner';
  return '';
}

/** Brings every bot of one account to the state it should be in, right after that account was banned or unbanned. Never throws. */
export async function syncOwnerBots(req, pool, userId) {
  const runtime = req.app.locals.botRuntime;
  if (!runtime) return;
  const bots = await pool.query('SELECT id FROM hosted_bots WHERE user_id=$1', [userId]);
  for (const bot of bots.rows) await Promise.resolve(runtime.sync(bot.id)).catch(() => {});
}
