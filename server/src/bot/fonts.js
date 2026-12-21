// The letter style of a bot's button names, chosen by its owner in Manage My Shop → Design (hosted_bots.button_font).
// Only the plain letters A-Z, a-z and the digits 0-9 are swapped for their look-alike Unicode characters; emojis, ₹ and every
// other character stay as typed. The website draws the same styles in its preview (src/lib/bot-fonts.ts): keep the two in step.
const SMALL = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ';
const A = 65, Z = 90, a = 97, z = 122, ZERO = 48, NINE = 57;
// Where each alphabet starts in Unicode: capitals, small letters, digits (0 = leave as typed).
const BOLD = [0x1d400, 0x1d41a, 0x1d7ce], BOLD_ITALIC = [0x1d468, 0x1d482, 0x1d7ce], SANS_BOLD = [0x1d5d4, 0x1d5ee, 0x1d7ec],
  SANS_BOLD_ITALIC = [0x1d63c, 0x1d656, 0x1d7ec], MONO = [0x1d670, 0x1d68a, 0x1d7f6];
const isLetter = c => (c >= A && c <= Z) || (c >= a && c <= z);
const upper = c => (c >= a && c <= z ? c - 32 : c);
const put = ([caps, small, digits], c) => String.fromCodePoint(c >= A && c <= Z ? caps + c - A : c >= a && c <= z ? small + c - a : digits + c - ZERO);
const small = c => SMALL[upper(c) - A];
/** Each style: its id, its name on the Design page, and how one letter or digit is drawn (`first` = it starts a word). */
export const BUTTON_FONTS = [
  { id: 'none', label: 'Normal', draw: c => String.fromCodePoint(c) },
  { id: 'bold_small_caps', label: 'Bold small caps', draw: (c, first) => (isLetter(c) ? (first ? put(BOLD, upper(c)) : small(c)) : put(BOLD, c)) },
  { id: 'sans_bold_caps', label: 'Bold capitals', draw: c => put(SANS_BOLD, upper(c)) },
  { id: 'bold_italic', label: 'Bold italic', draw: c => put(BOLD_ITALIC, c) },
  { id: 'sans_bold_italic_caps', label: 'Bold italic capitals', draw: c => (isLetter(c) ? put(SANS_BOLD_ITALIC, upper(c)) : put(SANS_BOLD, c)) },
  { id: 'bold', label: 'Bold', draw: c => put(BOLD, c) },
  { id: 'sans_bold', label: 'Bold sans', draw: c => put(SANS_BOLD, c) },
  { id: 'small_caps', label: 'Small caps', draw: c => (isLetter(c) ? small(c) : String.fromCodePoint(c)) },
  { id: 'mono', label: 'Typewriter', draw: c => put(MONO, c) },
];
export const BUTTON_FONT_IDS = BUTTON_FONTS.map(f => f.id);

/** A button's name in the chosen style. An unknown style leaves the name as typed. */
export function fontText(text, font) {
  const style = BUTTON_FONTS.find(f => f.id === font);
  if (!style || style.id === 'none') return String(text);
  const chars = [...String(text)];
  let inWord = false;
  return chars.map((ch, i) => {
    const c = ch.codePointAt(0);
    const letter = isLetter(c);
    // A digit that is part of a keycap emoji (1️⃣) stays, or the emoji would fall apart.
    const digit = c >= ZERO && c <= NINE && chars[i + 1] !== '\ufe0f' && chars[i + 1] !== '\u20e3';
    const first = letter && !inWord;
    inWord = letter;
    return letter || digit ? style.draw(c, first) : ch;
  }).join('');
}

/** A Telegram call with every button name under the message drawn in the bot's style; the same call when there is nothing to change. */
export function fontButtons(body, font) {
  const rows = body?.reply_markup?.inline_keyboard;
  if (!rows || !font || font === 'none' || !BUTTON_FONT_IDS.includes(font)) return body;
  return { ...body, reply_markup: { ...body.reply_markup, inline_keyboard: rows.map(row => row.map(b => (typeof b?.text === 'string' ? { ...b, text: fontText(b.text, font) } : b))) } };
}
