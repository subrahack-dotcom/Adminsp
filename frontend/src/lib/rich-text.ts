// Telegram's text styles in a message a person writes for a bot (a screen of the design, the purchase message, an admin alert,
// a broadcast). They are written as the tags Telegram itself knows, and only count when they are closed in order; anything else
// shows as typed. The server reads them the same way when it sends the message (server/src/bot/rich-text.js): keep the two in step.
export type RichStyle = { bold?: true; italic?: true; underline?: true; strike?: true; code?: true; pre?: true; spoiler?: true; href?: string;
  /** Set on every piece of one quote: the quote's number in the message. `fold` marks a quote that opens and closes. */
  quote?: number; fold?: true };
export type RichPart = RichStyle & { text: string };

const FLAG = { b: "bold", i: "italic", u: "underline", s: "strike", code: "code", pre: "pre", "tg-spoiler": "spoiler" } as const;
type Simple = keyof typeof FLAG;
type Name = Simple | "blockquote" | "a";
const isSimple = (name: string): name is Simple => name in FLAG;
// What a server from before 2027-01-02 reads; its website must not promise more.
const OLD = new Set<string>(["b", "i", "u", "s", "code"]);
const NAMES = "b|i|u|s|code|pre|blockquote|tg-spoiler";
const tagPattern = () => new RegExp(`<(?:/(${NAMES}|a)|(${NAMES})|(blockquote) expandable|a href="([^"<>\\s]{1,300})")>`, "g");
const LINK = /^(https?:\/\/|tg:\/\/)\S+$/i;

/** The text cut into pieces that each carry their styles. `all: false` reads only what an older server reads (bold, italic, underline, strikethrough, monospace). */
export function richParts(text: string, all = true): RichPart[] {
  const parts: RichPart[] = [];
  const open: { name: Name; style: RichStyle }[] = [];
  const tag = tagPattern();
  let last = 0, plain = "", quotes = 0;
  const flush = () => { if (plain) parts.push(Object.assign({ text: plain }, ...open.map((o) => o.style)) as RichPart); plain = ""; };
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    plain += text.slice(last, m.index);
    last = tag.lastIndex;
    const whole = m[0], closing = m[1], fold = m[3], href = m[4];
    const name = (closing ?? m[2] ?? fold ?? "a") as Name, top = open[open.length - 1]?.name;
    const known = all || (OLD.has(name) && !fold);
    if (closing) {
      if (known && top === name) { flush(); open.pop(); } else plain += whole;
      continue;
    }
    const allowed = known && top !== "code" && top !== "pre" && !open.some((o) => o.name === name) && (name !== "blockquote" || !open.length) && (name !== "a" || LINK.test(href ?? ""));
    if (!allowed) { plain += whole; continue; }
    flush();
    const style: RichStyle = isSimple(name) ? { [FLAG[name]]: true } : name === "a" ? { href: href ?? "" } : { quote: (quotes += 1), ...(fold ? { fold: true as const } : {}) };
    open.push({ name, style });
  }
  plain += text.slice(last);
  flush();
  return parts;
}
/** The text without its styles: what Telegram counts as the message's length. */
export const richPlain = (text: string): string => richParts(text).map((p) => p.text).join("");

/** The styles the editor offers with one tap: the button's name, what it is for, and the tags put around the selected words. */
export const STYLE_BUTTONS: { id: string; label: string; help: string; open: string; close: string }[] = [
  { id: "bold", label: "B", help: "Bold", open: "<b>", close: "</b>" },
  { id: "italic", label: "I", help: "Italic", open: "<i>", close: "</i>" },
  { id: "underline", label: "U", help: "Underline", open: "<u>", close: "</u>" },
  { id: "strike", label: "S", help: "Strikethrough", open: "<s>", close: "</s>" },
  { id: "mono", label: "Mono", help: "Monospace: tapping it in Telegram copies it", open: "<code>", close: "</code>" },
  { id: "block", label: "Block", help: "A monospace block of several lines", open: "<pre>", close: "</pre>" },
  { id: "quote", label: "Quote", help: "A quote", open: "<blockquote>", close: "</blockquote>" },
  { id: "fold", label: "Expand quote", help: "A long quote that is shown short and opens with a tap", open: "<blockquote expandable>", close: "</blockquote>" },
  { id: "spoiler", label: "Spoiler", help: "Hidden until it is tapped", open: "<tg-spoiler>", close: "</tg-spoiler>" },
];
/** A link around the selected words. */
export const linkTags = (address: string) => ({ open: `<a href="${address.trim()}">`, close: "</a>" });
export const isLink = (address: string): boolean => LINK.test(address.trim()) && !/["<>]/.test(address.trim());

/** `text` with `open` and `close` put around what is selected (from..to). `cursor` is where typing goes on: inside the new style when nothing was selected. */
export function wrapText(text: string, from: number, to: number, open: string, close: string): { text: string; cursor: number } {
  const next = `${text.slice(0, from)}${open}${text.slice(from, to)}${close}${text.slice(to)}`;
  return { text: next, cursor: from === to ? from + open.length : to + open.length + close.length };
}
/** The style tags of one line, for a line that is left out of a message (`tagsOf` on the server). */
export const tagsOf = (line: string): string => line.match(tagPattern())?.join("") ?? "";
