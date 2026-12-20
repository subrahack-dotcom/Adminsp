// Reseller role banners (owner's rule, 2026-12-20): a hosted bot has one role, reseller. When a customer becomes a reseller, gets the role
// back, or loses it, the bot sends them a picture banner - only when the bot's owner switched "Reseller banner" on in Manage My Shop
// (settings.reseller_banner). Sending never throws: a Telegram problem must not undo or fail the role change itself.
import { readFile } from 'node:fs/promises';

const FILES = { upgraded: 'reseller_upgraded.jpg', reactivated: 'reseller_reactivated.jpg', deactivated: 'reseller_deactivated.jpg' };
const CAPTIONS = {
  upgraded: '✅ <b>ROLE UPGRADED!</b>\n\n👑 You are now a <b>Reseller</b>.\n💎 Reseller prices are active for you in this shop.',
  reactivated: '🔄 <b>ROLE REACTIVATED!</b>\n\n👑 Your <b>Reseller</b> role is active again.\n💎 Reseller prices are active for you in this shop.',
  deactivated: '❌ <b>ROLE DEACTIVATED</b>\n\nYour <b>Reseller</b> role is currently deactivated. Standard prices apply now.\nContact admin to get it back.',
};
export const bannerOn = bot => bot?.settings?.reseller_banner === '1';
/** What happened to the role: 'upgraded' (first time), 'reactivated' (had it before), 'deactivated', or '' when nothing changed. */
export const resellerEvent = (before, after, hadBefore) => (Boolean(before) === Boolean(after) ? '' : after ? (hadBefore ? 'reactivated' : 'upgraded') : 'deactivated');

const pictures = new Map();
const picture = async event => {
  if (!pictures.has(event)) pictures.set(event, new Uint8Array(await readFile(new URL(`../../assets/role-banners/${FILES[event]}`, import.meta.url))));
  return pictures.get(event);
};

/** Sends the banner for `event` to one customer. `send(method, body)` calls Telegram for this bot. Returns true when something was sent. */
export async function sendRoleBanner(send, bot, tgUserId, event) {
  if (!bannerOn(bot) || !FILES[event]) return false;
  const chat_id = Number(tgUserId), caption = CAPTIONS[event];
  try { await send('sendPhoto', { chat_id, photo: await picture(event), caption, parse_mode: 'HTML' }); return true; }
  catch {
    // The picture could not be sent (or read): the words alone still tell the customer.
    try { await send('sendMessage', { chat_id, text: caption, parse_mode: 'HTML' }); return true; } catch { return false; }
  }
}
