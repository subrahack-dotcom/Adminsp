// Text formatting for bot messages, ported from the owner's demo bot (docs/handoff/demo-bot/bot-format.ts).
export const DIVIDER = '━━━━━━━━━━━━━━━';

const SMALL_CAPS = { a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ', j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ',
  n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ' };

// "Windows Keys" -> "Wɪɴᴅᴏᴡꜱ Kᴇʏꜱ" (first letter of each word stays a capital).
export const smallCaps = text => String(text).split(' ').map(w => w.charAt(0).toUpperCase() + [...w.slice(1).toLowerCase()].map(ch => SMALL_CAPS[ch] ?? ch).join('')).join(' ');
// Customer money is stored as paise.
export const rupees = paise => `₹${(Number(paise ?? 0) / 100).toFixed(2)}`;
export const escapeHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const header = (emoji, title) => `${emoji} <b>${title}</b>\n${DIVIDER}`;
// "2026-10-19 00:28:47" in India time, as the My Keys list shows when a key was bought.
export const istStamp = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(date));
export const istDay = date => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(date));
// Start of the current IST month, plus its label.
export function istMonth(d = new Date()) {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d).split('-');
  return { start: new Date(`${y}-${m}-01T00:00:00+05:30`), label: new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' }).format(d) };
}
export const maskName = name => (name.length <= 2 ? `${name}***` : `${name.slice(0, 2)}***${name.slice(-1)}`);
