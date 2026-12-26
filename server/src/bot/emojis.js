// Premium (Telegram custom) emojis. A bot owner sends them to their own bot from the bot admin account and the bot keeps them in one
// list shared by every bot (shared_emojis): each emoji is stored once, and the website offers the whole list to every bot owner.
// Telegram shows a premium emoji only for bots it allows to use them (the bot owner's Telegram account has Premium); everywhere
// else the customer sees the normal emoji saved beside it, so a text never breaks.
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { escapeHtml } from './format.js';
import { TelegramError, tg } from './telegram.js';
import { BACK_MENU, blue, red, send, show } from './ui.js';

export const MAX_EMOJIS = 500;
const MAX_PER_MESSAGE = 100;   // Telegram allows at most 100 premium emojis in one message
const PAGE = 40;              // emojis on one page of the bot's own list
const MAX_IMAGE = 40000;   // bytes; Telegram's emoji pictures are a few KB
const TOKEN = /\{e(\d{1,6})\}/g;

const cleanFallback = raw => String(raw ?? '').replace(/[<>&{}\s]/g, '').slice(0, 16) || '⭐';

// Every premium emoji of a message once, and how many more times one of them came again in that same message.
function scan(msg) {
  const out = new Map(); let repeated = 0;
  for (const [text, entities] of [[msg?.text, msg?.entities], [msg?.caption, msg?.caption_entities]]) {
    for (const e of Array.isArray(entities) ? entities : []) {
      const id = String(e?.custom_emoji_id ?? '');
      if (e?.type !== 'custom_emoji' || !/^\d{1,30}$/.test(id)) continue;
      if (out.has(id)) { repeated += 1; continue; }
      out.set(id, { id, fallback: cleanFallback(String(text ?? '').slice(e.offset, e.offset + e.length)) });
    }
  }
  // A premium emoji sent on its own as a sticker counts too.
  const sticker = String(msg?.sticker?.custom_emoji_id ?? '');
  if (/^\d{1,30}$/.test(sticker) && !out.has(sticker)) out.set(sticker, { id: sticker, fallback: cleanFallback(msg.sticker.emoji) });
  return { list: [...out.values()].slice(0, MAX_PER_MESSAGE), repeated };
}
/** The premium emojis in a message, each once, with the normal emoji that stands in for it. */
export const emojisInMessage = msg => scan(msg).list;
/** How many premium emojis of a message are a second copy of one earlier in that same message. */
export const repeatsInMessage = msg => scan(msg).repeated;

function imageType(bytes) {
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  return '';
}
// Telegram's small still picture of each emoji, for the website. An emoji whose picture cannot be fetched is saved without one.
async function pictures(ctx, ids) {
  let stickers;
  try { stickers = await ctx.tg('getCustomEmojiStickers', { custom_emoji_ids: ids }); } catch { return new Map(); }
  return stickerPictures(ctx, Array.isArray(stickers) ? stickers : []);
}
// `atOnce` pictures are fetched side by side, and none is started once `forMs` has passed.
async function stickerPictures(ctx, list, atOnce = 6, forMs = Infinity) {
  const out = new Map(); const started = Date.now();
  const one = async s => {
    const fileId = s?.thumbnail?.file_id ?? (!s?.is_animated && !s?.is_video ? s?.file_id : null);
    if (!fileId || !s.custom_emoji_id) return;
    try {
      const file = await ctx.tg('getFile', { file_id: fileId });
      if (!file?.file_path || Number(file.file_size ?? 0) > MAX_IMAGE) return;
      const res = await ctx.fetcher(`https://api.telegram.org/file/bot${ctx.bot.bot_token}/${file.file_path}`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const bytes = Buffer.from(await res.arrayBuffer());
      const type = imageType(bytes);
      if (type && bytes.length <= MAX_IMAGE) out.set(String(s.custom_emoji_id), { bytes, type });
    } catch { /* saved without a picture */ }
  };
  for (let i = 0; i < list.length && Date.now() - started < forMs; i += atOnce) await Promise.all(list.slice(i, i + atOnce).map(one));
  return out;
}

/** Saves the emojis the shared list does not have yet. Returns how many were added, were already there, found no room, and the new total. `ctx.bot` is the bot whose admin sent them, or null for the main admin. */
export async function storeEmojis(ctx, found, fetchPictures = ids => pictures(ctx, ids)) {
  const have = new Set((await ctx.pool.query('SELECT emoji_id FROM shared_emojis WHERE emoji_id=ANY($1)', [found.map(f => f.id)])).rows.map(r => r.emoji_id));
  const fresh = found.filter(f => !have.has(f.id));
  const count = async db => Number((await db.query('SELECT count(*) AS n FROM shared_emojis')).rows[0].n);
  const take = fresh.slice(0, Math.max(0, MAX_EMOJIS - await count(ctx.pool)));
  let added = 0; let lost = 0;
  if (take.length) {
    const pics = await fetchPictures(take.map(f => f.id));
    await transaction(ctx.pool, async client => {
      // One writer at a time, so two bots saving at once cannot go over the limit.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('shared_emojis'))");
      const room = MAX_EMOJIS - await count(client);
      for (const f of take) {
        if (added >= room) break;
        const pic = pics.get(f.id);
        const put = (await client.query(`INSERT INTO shared_emojis(n,emoji_id,fallback,image,image_type,added_by_bot) VALUES (nextval('shared_emoji_seq'),$1,$2,$3,$4,$5) ON CONFLICT (emoji_id) DO NOTHING`,
          [f.id, f.fallback, pic?.bytes ?? null, pic?.type ?? '', ctx.bot?.id ?? null])).rowCount;
        added += put; lost += put ? 0 : 1;   // lost: another bot saved the same emoji a moment ago
      }
    });
  }
  const already = found.length - fresh.length + lost;
  return { added, already, full: found.length - already - added, total: await count(ctx.pool) };
}

/** The pack's name in a Telegram emoji pack link (https://t.me/addemoji/Name, tg://addemoji?set=Name) or the name by itself; '' when it is neither. */
export function packName(raw) {
  const text = String(raw ?? '').trim();
  const name = text.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/addemoji\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i)?.[1] ?? text.match(/^tg:(?:\/\/)?addemoji\?set=([^&#\s]+)/i)?.[1] ?? text;
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : '';
}
// Telegram answers only to a bot, and a pack is public, so any hosted bot can ask for it: a working one first, the next when its token is refused.
async function readPack(pool, fetcher, name) {
  const bots = (await pool.query('SELECT bot_token FROM hosted_bots ORDER BY token_problem,running DESC,created_at LIMIT 5')).rows;
  if (!bots.length) throw new ApiError(409, 'Telegram gives a pack only to a bot, and no bot is hosted here yet. Add a bot first, then load the pack.');
  for (const bot of bots) {
    try { return { bot, set: await tg(fetcher, bot.bot_token, 'getStickerSet', { name }) }; } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      if (error.status === 401 || error.status === 404) continue;   // this bot's token no longer works
      if (error.status === 400) throw new ApiError(400, 'Telegram has no emoji pack at this link. Copy the link again from Telegram.');
      if (error.status === 429) throw new ApiError(429, 'Telegram asks to wait a little. Try again in a minute.');
      throw new ApiError(502, 'Telegram could not be reached. Try again.');
    }
  }
  throw new ApiError(409, 'Telegram refused the tokens of the bots hosted here, so the pack could not be read. Fix a bot\'s token first.');
}
/** The main admin loads every emoji of a Telegram emoji pack into the shared list. Loading a pack again adds only what is new and fetches pictures that were missed. */
export async function loadEmojiPack(pool, fetcher, link) {
  const name = packName(link);
  if (!name) throw new ApiError(400, 'Paste an emoji pack link like https://t.me/addemoji/PackName');
  const { bot, set } = await readPack(pool, fetcher, name);
  const stickers = new Map((Array.isArray(set?.stickers) ? set.stickers : []).filter(s => /^\d{1,30}$/.test(String(s?.custom_emoji_id ?? ''))).map(s => [String(s.custom_emoji_id), s]));
  if (!stickers.size) throw new ApiError(400, 'This is a sticker pack, not a premium emoji pack. An emoji pack link has /addemoji/ in it.');
  const ctx = { pool, fetcher, bot: null, tg: (method, body) => tg(fetcher, bot.bot_token, method, body) };
  const photos = ids => stickerPictures({ ...ctx, bot }, ids.map(id => stickers.get(id)), 20, 20000);
  const bare = (await pool.query('SELECT emoji_id FROM shared_emojis WHERE emoji_id=ANY($1) AND image IS NULL', [[...stickers.keys()]])).rows.map(r => r.emoji_id);
  const saved = await storeEmojis(ctx, [...stickers].map(([id, s]) => ({ id, fallback: cleanFallback(s.emoji) })), photos);
  if (bare.length) for (const [id, pic] of await photos(bare)) await pool.query('UPDATE shared_emojis SET image=$2,image_type=$3 WHERE emoji_id=$1 AND image IS NULL', [id, pic.bytes, pic.type]);
  return { name, title: String(set.title ?? '').slice(0, 100) || name, found: stickers.size, ...saved, max: MAX_EMOJIS };
}

/** The bot admin sent premium emojis to the bot: keep them and say what happened. */
export async function keepEmojis(ctx, found, repeated = 0) {
  const r = await storeEmojis(ctx, found);
  const s = n => `${n} premium emoji${n === 1 ? '' : 's'}`;
  const dup = r.already + repeated;
  const lines = [r.added ? `✅ <b>${s(r.added)} saved (new).</b>` : '❌ <b>Nothing new was saved.</b>'];
  if (dup) lines.push(`♻️ ${dup} duplicate${dup === 1 ? '' : 's'} skipped${r.already ? `: ${s(r.already)} ${r.already === 1 ? 'was' : 'were'} saved before` : ''}${r.already && repeated ? ',' : repeated ? ':' : ''}${repeated ? ` ${repeated} repeated in this message` : ''}.`);
  if (r.full) lines.push(`⚠️ ${s(r.full)} not saved: the shared list is full (${MAX_EMOJIS}).`);
  lines.push(`📦 Total saved: <b>${r.total}</b> of ${MAX_EMOJIS} (one list shared by every shop).`);
  if (r.added) lines.push('', 'Open <b>Manage My Shop → Design</b> on the website to put them in your texts and on your buttons. Every other shop can use them too.');
  return send(ctx, lines.join('\n'), [[blue('Saved Emojis', 'aem')], BACK_MENU]);
}

/** The shared emoji list inside the bot, ${PAGE} on a page, oldest first. */
export async function emojiList(ctx, arg) {
  const total = Number((await ctx.pool.query('SELECT count(*) AS n FROM shared_emojis')).rows[0].n);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(pages, Math.max(1, /^\d{1,4}$/.test(String(arg)) ? Number(arg) : 1));
  const rows = (await ctx.pool.query('SELECT emoji_id,fallback FROM shared_emojis ORDER BY n LIMIT $1 OFFSET $2', [PAGE, (page - 1) * PAGE])).rows;
  const icons = rows.map(r => `<tg-emoji emoji-id="${r.emoji_id}">${escapeHtml(r.fallback || '⭐')}</tg-emoji>`);
  const grid = []; for (let i = 0; i < icons.length; i += 8) grid.push(icons.slice(i, i + 8).join(' '));
  const text = ['⭐ <b>SAVED EMOJIS</b> (shared by every shop)', `📦 ${total} of ${MAX_EMOJIS} saved · page ${page} of ${pages}`, '', ...(total ? grid : ['No emoji saved yet. Send premium emojis here to save them.'])].join('\n');
  const nav = [...(page > 1 ? [blue('◀ Previous', `aem:${page - 1}`)] : []), ...(page < pages ? [blue('Next ▶', `aem:${page + 1}`)] : [])];
  return show(ctx, text, [...(nav.length ? [nav] : []), [red('Back', 'adm')]]);
}

/** The emojis a bot's design can name, by short number: the shared list, plus this bot's own older numbers. Map<n, { id, fallback }>. */
export async function emojiBook(pool, botId) {
  const rows = (await pool.query('SELECT n,emoji_id,fallback FROM bot_emojis WHERE bot_id=$1 UNION ALL SELECT n,emoji_id,fallback FROM shared_emojis', [botId])).rows;
  return new Map(rows.map(r => [Number(r.n), { id: r.emoji_id, fallback: r.fallback || '⭐' }]));
}
/** True when a screen as its owner made it carries a premium emoji, so the bot's emojis must be read to show it. */
export const usesEmojis = look => Boolean(look?.custom) && (/\{e\d{1,6}\}/.test(look.text) || look.rows.some(row => row.some(b => b.icon)));
/** Turns every {e<n>} of a text (already safe HTML) into that premium emoji. A number the bot does not have shows nothing. */
export function emojiHtml(html, book) {
  return String(html).replace(TOKEN, (all, n) => { const e = book?.get(Number(n)); return e ? `<tg-emoji emoji-id="${e.id}">${escapeHtml(e.fallback)}</tg-emoji>` : ''; });
}
/** The premium emoji shown before a button's name, when the bot still has it. */
export const emojiIcon = (n, book) => { const e = n ? book?.get(Number(n)) : null; return e ? { icon_custom_emoji_id: e.id } : {}; };

// The shared list as one bot sees it: an emoji this bot had before the list was shared keeps the bot's own older number.
// Without a bot (the main admin's view) every emoji shows under its shared number.
const VIEW = `SELECT COALESCE(b.n,s.n) AS n,s.emoji_id,s.fallback,s.image,s.image_type
  FROM shared_emojis s LEFT JOIN bot_emojis b ON b.bot_id=$1 AND b.emoji_id=s.emoji_id ORDER BY s.n`;
/** The list as the website shows it, pictures included. `bot` is null for the main admin, the only one who may remove an emoji (`mine`). */
export async function emojiView(pool, bot) {
  const rows = (await pool.query(VIEW, [bot?.id ?? null])).rows;
  return { max: MAX_EMOJIS, shared: true, admin: !bot, bot_username: bot?.bot_username ?? '', admin_tg_id: String(bot?.admin_telegram_id ?? ''),
    emojis: rows.map(r => ({ n: Number(r.n), id: r.emoji_id, fallback: r.fallback || '⭐', mine: !bot, image: r.image && r.image_type ? `data:${r.image_type};base64,${Buffer.from(r.image).toString('base64')}` : '' })) };
}
/** The main admin removes emojis (by their shared numbers) from the list for every shop, all or none. Returns how many were there. */
export async function removeEmojis(pool, numbers) {
  return transaction(pool, async client => {
    const ids = (await client.query('DELETE FROM shared_emojis WHERE n=ANY($1::int[]) RETURNING emoji_id', [numbers])).rows.map(r => r.emoji_id);
    if (ids.length) await client.query('DELETE FROM bot_emojis WHERE emoji_id=ANY($1)', [ids]);
    return ids.length;
  });
}
