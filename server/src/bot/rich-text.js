// Owner's rule (2027-01-02): every message a person writes for a bot (a screen of the design, the purchase message, an admin alert,
// a broadcast) may use Telegram's text styles. They are written as the tags Telegram itself knows:
//   <b> bold · <i> italic · <u> underline · <s> strikethrough · <code> monospace · <pre> monospace block
//   <blockquote> quote · <blockquote expandable> quote that opens and closes · <tg-spoiler> hidden until tapped · <a href="https://…"> link
// Only these, and only when they are closed in order, are read as a style; everything else stays as typed. So nothing a person
// types can make Telegram refuse the message. The website's preview follows the same rules (src/lib/rich-text.ts): keep in step.
const escapeHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const NAMES = 'b|i|u|s|code|pre|blockquote|tg-spoiler';
const TAG_SOURCE = `<(?:/(${NAMES}|a)|(${NAMES})|(blockquote) expandable|a href="([^"<>\\s]{1,300})")>`;
const tagPattern = () => new RegExp(TAG_SOURCE, 'g');
const LINK = /^(https?:\/\/|tg:\/\/)\S+$/i;
// Telegram shows no other style inside monospace text.
const MONO = new Set(['code', 'pre']);

/**
 * The text cut into pieces: { text } as typed, { open, fold, href } where a style starts and { close } where it ends.
 * A tag that cannot count (unknown, closed out of order, inside monospace, a quote inside another style) is part of the text.
 * Styles still open at the end are closed there.
 */
export function richPieces(raw) {
  const src = String(raw ?? ''); const out = []; const open = []; const tag = tagPattern();
  let last = 0; let plain = ''; let m;
  const flush = () => { if (plain) out.push({ text: plain }); plain = ''; };
  while ((m = tag.exec(src))) {
    plain += src.slice(last, m.index); last = tag.lastIndex;
    const [all, closing, simple, fold, href] = m;
    const name = closing ?? simple ?? fold ?? 'a';
    if (closing) {
      if (open.at(-1) === name) { flush(); open.pop(); out.push({ close: name }); } else plain += all;
      continue;
    }
    const allowed = !MONO.has(open.at(-1)) && !open.includes(name) && (name !== 'blockquote' || !open.length) && (name !== 'a' || LINK.test(href));
    if (!allowed) { plain += all; continue; }
    flush(); open.push(name);
    out.push({ open: name, ...(fold ? { fold: true } : {}), ...(name === 'a' ? { href } : {}) });
  }
  plain += src.slice(last); flush();
  while (open.length) out.push({ close: open.pop() });
  return out;
}

/** The text as Telegram takes it (parse_mode HTML): the styles as tags, everything else escaped. */
export function richHtml(raw) {
  return richPieces(raw).map(p => {
    if (p.close) return `</${p.close}>`;
    if (!p.open) return escapeHtml(p.text);
    if (p.open === 'a') return `<a href="${escapeHtml(p.href)}">`;
    return p.fold ? '<blockquote expandable>' : `<${p.open}>`;
  }).join('');
}
/** The same text without its styles: what is sent when Telegram refuses the styled one, and what Telegram counts as its length. */
export const richPlain = raw => richPieces(raw).map(p => p.text ?? '').join('');
/** Whether a text uses a style at all. */
export const hasStyle = raw => richPieces(raw).some(p => p.open);
/**
 * A value that is put into a written message (a customer's name, a product, a key) must never start or end a style by itself:
 * a tag in it is shown as typed, with a wide ＜ in place of its <.
 */
export const plainValue = value => String(value ?? '').replace(tagPattern(), all => `＜${all.slice(1)}`);
/** The style tags of one line, for a line that is left out of a message: the styles it opened or closed must still open or close. */
export const tagsOf = line => String(line).match(tagPattern())?.join('') ?? '';
