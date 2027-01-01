// Owner's rule (2026-12-30): a normal emoji a bot shows becomes a premium (Telegram custom) emoji only where the main admin chose
// which saved premium emoji stands for it (emoji_choices, Admin → Telegram bots → Emoji design); every other emoji stays normal.
// Nothing is picked by itself: the first saved emoji Telegram tied to a normal one used to be taken, which put logos into alerts.
// It is done here, at the one place every message of a hosted bot passes (runtime.js `call`), so no screen has to ask for it. In a
// text the normal emoji stays inside the premium one as its stand-in, so a bot whose maker has no Telegram Premium shows exactly
// the normal emojis, with the rest of the message the same.
import { hasStyle, richHtml, richPlain } from './rich-text.js';
import { tg } from './telegram.js';

const TTL_MS = 30000;        // how long the list is trusted before it is read again
const BLOCKED_MS = 600000;   // how long a bot Telegram refused premium button icons for is left without them
const MAX_PER_MESSAGE = 100; // Telegram's limit of premium emojis in one message
const books = new WeakMap(); // pool -> { at, book }
const blocked = new Map();   // bot id -> until when

// One emoji as a person sees it: a flag, a keycap, or a picture with its skin tone and joined parts.
const PART = '\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?';
const EMOJI = `(?:\\p{Regional_Indicator}{2}|[0-9#*]\\uFE0F?\\u20E3|${PART}(?:\\u200D${PART})*)`;
const EVERY = new RegExp(EMOJI, 'gu');
const FIRST = new RegExp(`^(\\s*)(${EMOJI})\\s*`, 'u');
const ONE = new RegExp(`^${EMOJI}$`, 'u');
const key = emoji => String(emoji).replace(/\uFE0F/g, '');
/** One emoji as it is compared: without its invisible "picture" mark. */
export const emojiKey = key;
/** True when the text is exactly one emoji. */
export const isOneEmoji = text => ONE.test(String(text));
/** Every different emoji of a text, in the order they first appear. */
export const emojisIn = text => { const seen = new Map(); for (const found of String(text).match(EVERY) ?? []) if (!seen.has(key(found))) seen.set(key(found), found); return [...seen.values()]; };

/** The premium emoji the main admin chose for each normal emoji: Map<normal emoji, Telegram emoji ID>. */
export async function premiumBook(pool) {
  const have = books.get(pool);
  if (have && Date.now() - have.at < TTL_MS) return have.book;
  const rows = (await pool.query('SELECT normal,emoji_id FROM emoji_choices')).rows;
  const book = new Map(rows.map(r => [key(r.normal), r.emoji_id]));
  books.set(pool, { at: Date.now(), book });
  return book;
}
/** The choices or the shared list changed: read them again for the next message. */
export const forgetPremiumBook = pool => { books.delete(pool); tokenBooks.clear(); };

/** Telegram refused this bot's premium button icons: leave them out for a while instead of sending every message twice. */
export const blockIcons = botId => { blocked.set(botId, Date.now() + BLOCKED_MS); };
export const iconsBlocked = botId => { const until = blocked.get(botId); if (!until) return false; if (until > Date.now()) return true; blocked.delete(botId); return false; };

/** A text in Telegram HTML with every normal emoji that has a premium one turned into it. Emojis inside code, and ones already premium, are left alone. */
export function premiumHtml(html, book) {
  const text = String(html);
  if (!book?.size) return text;
  let left = MAX_PER_MESSAGE - (text.match(/<tg-emoji\b/gi)?.length ?? 0);
  let skip = 0;   // how deep inside <code>, <pre> or <tg-emoji> we are
  return text.split(/(<[^>]*>)/).map(part => {
    if (part.startsWith('<')) {
      const tag = part.match(/^<(\/?)\s*(code|pre|tg-emoji)\b/i);
      if (tag) skip = Math.max(0, skip + (tag[1] ? -1 : 1));
      return part;
    }
    if (skip || left <= 0) return part;
    return part.replace(EVERY, found => {
      const id = left > 0 ? book.get(key(found)) : null;
      if (!id) return found;
      left -= 1;
      return `<tg-emoji emoji-id="${id}">${found}</tg-emoji>`;
    });
  }).join('');
}

/** Which normal emojis of a text have a premium one saved and which have none, each once: what an owner needs to see why an emoji stayed normal. */
export function premiumCheck(text, book) {
  const used = new Set(); const missing = new Set();
  for (const found of String(text).match(EVERY) ?? []) (book?.get(key(found)) ? used : missing).add(found);
  return { used: [...used], missing: [...missing] };
}

// A button name cannot hold a premium emoji; Telegram draws one before the name instead. So the emoji a name starts with moves there.
function premiumButton(button, book) {
  if (typeof button?.text !== 'string' || button.icon_custom_emoji_id) return button;
  const m = button.text.match(FIRST);
  const id = m ? book.get(key(m[2])) : null;
  const rest = m ? button.text.slice(m[0].length) : '';
  return id && rest ? { ...button, text: `${m[1]}${rest}`, icon_custom_emoji_id: id } : button;
}

// A message sent as plain text (an admin alert, a purchase notification: what a person typed is never read as formatting) can
// only show a premium emoji as HTML, so it is escaped first and reads exactly the same. Only these methods take formatted text;
// a pop-up (answerCallbackQuery) cannot show premium emojis at all.
const FORMATTED = new Set(['sendMessage', 'editMessageText', 'sendPhoto', 'sendVideo', 'sendAnimation', 'sendDocument', 'editMessageCaption']);
const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One Bot API request with premium emojis in its text, its caption and before its button names. Returns the same object when nothing changed.
 *  `icons: false` leaves the buttons as they are. With `method`, a plain-text message of a method that takes formatting gets them too. */
export function premiumEverywhere(body, book, { icons = true, method = '' } = {}) {
  if (!book?.size || !body || typeof body !== 'object') return body;
  let out = body;
  for (const [field, marks] of [['text', 'entities'], ['caption', 'caption_entities']]) {
    if (typeof body[field] !== 'string') continue;
    if (body.parse_mode === 'HTML') {
      const next = premiumHtml(body[field], book);
      if (next !== body[field]) out = { ...out, [field]: next };
    } else if (!body.parse_mode && !body[marks] && FORMATTED.has(method)) {
      const safe = escapeHtml(body[field]); const next = premiumHtml(safe, book);
      if (next !== safe) out = { ...out, [field]: next, parse_mode: 'HTML' };
    }
  }
  const rows = body.reply_markup?.inline_keyboard;
  if (icons && Array.isArray(rows)) {
    let changed = false;
    const next = rows.map(row => (Array.isArray(row) ? row.map(b => { const p = premiumButton(b, book); if (p !== b) changed = true; return p; }) : row));
    if (changed) out = { ...out, reply_markup: { ...body.reply_markup, inline_keyboard: next } };
  }
  return out;
}

// Owner's rule (2026-12-30): a bot owner may put any saved premium emoji into a message he writes himself (a broadcast, the purchase
// message), and the main admin into an alert he designs. It is written as {e<n>}, the emoji's short number, exactly as in a design.
// Such a message is plain text, so it is escaped first and reads the same; without Telegram Premium the normal emoji shows instead.
const TOKEN = /\{e(\d{1,6})\}/g;
const tokenBooks = new Map();   // "<bot id>:<numbers>" -> { at, book }
/** The saved emojis a text names, by short number: the shared list, and this bot's own older numbers. Map<n, { id, fallback }>. */
export async function tokenBook(pool, botId, numbers) {
  const at = `${botId ?? ''}:${numbers.join(',')}`;
  const have = tokenBooks.get(at);
  if (have && have.pool === pool && Date.now() - have.at < TTL_MS) return have.book;
  const rows = (await pool.query('SELECT n,emoji_id,fallback FROM shared_emojis WHERE n=ANY($2::int[]) UNION ALL SELECT n,emoji_id,fallback FROM bot_emojis WHERE bot_id=$1 AND n=ANY($2::int[])', [botId, numbers])).rows;
  const book = new Map(rows.map(r => [Number(r.n), { id: r.emoji_id, fallback: r.fallback || '⭐' }]));
  if (tokenBooks.size > 200) tokenBooks.clear();
  tokenBooks.set(at, { pool, at: Date.now(), book });
  return book;
}
const typedFields = body => [['text', 'entities'], ['caption', 'caption_entities']].filter(([field]) => typeof body?.[field] === 'string');
// A plain-text message of a method that takes formatting: what a person wrote, not yet read as anything.
const written = (body, method) => FORMATTED.has(method) && !body?.parse_mode && !typedFields(body).some(([, marks]) => body[marks]);
/** The short numbers a plain-text message names as {e<n>}; none for a message that is formatted already, or of a method that takes no formatting. */
export function tokenNumbers(body, method) {
  if (!written(body, method)) return [];
  return [...new Set(typedFields(body).flatMap(([field]) => [...body[field].matchAll(TOKEN)].map(m => Number(m[1]))))].sort((a, b) => a - b);
}
/** Whether a plain-text message uses a text style (bold, monospace, a quote …: rich-text.js). */
export const styledText = (body, method) => written(body, method) && typedFields(body).some(([field]) => hasStyle(body[field]));
/**
 * A written plain-text message, twice: `rich` shows its text styles and each named emoji as the premium emoji (as HTML, everything
 * else escaped), `plain` is the same words without styles and with the normal emoji that stands in, for a bot Telegram refuses.
 * A number that is not saved shows nothing.
 */
export function tokenBodies(body, book) {
  const rich = { ...body, parse_mode: 'HTML' }; const plain = { ...body };
  for (const [field] of typedFields(body)) {
    rich[field] = richHtml(body[field]).replace(TOKEN, (all, n) => { const e = book.get(Number(n)); return e ? `<tg-emoji emoji-id="${e.id}">${escapeHtml(e.fallback)}</tg-emoji>` : ''; });
    plain[field] = richPlain(body[field]).replace(TOKEN, (all, n) => book.get(Number(n))?.fallback ?? '');
  }
  return { rich, plain };
}

/**
 * Sends one Bot API request with premium emojis put in, and the untouched request as the fallback when Telegram refuses it.
 * Every message a bot sends goes through here: the shop bot's own (runtime.js `call`), an admin alert through the owner's alert
 * bot, and a trial message from the website. `botId` remembers a bot Telegram refused premium button icons for, and names the bot
 * whose own older emoji numbers a {e<n>} may mean.
 */
export async function tgPremium(pool, fetcher, token, method, body, { botId = null } = {}) {
  const has = typeof body?.text === 'string' || typeof body?.caption === 'string' || Array.isArray(body?.reply_markup?.inline_keyboard);
  if (!has) return tg(fetcher, token, method, body);
  // The text styles and the emojis its writer named as {e<n>} first. The emoji list not being readable must never stop a message.
  const numbers = tokenNumbers(body, method);
  const named = numbers.length || styledText(body, method) ? tokenBodies(body, numbers.length ? await tokenBook(pool, botId, numbers).catch(() => new Map()) : new Map()) : null;
  const safe = named?.plain ?? body;
  const book = await premiumBook(pool).catch(() => null);
  const rich = premiumEverywhere(named?.rich ?? body, book, { icons: botId === null || !iconsBlocked(botId), method });
  if (rich === safe) return tg(fetcher, token, method, safe);
  // Icons are only to blame when this request added some: a refused emoji in the text leaves the buttons' icons on.
  const addedIcons = rich.reply_markup !== safe.reply_markup;
  return tg(fetcher, token, method, rich, { fallback: safe, onFallback: () => { if (addedIcons && botId !== null) blockIcons(botId); } });
}
