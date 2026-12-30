// A hosted bot's own design, as the website shows and edits it. The standard texts, the buttons of each screen and what a
// button does all come from the server (`designView` in server/src/bot/design.js); the server checks the same rules again on
// save (`cleanDesign` there). Keep the two in step.
import { BUTTON_COLORS } from "./purchase-notify";

export type DesignColor = "none" | "red" | "green" | "blue" | "yellow";
/** `icon` is the short number of one of the owner's own premium emojis, shown before the button's name. */
/** `url` is set only on a link button the owner added themselves (ids link1..link9): it opens that link and does nothing else. */
export type DesignButton = { id: string; label: string; color: DesignColor; icon?: number | undefined; url?: string | undefined };
/** One of the bot owner's saved premium emojis: its short number, Telegram's ID, the normal emoji that stands in for it, and its picture. */
export type BotEmoji = { n: number; id: string; fallback: string; image: string; /** true when the person looking may remove it (the main admin, on the shared list) */ mine?: boolean; /** in how many bots it is in use now; only the main admin is told */ used?: number };
export type EmojiData = { max: number; /** true when the list is one list shared by every shop. */ shared?: boolean; /** true on the main admin's view of the shared list. */ admin?: boolean; /** true when the server says which emojis are in use (`used`); missing on an older server */ counts_use?: boolean; bot_username: string; admin_tg_id: string; emojis: BotEmoji[] };
/** What stands for a premium emoji inside a message: {e12} is the owner's emoji number 12 (`emojiHtml` on the server). */
export const emojiToken = (n: number): string => `{e${n}}`;
export type DesignField = { key: string; help: string; sample: string };
export type DesignScreen = {
  id: string; title: string; note: string; max_text: number; text: string; rows: DesignButton[][]; custom: boolean;
  default_text: string; default_rows: DesignButton[][];
  /** What a reset puts back: the admin's default design for this screen, or the standard screen. Missing on a server that does not send it yet. */
  reset_text?: string; reset_rows?: DesignButton[][];
  fields: DesignField[]; locked: string[]; opens: Record<string, string>;
  /** Example buttons the bot adds by itself; one with `opens` leads to another screen of the list (a product in the Shop). */
  sample_rows: { label: string; color: DesignColor; opens?: string; /** a premium emoji is drawn before the name */ icon?: boolean }[][];
  /** Per button id, all missing on a server that does not have the Product screen yet: a note for the editor, the {word} the name must keep, and the made-up copies of a button the bot repeats (one per plan). */
  /** A plain message with nothing under it (the key message), and the {words} its text must keep. Both missing on a server that does not have the Key message yet. */
  no_buttons?: boolean; must?: string[];
  notes?: Record<string, string>; needs?: Record<string, string>; repeat?: Record<string, Record<string, string>[]>;
};
/** `products_full_line`: the owner's one width for every product button of the Shop (missing on a server that does not have the setting yet). */
/** `products_layout` (half line or full line; an older server may still answer "auto") and `wide_messages` (a message widened to its buttons, off unless the owner asks) are missing on a server that does not have them yet. */
/** `button_font`: the owner's one letter style for every button name of the bot, and `button_fonts` the styles the server knows (`src/lib/bot-fonts.ts`; both missing on a server that does not have the setting yet). */
export type DesignData = { max_label: number; max_per_row: number; colors: string[]; screens: DesignScreen[]; products_full_line?: boolean; products_layout?: ProductLayout; wide_messages?: boolean; button_font?: string; button_fonts?: string[];
  /** How many link buttons of their own an owner may add to one screen (missing on a server that does not have them yet). */
  max_links?: number };

export type ProductLayout = "auto" | "half" | "full";

// How much room a button name takes on a phone, in "letters" of an ordinary capital (server/src/bot/layout.js: keep in step).
export const HALF_ROOM = 16;
const NARROW = /[ijlIJ1!.,:;'|()[\]\-/ ]/;
const WIDE = /[MWmw@%&]/;
export function labelWidth(text: string, icon = false): number {
  let width = icon ? 2.5 : 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code === 0x200d || code === 0xfe0f || code === 0x20e3) continue;   // invisible joiners
    width += /\p{Extended_Pictographic}/u.test(ch) ? 2 : NARROW.test(ch) ? 0.5 : WIDE.test(ch) ? 1.3 : 1;
  }
  return width;
}
/** The names that share a line but are too long for half of it: a phone cuts them off, or draws the buttons wider than the message. */
export const tooWide = (rows: { label: string; icon?: unknown }[][]): string[] =>
  rows.filter((row) => row.length > 1).flatMap((row) => row.filter((b) => labelWidth(b.label, Boolean(b.icon)) > HALF_ROOM).map((b) => b.label));

/** A button in the editor's list. `half` buttons that follow each other sit side by side, two on a line. */
export type DesignItem = DesignButton & { half: boolean };
/** One screen while it is being edited: its text, the buttons in order, and the buttons that are switched off. */
export type ScreenDraft = { text: string; items: DesignItem[]; hidden: DesignButton[] };

/** Every colour a button can have, with the shade the preview paints. "none" is a button as Telegram draws it by itself. */
export const DESIGN_COLORS: { id: DesignColor; label: string; shade: string }[] = [{ id: "none", label: "No color", shade: "#3b4a5a" }, ...BUTTON_COLORS];
/** The button's name as Telegram shows it: a yellow button carries a 🟡 before its name. */
export const designLabel = (b: { label: string; color: DesignColor }): string => `${b.color === "yellow" ? "🟡 " : ""}${b.label || "Button"}`;

/** The saved lines of buttons as the editor's list; buttons of the standard design that are not on the screen are switched off. */
export function draftOf(text: string, rows: DesignButton[][], standard: DesignButton[][]): ScreenDraft {
  const items = rows.flatMap((row) => row.map((b) => ({ ...b, half: row.length > 1 })));
  const used = new Set(items.map((b) => b.id));
  return { text, items, hidden: standard.flat().filter((b) => !used.has(b.id)) };
}
/** The screen as a reset leaves it: the admin's default design when the server sends one, else the standard screen. */
export const standardDraft = (s: DesignScreen): ScreenDraft => draftOf(s.reset_text ?? s.default_text, s.reset_rows ?? s.default_rows, s.default_rows);

/** The editor's list as lines of buttons: two half buttons in a row share a line, anything else gets a line of its own. */
export function rowsOf(items: DesignItem[]): DesignButton[][] {
  const rows: DesignButton[][] = [];
  let pair = false;   // true while the last line holds one half button that waits for a neighbour
  for (const { half, ...button } of items) {
    const last = rows[rows.length - 1];
    if (half && pair && last) { last.push(button); pair = false; }
    else { rows.push([button]); pair = half; }
  }
  return rows;
}

/** A button of the preview: `values` fill the {words} of its name (a repeated button's own plan and price). */
export type PreviewButton = DesignButton & { key: string; values: Record<string, string> };
/**
 * The lines of buttons as the bot draws them. A button the bot repeats (one per plan) is shown as its made-up copies, which fill
 * lines of the width its own line has: one each on a full line, two side by side on a half line (`screenKeyboard` on the server).
 */
export function previewRows(s: DesignScreen, items: DesignItem[]): PreviewButton[][] {
  return rowsOf(items).flatMap((row) => {
    const made = row.flatMap((b): PreviewButton[] => {
      const copies = s.repeat?.[b.id];
      return copies ? copies.map((values, i) => ({ ...b, key: `${b.id}-${i}`, values })) : [{ ...b, key: b.id, values: {} }];
    });
    const lines: PreviewButton[][] = [];
    for (let i = 0; i < made.length; i += row.length) lines.push(made.slice(i, i + row.length));
    return lines;
  });
}

/** True for a button the owner added themselves: a link button (`LINK_ID` in server/src/bot/design.js). */
export const isLinkButton = (b: { id: string }): boolean => /^link[1-9]$/.test(b.id);
/** A link Telegram accepts on a button: it must start with https://. */
export function linkOk(url: string): boolean {
  try { return url.length <= 300 && new URL(url).protocol === "https:"; } catch { return false; }
}
/** A new, empty link button with the first free id, or null when the screen already has as many as allowed. */
export function newLinkButton(d: ScreenDraft, max: number): DesignItem | null {
  const used = new Set([...d.items, ...d.hidden].map((b) => b.id));
  if (d.items.filter(isLinkButton).length >= max) return null;
  for (let n = 1; n <= 9; n += 1) if (!used.has(`link${n}`)) return { id: `link${n}`, label: "", color: "blue", url: "", half: false };
  return null;
}

/** A button moved from one place of the list to another. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const moved = items[from];
  if (moved === undefined || to < 0 || to >= items.length || from === to) return items;
  const next = items.filter((_, i) => i !== from);
  next.splice(to, 0, moved);
  return next;
}

/** What is wrong with one screen, in the owner's words, or null when it can be saved. */
export function screenProblem(s: DesignScreen, d: ScreenDraft, maxLabel = 40): string | null {
  const text = d.text.trim();
  if (!text) return `Write the message for the ${s.title} screen`;
  if (text.length > s.max_text) return `The ${s.title} message can have at most ${s.max_text} characters`;
  for (const word of s.must ?? []) if (!text.includes(`{${word}}`)) return `Keep {${word}} in the ${s.title}, so your customer still gets it`;
  if (s.no_buttons) return null;
  if (!d.items.length) return `Keep at least one button on the ${s.title} screen`;
  for (const b of d.items) {
    if (!b.label.trim()) return "Give every button a name";
    if (b.label.trim().length > maxLabel) return `A button name can have at most ${maxLabel} characters`;
    if (isLinkButton(b) && !linkOk((b.url ?? "").trim())) return `Give the "${b.label.trim()}" button on the ${s.title} screen a link that starts with https://`;
    const needs = s.needs?.[b.id];
    if (needs && !b.label.includes(`{${needs}}`)) return `Keep {${needs}} in the name of the ${s.title} screen's ${needs} button, so your customers can tell them apart`;
  }
  return null;
}

/** One screen as it is sent to the server. */
export const screenBody = (d: ScreenDraft) => ({ text: d.text.trim(), rows: rowsOf(d.items.map((b) => ({ ...b, label: b.label.trim(), ...(b.url === undefined ? {} : { url: b.url.trim() }) }))) });
/** True while the screen looks exactly as a reset would leave it. */
export const isStandard = (s: DesignScreen, d: ScreenDraft): boolean => JSON.stringify(screenBody(d)) === JSON.stringify(screenBody(standardDraft(s)));

export type TextPart = { text: string; emoji?: number; bold?: true; italic?: true; underline?: true; strike?: true; code?: true };
const STYLE = { b: "bold", i: "italic", u: "underline", s: "strike", code: "code" } as const;
type Tag = keyof typeof STYLE;
const TAGS: Tag[] = ["b", "i", "u", "s", "code"];
/**
 * The message as the bot will show it, with the {words} of the screen filled in with made-up values. Only <b>, <i>, <u>, <s>
 * and <code> format text, and only when they are closed in order; anything else shows as typed (`designHtml` on the server).
 * A premium emoji ({e12}) is a part of its own that carries the emoji's number.
 */
export function previewParts(text: string, fields: DesignField[]): TextPart[] {
  const sample = new Map(fields.map((f) => [f.key, f.sample]));
  const fill = (plain: string) => plain.replace(/\{(\w+)\}/g, (all, key: string) => sample.get(key) ?? all);
  const parts: TextPart[] = [];
  const open: Tag[] = [];
  const add = (part: TextPart) => { for (const tag of open) part[STYLE[tag]] = true; parts.push(part); };
  const push = (plain: string) => {
    // Split on {e12}: the odd pieces are emoji numbers.
    plain.split(/\{e(\d{1,6})\}/).forEach((piece, i) => {
      if (i % 2) add({ text: "", emoji: Number(piece) });
      else if (piece) add({ text: fill(piece) });
    });
  };
  const tag = /<(\/?)(b|i|u|s|code)>/g;
  let last = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    const name = TAGS.find((t) => t === m[2]);
    if (!name) continue;
    const closing = m[1] === "/", top = open[open.length - 1];
    const counts = closing ? top === name : top !== "code" && !open.includes(name);
    push(text.slice(last, counts ? m.index : tag.lastIndex));
    last = tag.lastIndex;
    if (!counts) continue;
    if (closing) open.pop(); else open.push(name);
  }
  push(text.slice(last));
  return parts;
}

/** Emoji offered with one tap. Any other emoji can be typed into the name from the keyboard. */
export const QUICK_EMOJI = ["🛍️", "🛒", "👤", "💳", "💰", "📦", "🎁", "🎰", "📖", "🏆", "🚀", "💎", "🛟", "🎫", "🔑", "⚡", "🔥", "⭐", "✅", "🔙"];
/** Puts an emoji before a button's name; one of the quick emoji already there is replaced. */
export function withEmoji(label: string, emoji: string, maxLabel = 40): string {
  const old = QUICK_EMOJI.find((e) => label.startsWith(`${e} `));
  return `${emoji} ${old ? label.slice(old.length + 1) : label}`.slice(0, maxLabel);
}
