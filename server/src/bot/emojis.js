// A bot owner's own premium (Telegram custom) emojis. The owner sends them to their own bot from the bot admin account and the bot
// keeps them for that bot only; the website then offers them for the bot's texts, buttons, products and categories.
// Telegram shows a premium emoji only for bots it allows to use them (the bot owner's Telegram account has Premium); everywhere
// else the customer sees the normal emoji saved beside it, so a text never breaks.
import { transaction } from '../db/pool.js';
import { escapeHtml } from './format.js';
import { BACK_MENU, send } from './ui.js';

export const MAX_EMOJIS = 150;
const MAX_PER_MESSAGE = 30;
const MAX_IMAGE = 40000;   // bytes; Telegram's emoji pictures are a few KB
const TOKEN = /\{e(\d{1,6})\}/g;

const cleanFallback = raw => String(raw ?? '').replace(/[<>&{}\s]/g, '').slice(0, 16) || '⭐';

/** The premium emojis in a message, each once, with the normal emoji that stands in for it. */
export function emojisInMessage(msg) {
  const out = new Map();
  for (const [text, entities] of [[msg?.text, msg?.entities], [msg?.caption, msg?.caption_entities]]) {
    for (const e of Array.isArray(entities) ? entities : []) {
      const id = String(e?.custom_emoji_id ?? '');
      if (e?.type !== 'custom_emoji' || !/^\d{1,30}$/.test(id) || out.has(id)) continue;
      out.set(id, { id, fallback: cleanFallback(String(text ?? '').slice(e.offset, e.offset + e.length)) });
    }
  }
  return [...out.values()].slice(0, MAX_PER_MESSAGE);
}

function imageType(bytes) {
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  return '';
}
// Telegram's small still picture of each emoji, for the website. An emoji whose picture cannot be fetched is saved without one.
async function pictures(ctx, ids) {
  const out = new Map();
  let stickers;
  try { stickers = await ctx.tg('getCustomEmojiStickers', { custom_emoji_ids: ids }); } catch { return out; }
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
  const list = Array.isArray(stickers) ? stickers : [];
  for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(one));
  return out;
}

/** Saves the emojis this bot does not have yet. Returns how many were added, were already there, and found no room. */
export async function storeEmojis(ctx, found) {
  const have = new Set((await ctx.pool.query('SELECT emoji_id FROM bot_emojis WHERE bot_id=$1', [ctx.bot.id])).rows.map(r => r.emoji_id));
  const fresh = found.filter(f => !have.has(f.id));
  const take = fresh.slice(0, Math.max(0, MAX_EMOJIS - have.size));
  let added = 0;
  if (take.length) {
    const pics = await pictures(ctx, take.map(f => f.id));
    await transaction(ctx.pool, async client => {
      for (const f of take) {
        const pic = pics.get(f.id);
        // The bot's row is locked by the counter update, so two messages at once cannot get the same number.
        const n = (await client.query('UPDATE hosted_bots SET emoji_seq=emoji_seq+1 WHERE id=$1 RETURNING emoji_seq', [ctx.bot.id])).rows[0].emoji_seq;
        added += (await client.query('INSERT INTO bot_emojis(bot_id,n,emoji_id,fallback,image,image_type) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
          [ctx.bot.id, n, f.id, f.fallback, pic?.bytes ?? null, pic?.type ?? ''])).rowCount;
      }
    });
  }
  return { added, already: found.length - fresh.length, full: fresh.length - take.length };
}

/** The bot admin sent premium emojis to the bot: keep them and say what happened. */
export async function keepEmojis(ctx, found) {
  const r = await storeEmojis(ctx, found);
  const s = n => `${n} premium emoji${n === 1 ? '' : 's'}`;
  const lines = [];
  if (r.added) lines.push(`✅ <b>${s(r.added)} saved.</b>`);
  if (r.already) lines.push(`ℹ️ ${s(r.already)} ${r.already === 1 ? 'was' : 'were'} saved before.`);
  if (r.full) lines.push(`⚠️ ${s(r.full)} not saved: your list is full (${MAX_EMOJIS}). Remove some on the website first.`);
  if (r.added) lines.push('', 'Open <b>Manage My Shop → Design</b> on the website to put them in your texts and on your buttons.');
  return send(ctx, lines.join('\n'), [BACK_MENU]);
}

/** This bot's emojis by their short number: Map<n, { id, fallback }>. */
export async function emojiBook(pool, botId) {
  const rows = (await pool.query('SELECT n,emoji_id,fallback FROM bot_emojis WHERE bot_id=$1', [botId])).rows;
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

/** The list as the website shows it, pictures included. */
export async function emojiView(pool, bot) {
  const rows = (await pool.query('SELECT n,emoji_id,fallback,image,image_type FROM bot_emojis WHERE bot_id=$1 ORDER BY n', [bot.id])).rows;
  return { max: MAX_EMOJIS, bot_username: bot.bot_username ?? '', admin_tg_id: String(bot.admin_telegram_id ?? ''),
    emojis: rows.map(r => ({ n: Number(r.n), id: r.emoji_id, fallback: r.fallback || '⭐', image: r.image && r.image_type ? `data:${r.image_type};base64,${Buffer.from(r.image).toString('base64')}` : '' })) };
}
