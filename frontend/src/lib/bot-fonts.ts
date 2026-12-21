// The letter style of a hosted bot's button names, as the Design page offers and previews it. The bot itself draws the styles
// on the server (`fontText` in server/src/bot/fonts.js): keep the two in step. Only A-Z, a-z and 0-9 change; emojis, ₹ and
// every other character stay as typed.
const SMALL = Array.from("ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ");
const A = 65, Z = 90, a = 97, z = 122, ZERO = 48, NINE = 57;
// Where each alphabet starts in Unicode: capitals, small letters, digits.
type Alphabet = readonly [number, number, number];
const BOLD: Alphabet = [0x1d400, 0x1d41a, 0x1d7ce], BOLD_ITALIC: Alphabet = [0x1d468, 0x1d482, 0x1d7ce], SANS_BOLD: Alphabet = [0x1d5d4, 0x1d5ee, 0x1d7ec],
  SANS_BOLD_ITALIC: Alphabet = [0x1d63c, 0x1d656, 0x1d7ec], MONO: Alphabet = [0x1d670, 0x1d68a, 0x1d7f6];
const isLetter = (c: number) => (c >= A && c <= Z) || (c >= a && c <= z);
const upper = (c: number) => (c >= a && c <= z ? c - 32 : c);
const put = ([caps, small, digits]: Alphabet, c: number) => String.fromCodePoint(c >= A && c <= Z ? caps + c - A : c >= a && c <= z ? small + c - a : digits + c - ZERO);
const small = (c: number) => SMALL[upper(c) - A] ?? String.fromCodePoint(c);

type ButtonFont = { id: string; label: string; draw: (c: number, first: boolean) => string };
/** Every style, in the order the Design page lists them. `first` is true for the letter that starts a word. */
export const BUTTON_FONTS: ButtonFont[] = [
  { id: "none", label: "Normal", draw: (c) => String.fromCodePoint(c) },
  { id: "bold_small_caps", label: "Bold small caps", draw: (c, first) => (isLetter(c) ? (first ? put(BOLD, upper(c)) : small(c)) : put(BOLD, c)) },
  { id: "sans_bold_caps", label: "Bold capitals", draw: (c) => put(SANS_BOLD, upper(c)) },
  { id: "bold_italic", label: "Bold italic", draw: (c) => put(BOLD_ITALIC, c) },
  { id: "sans_bold_italic_caps", label: "Bold italic capitals", draw: (c) => (isLetter(c) ? put(SANS_BOLD_ITALIC, upper(c)) : put(SANS_BOLD, c)) },
  { id: "bold", label: "Bold", draw: (c) => put(BOLD, c) },
  { id: "sans_bold", label: "Bold sans", draw: (c) => put(SANS_BOLD, c) },
  { id: "small_caps", label: "Small caps", draw: (c) => (isLetter(c) ? small(c) : String.fromCodePoint(c)) },
  { id: "mono", label: "Typewriter", draw: (c) => put(MONO, c) },
];

/** A button's name in the chosen style. An unknown style leaves the name as typed. */
export function fontText(text: string, font: string | undefined): string {
  const style = BUTTON_FONTS.find((f) => f.id === font);
  if (!style || style.id === "none") return text;
  // By code point, so an emoji is never cut in two.
  const chars = Array.from(text);
  let inWord = false;
  return chars.map((ch, i) => {
    const c = ch.codePointAt(0) ?? 0;
    const letter = isLetter(c);
    // A digit that is part of a keycap emoji (1️⃣) stays, or the emoji would fall apart.
    const next = chars[i + 1];
    const digit = c >= ZERO && c <= NINE && next !== "\ufe0f" && next !== "\u20e3";
    const first = letter && !inWord;
    inWord = letter;
    return letter || digit ? style.draw(c, first) : ch;
  }).join("");
}
