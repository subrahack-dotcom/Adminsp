// Premium (Telegram custom) emojis. A bot owner sends them to their own bot from the bot admin account and the bot keeps them in one
// list shared by every bot (shared_emojis): each emoji is stored once, and the website offers the whole list to every bot owner.
// Telegram shows a premium emoji only for bots it allows to use them (the bot owner's Telegram account has Premium); everywhere
// else the customer sees the normal emoji saved beside it, so a text never breaks.
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { escapeHtml } from './format.js';
import { writeSetting } from '../settings.js';
import { TelegramError, tg } from './telegram.js';
import { BACK_MENU, blue, red, send, show } from './ui.js';
import { emojiKey, forgetPremiumBook, isOneEmoji } from './auto-emojis.js';

// Owner's rule (2026-12-28): the main admin sets how many emojis the shared list holds, up or down. Lowering it removes nothing: the
// emojis already saved stay, and no new one is saved until the list is below the limit again.
// Owner's rule (2026-12-30): the limit is any whole number from 0 up, with no upper end, so the admin alone decides it.
export const DEFAULT_MAX_EMOJIS = 500;
export const EMOJI_LIMIT_LOW = 0;
export const EMOJI_LIMIT_HIGH = null;   // null: no upper end
const LIMIT_KEY = 'emoji_max';
/** How many emojis the shared list may hold now. */
export async function emojiMax(db) {
  const row = (await db.query('SELECT value FROM settings WHERE key=$1', [LIMIT_KEY])).rows[0];
  const n = (typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value)?.v;
  return Number.isSafeInteger(n) && n >= EMOJI_LIMIT_LOW ? n : DEFAULT_MAX_EMOJIS;
}
/** The main admin's new limit. */
export async function setEmojiMax(db, max) { await writeSetting(db, LIMIT_KEY, max); return max; }
const MAX_PER_MESSAGE = 100;   // Telegram allows at most 100 premium emojis in one message
const PAGE = 40;              // emojis on one page of the bot's own list
const MAX_IMAGE = 150000;   // bytes; Telegram's emoji pictures are a few KB, a still emoji shown as itself can be larger
const PACK_MS = 45000;      // how long a pack load may spend on pictures; what is left is fetched by "Fetch missing pictures"
const PICTURE_BATCH = 60;   // saved emojis one "Fetch missing pictures" call looks at
const PROBLEMS = 30;        // emojis one such call names with the reason they got no picture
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
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const TRIES = 3;   // how often one picture is asked for before it is left for "Fetch missing pictures"
// Telegram's description of each emoji (its sticker). One ID Telegram no longer knows must not lose the others, so a refused batch is asked one by one.
async function stickersOf(ctx, ids) {
  const ask = async list => { const r = await ctx.tg('getCustomEmojiStickers', { custom_emoji_ids: list }); return Array.isArray(r) ? r : []; };
  try { return await ask(ids); } catch (error) {
    if (!(error instanceof TelegramError) || error.status !== 400) throw error;
    if (ids.length < 2) return [];   // Telegram does not know this emoji any more
    const out = [];
    for (let i = 0; i < ids.length; i += 6) out.push(...(await Promise.all(ids.slice(i, i + 6).map(id => ask([id]).catch(() => [])))).flat());
    return out;
  }
}
// Telegram's small still picture of each emoji, for the website. An emoji whose picture cannot be fetched is saved without one.
async function pictures(ctx, ids, options = {}) {
  let stickers;
  try { stickers = await stickersOf(ctx, ids); } catch { return new Map(); }
  // An emoji Telegram did not describe at all has no picture to fetch.
  const known = new Set(stickers.map(s => String(s?.custom_emoji_id ?? '')));
  for (const id of ids) if (!known.has(id)) { options.none?.add(id); options.why?.set(id, GONE); }
  return stickerPictures(ctx, stickers, { until: Date.now() + 40000, ...options });
}
const GONE = 'Telegram does not know this emoji any more (its pack was removed)';
// `atOnce` pictures are fetched side by side, and none is started after `until`. A picture Telegram was too busy to give is asked for
// again (a pack asks for hundreds at once, and Telegram answers "retry after" to some). `none` collects the emojis that have no still
// picture at all, so nobody keeps asking for them. `why` collects, for every emoji left without a picture, the reason in plain words.
// An emoji has up to two still pictures: Telegram's small preview, and the emoji itself when it does not move. When Telegram refuses
// one of them for good (it answers 400 for some previews, every time), the other is tried before the emoji is given up.
async function stickerPictures(ctx, list, { atOnce = 6, until = Infinity, none = null, why = null } = {}) {
  const out = new Map(); let rest = 0;   // rest: the longest pause Telegram asked for in this round
  const one = async s => {
    const id = String(s?.custom_emoji_id ?? '');
    if (!id) return true;
    const files = [...new Set([s?.thumbnail?.file_id, !s?.is_animated && !s?.is_video ? s?.file_id : null].filter(Boolean))];
    let refused = 'Telegram has only a moving picture of it, and no still one';
    for (const fileId of files) {
      try {
        const file = await ctx.tg('getFile', { file_id: fileId });
        if (!file?.file_path) { refused = 'Telegram gave no picture file for it'; continue; }
        if (Number(file.file_size ?? 0) > MAX_IMAGE) { refused = `its picture is larger than ${MAX_IMAGE / 1000} KB`; continue; }
        const res = await ctx.fetcher(`https://api.telegram.org/file/bot${ctx.bot.bot_token}/${file.file_path}`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) {
          // 4xx: this file is not there for this bot, so waiting does not help; anything else is worth asking again.
          if (res.status >= 400 && res.status < 500 && res.status !== 429) { refused = `Telegram answered ${res.status} for its picture file`; continue; }
          why?.set(id, `Telegram answered ${res.status} for its picture file`);
          return false;
        }
        const bytes = Buffer.from(await res.arrayBuffer());
        const type = imageType(bytes);
        if (type && bytes.length <= MAX_IMAGE) { out.set(id, { bytes, type }); why?.delete(id); return true; }
        refused = type ? `its picture is larger than ${MAX_IMAGE / 1000} KB` : 'its picture is in a form the website cannot show';
      } catch (error) {
        const known = error instanceof TelegramError;
        if (known && error.status === 400) { refused = `Telegram said: ${String(error.description).slice(0, 120) || 'Bad Request'}`; continue; }
        const busy = known && error.status === 429;   // busy even when the pause asked for is 0 seconds
        rest = Math.max(rest, busy ? Number(error.description.match(/retry after (\d+)/i)?.[1] ?? 1) : 0);
        why?.set(id, busy ? 'Telegram asked to wait (too many requests)' : known ? `Telegram said: ${String(error.description).slice(0, 120) || 'no answer'}` : 'the picture took too long to download');
        return false;   // asked for again
      }
    }
    none?.add(id); why?.set(id, refused);
    return true;
  };
  const late = part => { for (const s of part) { const id = String(s?.custom_emoji_id ?? ''); if (id && !why?.has(id)) why?.set(id, 'time ran out before its turn came'); } };
  let todo = list.filter(Boolean);
  for (let round = 1; round <= TRIES && todo.length; round += 1) {
    const again = []; rest = 0;
    for (let i = 0; i < todo.length; i += atOnce) {
      const part = todo.slice(i, i + atOnce);
      if (Date.now() >= until) { again.push(...part); late(part); continue; }
      const done = await Promise.all(part.map(one));
      part.forEach((s, at) => { if (!done[at]) again.push(s); });
    }
    todo = again;
    if (todo.length && round < TRIES) { const pause = Math.min(5000, Math.max(400 * round, rest * 1000)); if (Date.now() + pause >= until) break; await wait(pause); }
  }
  return out;
}

/** Saves the emojis the shared list does not have yet, and fetches the picture of one that was saved before without it. An emoji is known by its Telegram ID, and the list holds each ID once (shared_emojis.emoji_id is UNIQUE), however it arrives. Returns how many were added, were already there, found no room, the new total and the limit. `ctx.bot` is the bot whose admin sent them, or null for the main admin. */
export async function storeEmojis(ctx, found, fetchPictures = ids => pictures(ctx, ids)) {
  const known = (await ctx.pool.query('SELECT emoji_id,(image IS NULL) AS bare FROM shared_emojis WHERE emoji_id=ANY($1)', [found.map(f => f.id)])).rows;
  const have = new Set(known.map(r => r.emoji_id));
  const bare = known.filter(r => r.bare).map(r => r.emoji_id);
  const fresh = found.filter(f => !have.has(f.id));
  const count = async db => Number((await db.query('SELECT count(*) AS n FROM shared_emojis')).rows[0].n);
  const max = await emojiMax(ctx.pool);
  const take = fresh.slice(0, Math.max(0, max - await count(ctx.pool)));
  let added = 0; let lost = 0;
  if (take.length || bare.length) {
    const pics = await fetchPictures([...take.map(f => f.id), ...bare]);
    for (const id of bare) { const pic = pics.get(id); if (pic) await ctx.pool.query('UPDATE shared_emojis SET image=$2,image_type=$3 WHERE emoji_id=$1 AND image IS NULL', [id, pic.bytes, pic.type]); }
    if (take.length) await transaction(ctx.pool, async client => {
      // One writer at a time, so two bots saving at once cannot go over the limit.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('shared_emojis'))");
      const room = max - await count(client);
      for (const f of take) {
        if (added >= room) break;
        const pic = pics.get(f.id);
        const put = (await client.query(`INSERT INTO shared_emojis(n,emoji_id,fallback,image,image_type,added_by_bot) VALUES (nextval('shared_emoji_seq'),$1,$2,$3,$4,$5) ON CONFLICT (emoji_id) DO NOTHING`,
          [f.id, f.fallback, pic?.bytes ?? null, pic?.type ?? '', ctx.bot?.id ?? null])).rowCount;
        added += put; lost += put ? 0 : 1;   // lost: another bot saved the same emoji a moment ago
      }
    });
  }
  if (added) forgetPremiumBook(ctx.pool);
  const already = found.length - fresh.length + lost;
  return { added, already, full: found.length - already - added, total: await count(ctx.pool), max };
}

/** The pack's name in a Telegram emoji pack link (https://t.me/addemoji/Name, tg://addemoji?set=Name) or the name by itself; '' when it is neither. */
export function packName(raw) {
  const text = String(raw ?? '').trim();
  const name = text.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/addemoji\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i)?.[1] ?? text.match(/^tg:(?:\/\/)?addemoji\?set=([^&#\s]+)/i)?.[1] ?? text;
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : '';
}
// Telegram answers only to a bot, and emojis are public, so any hosted bot can ask for them: a working one first, the next when its token is refused.
// `ask(bot)` does the asking; `nothing` is what to say when Telegram answers that the thing asked for does not exist.
async function withBot(pool, ask, nothing) {
  const bots = (await pool.query('SELECT bot_token FROM hosted_bots ORDER BY token_problem,running DESC,created_at LIMIT 5')).rows;
  if (!bots.length) throw new ApiError(409, 'Telegram gives emojis only to a bot, and no bot is hosted here yet. Add a bot first, then try again.');
  for (const bot of bots) {
    try { return { bot, result: await ask(bot) }; } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      if (error.status === 401 || error.status === 404) continue;   // this bot's token no longer works
      if (error.status === 400) throw new ApiError(400, nothing);
      if (error.status === 429) throw new ApiError(429, 'Telegram asks to wait a little. Try again in a minute.');
      throw new ApiError(502, 'Telegram could not be reached. Try again.');
    }
  }
  throw new ApiError(409, 'Telegram refused the tokens of the bots hosted here, so the emojis could not be read. Fix a bot\'s token first.');
}
const missingCount = async pool => Number((await pool.query('SELECT count(*) AS n FROM shared_emojis WHERE image IS NULL')).rows[0].n);
/** The main admin loads every emoji of a Telegram emoji pack into the shared list. Loading a pack again adds only what is new and fetches pictures that were missed. `missing` is how many emojis of this pack still have no picture. */
export async function loadEmojiPack(pool, fetcher, link) {
  const name = packName(link);
  if (!name) throw new ApiError(400, 'Paste an emoji pack link like https://t.me/addemoji/PackName');
  const { bot, result: set } = await withBot(pool, b => tg(fetcher, b.bot_token, 'getStickerSet', { name }), 'Telegram has no emoji pack at this link. Copy the link again from Telegram.');
  const stickers = new Map((Array.isArray(set?.stickers) ? set.stickers : []).filter(s => /^\d{1,30}$/.test(String(s?.custom_emoji_id ?? ''))).map(s => [String(s.custom_emoji_id), s]));
  if (!stickers.size) throw new ApiError(400, 'This is a sticker pack, not a premium emoji pack. An emoji pack link has /addemoji/ in it.');
  const ctx = { pool, fetcher, bot, tg: (method, body) => tg(fetcher, bot.bot_token, method, body) };
  const until = Date.now() + PACK_MS;
  const photos = ids => stickerPictures(ctx, ids.map(id => stickers.get(id)), { atOnce: 10, until });
  const saved = await storeEmojis({ ...ctx, bot: null }, [...stickers].map(([id, s]) => ({ id, fallback: cleanFallback(s.emoji) })), photos);
  const missing = Number((await pool.query('SELECT count(*) AS n FROM shared_emojis WHERE emoji_id=ANY($1) AND image IS NULL', [[...stickers.keys()]])).rows[0].n);
  return { name, title: String(set.title ?? '').slice(0, 100) || name, found: stickers.size, ...saved, missing };
}

/** How many saved emojis have no picture yet, of how many, and the limit of the list with the range the main admin may set it in. */
export async function pictureCount(pool) {
  return { missing: await missingCount(pool), total: Number((await pool.query('SELECT count(*) AS n FROM shared_emojis')).rows[0].n),
    max: await emojiMax(pool), max_low: EMOJI_LIMIT_LOW, max_high: EMOJI_LIMIT_HIGH };
}
/**
 * Fetches the pictures of saved emojis that have none, ${PICTURE_BATCH} at a time, oldest first. `after` is the number the last call ended on
 * (0 to start); `next` is what to pass in the following call, or null when the whole list was looked at. `fixed` got their picture,
 * `none` have no still picture in Telegram, `failed` could not be fetched this time. `problems` names the emojis left without a
 * picture (at most ${PROBLEMS} of them) with the reason, so the main admin sees what Telegram answered instead of a guess.
 */
export async function fetchMissingPictures(pool, fetcher, after = 0) {
  const rows = (await pool.query('SELECT n,emoji_id,fallback FROM shared_emojis WHERE image IS NULL AND n>$1 ORDER BY n LIMIT $2', [after, PICTURE_BATCH])).rows;
  let fixed = 0; const none = new Set(); const why = new Map(); const got = new Set();
  if (rows.length) {
    const ids = rows.map(r => r.emoji_id);
    const ctxOf = bot => ({ pool, fetcher, bot, tg: (method, body) => tg(fetcher, bot.bot_token, method, body) });
    const { bot, result: stickers } = await withBot(pool, b => stickersOf(ctxOf(b), ids), 'Telegram does not know these emojis any more.');
    const known = new Set(stickers.map(s => String(s?.custom_emoji_id ?? '')));
    for (const id of ids) if (!known.has(id)) { none.add(id); why.set(id, GONE); }
    const pics = await stickerPictures(ctxOf(bot), stickers, { atOnce: 10, until: Date.now() + 30000, none, why });
    for (const [id, pic] of pics) { got.add(id); fixed += (await pool.query('UPDATE shared_emojis SET image=$2,image_type=$3 WHERE emoji_id=$1 AND image IS NULL', [id, pic.bytes, pic.type])).rowCount; }
  }
  const problems = rows.filter(r => !got.has(r.emoji_id)).slice(0, PROBLEMS).map(r => ({ n: Number(r.n), fallback: r.fallback || '⭐', again: !none.has(r.emoji_id), why: why.get(r.emoji_id) ?? 'Telegram gave no answer for it' }));
  return { fixed, none: none.size, failed: rows.length - fixed - none.size, problems, next: rows.length === PICTURE_BATCH ? Number(rows.at(-1).n) : null, ...(await pictureCount(pool)) };
}

/** The bot admin sent premium emojis to the bot: keep them and say what happened. */
export async function keepEmojis(ctx, found, repeated = 0) {
  const r = await storeEmojis(ctx, found);
  const s = n => `${n} premium emoji${n === 1 ? '' : 's'}`;
  const dup = r.already + repeated;
  const lines = [r.added ? `✅ <b>${s(r.added)} saved (new).</b>` : '❌ <b>Nothing new was saved.</b>'];
  if (dup) lines.push(`♻️ ${dup} duplicate${dup === 1 ? '' : 's'} skipped${r.already ? `: ${s(r.already)} ${r.already === 1 ? 'was' : 'were'} saved before` : ''}${r.already && repeated ? ',' : repeated ? ':' : ''}${repeated ? ` ${repeated} repeated in this message` : ''}.`);
  if (r.full) lines.push(`⚠️ ${s(r.full)} not saved: the shared list is full (${r.max}).`);
  lines.push(`📦 Total saved: <b>${r.total}</b> of ${r.max} (one list shared by every shop).`);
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
  const text = ['⭐ <b>SAVED EMOJIS</b> (shared by every shop)', `📦 ${total} of ${await emojiMax(ctx.pool)} saved · page ${page} of ${pages}`, '', ...(total ? grid : ['No emoji saved yet. Send premium emojis here to save them.'])].join('\n');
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

// Owner's rule (2026-12-30): before removing, the main admin sees which emojis a bot is using, so only the unused ones need to go.
/** The short numbers a bot's saved design names: {e<n>} in a text and a button's "icon". */
export function designNumbers(design) {
  const out = new Set();
  for (const m of JSON.stringify(design ?? {}).matchAll(/\{e(\d{1,6})\}|"icon":(\d{1,6})(?!\d)/g)) out.add(Number(m[1] ?? m[2]));
  return out;
}
/** Which emojis the bots use now, by Telegram ID, and in how many bots: in a design, or as a category's or product's emoji. Map<emoji_id, count>. */
export async function emojiUse(pool) {
  const shared = new Map((await pool.query('SELECT n,emoji_id FROM shared_emojis')).rows.map(r => [Number(r.n), r.emoji_id]));
  const own = new Map();
  for (const r of (await pool.query('SELECT bot_id,n,emoji_id FROM bot_emojis')).rows) (own.get(r.bot_id) ?? own.set(r.bot_id, new Map()).get(r.bot_id)).set(Number(r.n), r.emoji_id);
  const bots = new Map();
  const add = (id, bot) => { if (/^\d+$/.test(String(id ?? ''))) (bots.get(String(id)) ?? bots.set(String(id), new Set()).get(String(id))).add(bot); };
  for (const b of (await pool.query('SELECT id,design,other_emoji FROM hosted_bots')).rows) {
    for (const n of designNumbers(typeof b.design === 'string' ? JSON.parse(b.design) : b.design)) add(own.get(b.id)?.get(n) ?? shared.get(n), b.id);
    add(b.other_emoji, b.id);
  }
  const picked = await pool.query("SELECT bot_id,emoji_id FROM bot_categories WHERE emoji_id<>'' UNION ALL SELECT bot_id,emoji_id FROM bot_products WHERE emoji_id<>''");
  for (const r of picked.rows) add(r.emoji_id, r.bot_id);
  return new Map([...bots].map(([id, set]) => [id, set.size]));
}

// The shared list as one bot sees it: an emoji this bot had before the list was shared keeps the bot's own older number.
// Without a bot (the main admin's view) every emoji shows under its shared number.
const VIEW = `SELECT COALESCE(b.n,s.n) AS n,s.emoji_id,s.fallback,s.image,s.image_type
  FROM shared_emojis s LEFT JOIN bot_emojis b ON b.bot_id=$1 AND b.emoji_id=s.emoji_id ORDER BY s.n`;
/** The list as the website shows it, pictures included. `bot` is null for the main admin, the only one who may remove an emoji (`mine`);
 * that view also says in how many bots each emoji is in use (`used`, with `counts_use` so the website knows the count is there). */
export async function emojiView(pool, bot) {
  const rows = (await pool.query(VIEW, [bot?.id ?? null])).rows;
  const use = bot ? null : await emojiUse(pool);
  // An emoji the admin chose to stand for a normal one shows in every bot, so it counts as in use too.
  if (use) for (const r of (await pool.query('SELECT emoji_id FROM emoji_choices')).rows) use.set(r.emoji_id, (use.get(r.emoji_id) ?? 0) + 1);
  return { max: await emojiMax(pool), shared: true, admin: !bot, ...(use ? { counts_use: true } : {}), bot_username: bot?.bot_username ?? '', admin_tg_id: String(bot?.admin_telegram_id ?? ''),
    emojis: rows.map(r => ({ n: Number(r.n), id: r.emoji_id, fallback: r.fallback || '⭐', mine: !bot, ...(use?.get(r.emoji_id) ? { used: use.get(r.emoji_id) } : {}), image: r.image && r.image_type ? `data:${r.image_type};base64,${Buffer.from(r.image).toString('base64')}` : '' })) };
}
/** The main admin removes emojis (by their shared numbers) from the list for every shop, all or none. Returns how many were there. */
export async function removeEmojis(pool, numbers) {
  return transaction(pool, async client => {
    const ids = (await client.query('DELETE FROM shared_emojis WHERE n=ANY($1::int[]) RETURNING emoji_id', [numbers])).rows.map(r => r.emoji_id);
    if (ids.length) await client.query('DELETE FROM bot_emojis WHERE emoji_id=ANY($1)', [ids]);
    return ids.length;
  }).then(n => { forgetPremiumBook(pool); return n; });
}

// Owner's rule (2026-12-30): the main admin decides which saved premium emoji stands for a normal emoji; nothing is picked by itself.
/** The choices as the website shows them: the normal emoji and the shared number of its premium one. */
export async function emojiChoices(pool) {
  const rows = (await pool.query('SELECT c.shown,s.n FROM emoji_choices c JOIN shared_emojis s ON s.emoji_id=c.emoji_id ORDER BY c.updated_at,c.normal')).rows;
  return rows.map(r => ({ normal: r.shown, n: Number(r.n) }));
}
/** Sets the premium emoji (by its shared number) that stands for one normal emoji in every bot; `n` null puts the normal emoji back. */
export async function setEmojiChoice(pool, normal, n) {
  await setEmojiChoices(pool, [{ normal, n }]);
}
// Owner's rule (2026-12-30): the admin chooses on the screen first and "Save changes" sends every choice in one go.
/** Saves several choices together: all of them or, when one is wrong, none. */
export async function setEmojiChoices(pool, changes) {
  for (const { normal } of changes) if (!isOneEmoji(normal)) throw new ApiError(400, 'Give exactly one normal emoji');
  await transaction(pool, async client => {
    for (const { normal, n } of changes) {
      const k = emojiKey(normal);
      if (n === null) { await client.query('DELETE FROM emoji_choices WHERE normal=$1', [k]); continue; }
      const put = await client.query(`INSERT INTO emoji_choices(normal,shown,emoji_id) SELECT $1,$2,emoji_id FROM shared_emojis WHERE n=$3
        ON CONFLICT (normal) DO UPDATE SET shown=EXCLUDED.shown,emoji_id=EXCLUDED.emoji_id,updated_at=now()`, [k, normal, n]);
      if (!put.rowCount) throw new ApiError(404, `The premium emoji chosen for ${normal} is not in the list any more`);
    }
  });
  forgetPremiumBook(pool);
}
