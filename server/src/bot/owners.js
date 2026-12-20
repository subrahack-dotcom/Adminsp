// The owners of a hosted bot inside Telegram. The first is the bot admin its buyer gave when hosting it (admin_telegram_id);
// the buyer may add more Telegram IDs in Manage My Shop → Control. Every owner gets the same Admin Panel in the bot:
// customer details, wallet changes, broadcast, support tickets, the How To Buy video and premium emojis.
// Messages the website sends "to the bot admin" (trial sends) and the alerts' "Bot admin" switch still mean the first one only.
import { z } from 'zod';
import { ApiError } from '../errors.js';

export const MAX_OWNERS = 5;
const TG_ID = /^[1-9]\d{4,14}$/;
const ownersSchema = z.object({ ids: z.array(z.string().trim()).max(MAX_OWNERS, `At most ${MAX_OWNERS} extra owners`) }).strict();
const mainOf = bot => { const id = String(bot?.admin_telegram_id ?? ''); return id && id !== '0' ? id : ''; };

/** The extra owners saved for a bot: valid Telegram IDs only, each once, never the bot admin itself. */
export function extraOwners(bot) {
  const main = mainOf(bot);
  const list = Array.isArray(bot?.owner_ids) ? bot.owner_ids.map(String) : [];
  return [...new Set(list.filter(id => TG_ID.test(id) && id !== main))].slice(0, MAX_OWNERS);
}
/** Every Telegram account that is an owner of this bot: the bot admin first, then the extra owners. */
export function ownerIds(bot) { const main = mainOf(bot); return [...(main ? [main] : []), ...extraOwners(bot)]; }
export const isOwner = (bot, tgUserId) => ownerIds(bot).includes(String(tgUserId));

/** Checks the list the bot's buyer typed and returns it ready to save. Throws a 400 that says what to fix. */
export function cleanOwners(input, bot) {
  const ids = [...new Set(ownersSchema.parse(input).ids.filter(Boolean))];
  for (const id of ids) {
    if (!TG_ID.test(id)) throw new ApiError(400, `"${id.slice(0, 20)}" is not a Telegram ID. Enter numbers only, like 5400113187.`);
    if (id === mainOf(bot)) throw new ApiError(400, 'This ID is already the bot admin');
  }
  return ids;
}
