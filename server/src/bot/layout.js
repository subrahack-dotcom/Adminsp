// How a bot's buttons sit on a phone screen: how wide a name is, which layout the owner chose for the products (half line or
// full line, their choice alone: owner's rule 2026-12-30), and the line that widens a message to its buttons when the owner asks for it. The website previews the same width sum (src/lib/bot-design.ts): keep them in step.
export const PRODUCT_LAYOUTS = ['half', 'full'];
export const productsLayout = bot => (PRODUCT_LAYOUTS.includes(bot?.products_layout) ? bot.products_layout : bot?.products_full_line ? 'full' : 'half');

/** The widest name that still sits well on half a line, in "letters" of an ordinary capital. */
export const HALF_ROOM = 16;
const NARROW = /[ijlIJ1!.,:;'|()[\]\-/ ]/;
const WIDE = /[MWmw@%&]/;
/** How much room a button name takes. `icon` is a premium emoji Telegram draws before the name. */
export function labelWidth(text, icon = false) {
  let width = icon ? 2.5 : 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code === 0x200d || code === 0xfe0f || code === 0x20e3) continue;   // invisible joiners
    width += /\p{Extended_Pictographic}/u.test(ch) ? 2 : NARROW.test(ch) ? 0.5 : WIDE.test(ch) ? 1.3 : 1;
  }
  return width;
}
export const fitsHalf = (text, icon = false) => labelWidth(text, icon) <= HALF_ROOM;

// Off unless the bot owner switches it on: a last line of blank characters (U+2800, which Telegram does not trim) makes a
// short message as wide as its buttons. Left off, a message is exactly as wide as its own text, with no empty space beside it.
export const WIDE_LINE = '\u2800'.repeat(26);
const MAX_MESSAGE = 4096;
export function wideMessage(method, body, on) {
  if (!on || (method !== 'sendMessage' && method !== 'editMessageText') || !body?.reply_markup?.inline_keyboard?.length || typeof body.text !== 'string') return body;
  const text = `${body.text}\n${WIDE_LINE}`;
  return text.length > MAX_MESSAGE ? body : { ...body, text };
}
