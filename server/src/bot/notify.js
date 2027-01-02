// Purchase notifications. When a customer of a hosted bot gets a key, the bot can announce it
//  - to every customer of the bot (broadcast), and/or
//  - in one Telegram group, or one topic of it, and/or
//  - in one Telegram channel.
// The owner may put one picture above it (notice-image.js).
// Owner's rules: only a purchase that delivered a key is announced (never a pending, failed or refunded one), and the feature
// stays closed for a bot until the shop admin opens it (hosted_bots.notify_allowed). The full key is never part of the message:
// {masked_key} shows only its last 3 characters.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { maskName, rupees } from './format.js';
import { plainValue } from './rich-text.js';

const NOTICE_LINE = '━━━━━━━━━━━━━━━━━━';
/** The starter message, in the layout the owner asked for. */
export const DEFAULT_TEXT = ['🔔 ᴘᴜʀᴄʜᴀꜱᴇ ᴄᴏɴꜰɪʀᴍᴇᴅ', NOTICE_LINE, '👤 ᴄᴜꜱᴛᴏᴍᴇʀ: {name}', '📦 ᴘᴀɴᴇʟ: {product}', '⏳ ᴘʟᴀɴ ᴅᴜʀᴀᴛɪᴏɴ: {plan}', NOTICE_LINE,
  '🔑 ᴋᴇʏ: {masked_key}', '🕒 ᴅᴇʟɪᴠᴇʀᴇᴅ: {time}', NOTICE_LINE, '💎 ᴛʜᴀɴᴋ ʏᴏᴜ ꜰᴏʀ ᴄʜᴏᴏꜱɪɴɢ {shop}!'].join('\n\n');
/** A second ready-made message, laid out like a receipt (owner's sample, 2027-01-01). The bot owner may change every line of it. */
export const CARD_TEXT = ['🎉 𝗞𝗘𝗬 𝗗𝗘𝗟𝗜𝗩𝗘𝗥𝗬 𝗦𝗨𝗖𝗖𝗘𝗦𝗦𝗙𝗨𝗟', NOTICE_LINE, '├ 👤 User Name: {masked_name}', '└ 🆔 User ID: {user_id}', '', '├ 🛒 Product: {product}', '├ ⏳ Plan: {plan}',
  '├ 📅 Date & Time: {time}', '├ 💰 Amount: {price}', '└ 🔑 License Key: {masked_key}', NOTICE_LINE, '🛡️ We appreciate your trust.', '🚀 Enjoy your purchase!'].join('\n');
/** What the bot owner may write in the message; each is replaced when a purchase is announced. */
export const NOTICE_FIELDS = ['name', 'masked_name', 'username', 'user_id', 'product', 'plan', 'price', 'shop', 'masked_key', 'time'];
export const MAX_BUTTONS = 2;
/**
 * The colours a bot owner may give a button. Telegram itself paints only red, green and blue buttons (its "style" of a button);
 * it has no yellow, so a yellow button carries a 🟡 before its name instead. A button without a colour looks as Telegram draws it.
 */
export const BUTTON_COLORS = ['red', 'green', 'blue', 'yellow'];
const BUTTON_STYLE = { red: 'danger', green: 'success', blue: 'primary' };
/** An announcement that could not go out for this long is dropped: old news is not sent late. */
export const NOTICE_MAX_AGE_MS = 30 * 60000;

const USERNAME = /^@?[A-Za-z][A-Za-z0-9_]{3,31}$/;
const GROUP = /^(-?\d{5,16}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;
const buttonSchema = z.object({ label: z.string().trim().min(1, 'Give every button a name').max(40), kind: z.enum(['bot', 'dm', 'link']), value: z.string().trim().max(200), color: z.enum(BUTTON_COLORS).optional() }).strict();
const notifySchema = z.object({ broadcast_on: z.boolean(), group_on: z.boolean(), text: z.string().trim().max(1000), group_chat: z.string().trim().max(64),
  group_topic: z.string().trim().max(12), channel_on: z.boolean().optional(), channel_chat: z.string().trim().max(200).optional(), buttons: z.array(buttonSchema).max(MAX_BUTTONS, `At most ${MAX_BUTTONS} buttons`) }).strict();

const isHttps = value => { try { return new URL(value).protocol === 'https:'; } catch { return false; } };

/**
 * A channel as Telegram addresses it, from what people paste: @name, -100…, or the link of the channel or of one of its posts
 * (t.me/name, t.me/c/1234567890/5). '' when it is none of these; an invite link (t.me/+…) names no channel a bot can write to.
 */
export function channelChat(typed) {
  const v = String(typed).trim();
  const link = v.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(.+)$/i);
  if (!link) return GROUP.test(v) ? v : '';
  const hidden = link[1].match(/^c\/(\d{5,13})(?:\/\d+)*\/?(?:\?.*)?$/);
  if (hidden) return `-100${hidden[1]}`;
  const open = link[1].match(/^(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})(?:\/\d+)?\/?(?:\?.*)?$/);
  return open ? `@${open[1]}` : '';
}

/**
 * Checks what the bot owner typed and returns it ready to save. Throws a 400 that says what to fix.
 * `before` is what is saved now: a website from before channels does not send the channel, and its save must not clear it.
 */
export function cleanNotify(input, before = { channel_on: false, channel_chat: '' }) {
  const v = { channel_on: before.channel_on, channel_chat: before.channel_chat, ...notifySchema.parse(input) };
  const channel = channelChat(v.channel_chat);
  if (v.channel_chat && !channel) throw new ApiError(400, 'Channel must look like @channelname, -1001234567890, or a link to one of its posts');
  if ((v.broadcast_on || v.group_on || v.channel_on) && !v.text) throw new ApiError(400, 'Write the purchase message first');
  if (v.group_chat && !GROUP.test(v.group_chat)) throw new ApiError(400, 'Group ID must look like -1001234567890, or @groupusername for a public group');
  if (v.group_topic && !/^[1-9]\d{0,9}$/.test(v.group_topic)) throw new ApiError(400, 'Topic ID must be a number');
  if (v.group_on && !v.group_chat) throw new ApiError(400, 'Enter the Group ID first');
  if (v.channel_on && !channel) throw new ApiError(400, 'Enter the channel first');
  if (v.group_on && v.channel_on && sameChat(v.group_chat, channel)) throw new ApiError(400, 'The group and the channel are the same chat, so every purchase would be posted there twice. Switch one of them off, or enter a different chat.');
  return { ...v, channel_chat: channel, buttons: checkButtons(v.buttons) };
}
function checkButtons(buttons) {
  return buttons.map(b => {
    const color = b.color ? { color: b.color } : {};
    if (b.kind === 'bot') return { label: b.label, kind: b.kind, value: '', ...color };
    if (b.kind === 'dm') {
      if (!USERNAME.test(b.value)) throw new ApiError(400, `Button "${b.label}": enter a Telegram username like @yourname`);
      return { label: b.label, kind: b.kind, value: `@${b.value.replace(/^@/, '')}`, ...color };
    }
    if (!isHttps(b.value)) throw new ApiError(400, `Button "${b.label}": the link must start with https://`);
    return { label: b.label, kind: b.kind, value: b.value, ...color };
  });
}
/** The same button rules for a message that is not a purchase notification (a broadcast): at most MAX_BUTTONS, each complete. */
export const cleanButtons = input => checkButtons(z.array(buttonSchema).max(MAX_BUTTONS, `At most ${MAX_BUTTONS} buttons`).parse(input ?? []));

/** Whether two saved chats are one and the same Telegram chat, however each was typed (with or without the minus or "-100", @Name in any case). */
export function sameChat(a, b) {
  const spell = chat => groupChatTries(chat).map(id => String(id).toLowerCase());
  const other = new Set(spell(b));
  return Boolean(String(a).trim() && String(b).trim()) && spell(a).some(id => other.has(id));
}

/** What is saved for a bot, with every field present. A bot that never saved a message gets the starter text. */
export function savedNotify(bot) {
  const n = bot?.notify && typeof bot.notify === 'object' ? bot.notify : {};
  return { broadcast_on: n.broadcast_on === true, group_on: n.group_on === true, text: typeof n.text === 'string' ? n.text : DEFAULT_TEXT,
    group_chat: typeof n.group_chat === 'string' ? n.group_chat : '', group_topic: typeof n.group_topic === 'string' ? n.group_topic : '',
    channel_on: n.channel_on === true, channel_chat: typeof n.channel_chat === 'string' ? n.channel_chat : '',
    buttons: Array.isArray(n.buttons) ? n.buttons.slice(0, MAX_BUTTONS) : [] };
}

/**
 * Why a real purchase is not announced with these saved settings, or '' when it is. `where` is the test that was just sent
 * ('group', 'channel' or 'me'): a test goes out even while its switch is off, so the owner is told when only the test works.
 */
export function notifyOffReason(cfg, where) {
  if (where === 'group' && !cfg.group_on) return 'The test arrived, but "Send to a group or topic" is switched off, so real purchases are not sent to this group. Turn it on and press Save.';
  if (where === 'channel' && !cfg.channel_on) return 'The test arrived, but "Send to a channel" is switched off, so real purchases are not posted in this channel. Turn it on and press Save.';
  if (where === 'me' && !cfg.broadcast_on) {
    const to = [cfg.group_on ? 'group' : '', cfg.channel_on ? 'channel' : ''].filter(Boolean).join(' and your ');
    return to ? `The test arrived. "Broadcast to all bot users" is switched off, so real purchases go to your ${to} only.`
      : 'The test arrived, but "Broadcast to all bot users", "Send to a group or topic" and "Send to a channel" are all switched off, so real purchases are not announced. Turn one on and press Save.';
  }
  return '';
}

/** Where a button leads: this bot (opens it and presses Start), a chat with a username, or the owner's own link. '' when it cannot be built. */
export function buttonUrl(button, bot) {
  if (button.kind === 'bot') return bot.bot_username ? `https://t.me/${bot.bot_username}?start=shop` : '';
  if (button.kind === 'dm') return `https://t.me/${String(button.value).replace(/^@/, '')}`;
  return String(button.value);
}
/** A button's name and Telegram style in a chosen colour: the one place a colour becomes what Telegram is sent. */
export const buttonLook = (label, color) => ({ text: color === 'yellow' ? `🟡 ${label}` : label, ...(BUTTON_STYLE[color] ? { style: BUTTON_STYLE[color] } : {}) });
/** The Telegram link buttons under the message, side by side, each in the colour its owner chose. */
export const noticeButtons = (cfg, bot) => cfg.buttons.map(b => ({ ...buttonLook(b.label, b.color), url: buttonUrl(b, bot) })).filter(b => b.url);

/** Puts the purchase into the owner's message. A {word} that is not one of NOTICE_FIELDS stays as typed. */
export function renderNotice(template, values) {
  // A value never starts a text style of its own (plainValue); only what the owner wrote does.
  return String(template).replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? plainValue(values[key]) : all)).slice(0, 1500);
}
/** A key with everything but its last 3 characters starred, so an announcement never gives a key away. */
export function maskKey(key) {
  const k = String(key ?? '').trim();
  return k.length < 6 ? '*'.repeat(8) : `${'*'.repeat(Math.min(Math.max(k.length - 3, 6), 22))}${k.slice(-3)}`;
}
/** Delivery time as the message shows it, in India time: 2026-12-15 17:24:54. */
export function noticeTime(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(date)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
/** A customer's Telegram ID with its middle hidden: 85****57. */
export const maskId = id => { const v = String(id ?? ''); return v.length < 6 ? '****' : `${v.slice(0, 2)}****${v.slice(-2)}`; };
/** The values for one purchase. `item` is "Product — Plan" as saved with the purchase. */
export function noticeValues(bot, user, purchase) {
  const item = String(purchase.item ?? ''); const cut = item.lastIndexOf(' — ');
  const name = String(user?.name || 'Someone').slice(0, 60);
  return { name, masked_name: maskName(name), username: user?.username ? `@${user.username}` : name, user_id: maskId(purchase.tg_user_id),
    product: cut < 0 ? item : item.slice(0, cut), plan: cut < 0 ? '' : item.slice(cut + 3), price: rupees(purchase.price_paise),
    shop: String(bot.settings?.store_display_name || bot.name || ''), masked_key: maskKey(purchase.key_text), time: noticeTime(purchase.settled_at ?? new Date()) };
}
/** The same message with a made-up buyer, for the Send test button. */
export const sampleNotice = (cfg, bot) => renderNotice(cfg.text, noticeValues(bot, { name: 'Rahul', username: 'rahul' }, { tg_user_id: 8512345657, item: 'Sample Product — 7 Days', price_paise: 19900, key_text: 'SAMPLE-KEY-1234-5678-9D35' }));

// Set when an announcement was queued, so the runtime sends it right away instead of waiting for its next round.
let fresh = false;
export const takeFresh = () => { const was = fresh; fresh = false; return was; };

/**
 * Called inside the step that marks a purchase delivered. Queues the announcements the bot owner switched on.
 * It runs behind a savepoint and never throws: a problem here must not undo the delivery of the key.
 */
/**
 * Why a delivered key is not announced with these saved settings, in the bot owner's words, or '' when it is.
 * Empty too while the admin has not opened the feature: the owner cannot see it then, so there is nothing to tell.
 */
export function noNoticeReason(bot, cfg = savedNotify(bot)) {
  if (!bot?.notify_allowed) return '';
  if (!cfg.broadcast_on && !cfg.group_on && !cfg.channel_on) return '"Broadcast to all bot users", "Send to a group or topic" and "Send to a channel" were all switched off when it was sold.';
  if (!cfg.text) return 'The purchase message was empty when it was sold.';
  if (!cfg.broadcast_on && !(cfg.group_on && cfg.group_chat) && !(cfg.channel_on && cfg.channel_chat)) return 'No Group ID or channel was saved when it was sold.';
  return '';
}
/** Queues the announcements of one delivered purchase. Returns { queued, why }: `why` says why none was made, '' otherwise. */
export async function queueNotices(client, purchase) {
  await client.query('SAVEPOINT purchase_notice');
  try {
    const bot = (await client.query('SELECT id,name,bot_username,settings,notify_allowed,notify FROM hosted_bots WHERE id=$1', [purchase.bot_id])).rows[0];
    const cfg = savedNotify(bot);
    let queued = 0;
    const why = noNoticeReason(bot, cfg);
    if (!why) {
      const user = (await client.query('SELECT name,username FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, purchase.tg_user_id])).rows[0];
      const body = renderNotice(cfg.text, noticeValues(bot, user, purchase));
      const buttons = JSON.stringify(noticeButtons(cfg, bot));
      const add = (kind, chat, topic) => client.query(`INSERT INTO bot_purchase_notices(id,bot_id,purchase_id,kind,body,buttons,chat,topic,buyer) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(purchase_id,kind) DO NOTHING`, [randomUUID(), bot.id, purchase.id, kind, body, buttons, chat, topic, purchase.tg_user_id]);
      if (cfg.broadcast_on) queued += (await add('broadcast', '', null)).rowCount;
      if (cfg.group_on && cfg.group_chat) queued += (await add('group', cfg.group_chat, cfg.group_topic || null)).rowCount;
      // One chat gets one message: a channel that is the very chat the group message goes to is not posted in a second time.
      const twice = cfg.group_on && cfg.group_chat && sameChat(cfg.group_chat, cfg.channel_chat);
      if (cfg.channel_on && cfg.channel_chat && !twice) queued += (await add('channel', cfg.channel_chat, null)).rowCount;
    }
    await client.query('RELEASE SAVEPOINT purchase_notice');
    if (queued) fresh = true;
    return { queued, why };
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT purchase_notice').catch(() => {});
    console.error(`bot_purchase_notice_failed ${purchase.id} ${error.message}`);
    return { queued: 0, why: 'The purchase message could not be prepared. Tell the admin.' };
  }
}

/** A message as Telegram wants it: the owner's words as written (tgPremium reads their text styles, rich-text.js) with the link buttons under it. */
export const noticeMessage = (chatId, body, buttons, topic) => ({ chat_id: chatId, ...(topic ? { message_thread_id: Number(topic) } : {}), text: body,
  link_preview_options: { is_disabled: true }, ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}) });
/** A group or channel is addressed by its number, a public one also by @username. */
export const groupChatId = chat => (/^-?\d+$/.test(String(chat)) ? Number(chat) : String(chat));
/**
 * The IDs to try for a group, in order. People often copy a group's number without its "-100" start or without the minus,
 * and Telegram then answers "chat not found"; the other spellings of the same number are tried before giving up.
 */
export function groupChatTries(chat) {
  const typed = String(chat).trim();
  if (!/^-?\d+$/.test(typed)) return [typed];
  const digits = typed.replace(/^-/, '');
  return [...new Set([`-${digits}`, ...(digits.startsWith('100') ? [] : [`-100${digits}`])])];
}
/** Sends one message to a group or channel, trying each spelling of its ID while Telegram says it knows no such chat. Returns the ID that worked. */
export async function sendToGroup(send, chat) {
  const tries = groupChatTries(chat);
  for (const [i, id] of tries.entries()) {
    try { await send(groupChatId(id)); return id; }
    catch (error) { if (i === tries.length - 1 || !/chat not found/i.test(String(error?.description ?? ''))) throw error; }
  }
  return String(chat);
}
/** What to check, for the answer Telegram gave when a group message was refused. */
export const groupHint = said => (/chat not found/i.test(said)
  ? 'Telegram does not know this group for your bot: add THIS bot (the shop bot, not another one) to the group, then send /id in the group and copy the Group ID exactly, with the minus sign and -100.'
  : 'Check the Group ID and that the bot is a member of the group and may send messages there.');
/** The same for a channel, where a bot may only write as one of its admins. */
export const channelHint = said => (/chat not found/i.test(said)
  ? 'Telegram does not know this channel for your bot: open the channel, add THIS bot (the shop bot, not another one) under Administrators, and check the channel name or ID.'
  : 'Check that the bot is an administrator of the channel with the right to post messages.');
