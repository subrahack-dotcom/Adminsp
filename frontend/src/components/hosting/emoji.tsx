// Icon set of the shop pages: an emoji in text becomes the same gold badge icon the original pages show.
// Emoji without an icon here stay as they are.
import { Fragment, type ReactNode } from "react";

const PATHS: Record<string, string> = {
  "home": "<path d=\"M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z\"/>",
  "users": "<circle cx=\"9\" cy=\"8\" r=\"3.5\"/><path d=\"M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6\"/><circle cx=\"17.5\" cy=\"9\" r=\"2.5\"/><path d=\"M17 14.2c2.6.2 4.5 2 4.5 5.3\"/>",
  "user": "<circle cx=\"12\" cy=\"8\" r=\"4\"/><path d=\"M4.5 21c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5\"/>",
  "box": "<path d=\"M12 3 3.5 7.5v9L12 21l8.5-4.5v-9z\"/><path d=\"M3.5 7.5 12 12l8.5-4.5M12 12v9\"/>",
  "plug": "<path d=\"M9 3v5M15 3v5\"/><path d=\"M6 8h12v3a6 6 0 0 1-12 0z\"/><path d=\"M12 17v4\"/>",
  "menu": "<path d=\"M4 7h16M4 12h16M4 17h16\"/>",
  "key": "<circle cx=\"8\" cy=\"15\" r=\"4\"/><path d=\"m11 12 9-9M16 7l3 3M14 9l2 2\"/>",
  "dollar": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M14.8 9c-.4-1-1.4-1.6-2.8-1.6-1.6 0-2.8.8-2.8 2s1 1.8 2.8 2.2 2.8 1 2.8 2.2-1.2 2-2.8 2c-1.5 0-2.5-.7-2.9-1.7M12 5.5v13\"/>",
  "trash": "<path d=\"M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3\"/>",
  "lock": "<rect x=\"5\" y=\"11\" width=\"14\" height=\"10\" rx=\"2\"/><path d=\"M8 11V7a4 4 0 0 1 8 0v4\"/>",
  "sliders": "<path d=\"M4 7h10M18 7h2M4 17h2M10 17h10\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"8\" cy=\"17\" r=\"2\"/>",
  "mega": "<path d=\"M3 10v4h3l8 4V6L6 10z\"/><path d=\"M18 9a4 4 0 0 1 0 6\"/>",
  "tag": "<path d=\"M3 12V4h8l10 10-8 8z\"/><circle cx=\"7.5\" cy=\"8.5\" r=\"1.2\"/>",
  "chart": "<path d=\"M4 20V4M4 20h16\"/><path d=\"m8 15 3-4 3 2 5-6\"/>",
  "refresh": "<path d=\"M20 11a8 8 0 0 0-14-4l-2 2M4 4v5h5\"/><path d=\"M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5\"/>",
  "card": "<rect x=\"3\" y=\"5\" width=\"18\" height=\"14\" rx=\"2.5\"/><path d=\"M3 10h18M7 15h3\"/>",
  "gear": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1\"/>",
  "cart": "<path d=\"M3 4h2.5l2 11h10l2-8H7\"/><circle cx=\"9\" cy=\"19.5\" r=\"1.3\"/><circle cx=\"17\" cy=\"19.5\" r=\"1.3\"/>",
  "plus": "<path d=\"M12 5v14M5 12h14\"/>",
  "checkc": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m8 12.5 3 3 5-6\"/>",
  "check": "<path d=\"m5 12.5 4.5 4.5L19 7.5\"/>",
  "x": "<path d=\"M6 6l12 12M18 6 6 18\"/>",
  "clip": "<rect x=\"5\" y=\"4\" width=\"14\" height=\"17\" rx=\"2\"/><path d=\"M9 4h6v3H9zM8.5 12h7M8.5 16h5\"/>",
  "pin": "<path d=\"M9 3h6l-1 6 3 3v2H7v-2l3-3z\"/><path d=\"M12 14v7\"/>",
  "bolt": "<path d=\"M13 2 4 14h7l-1 8 9-12h-7z\"/>",
  "save": "<path d=\"M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z\"/><path d=\"M7 3v5h8V3M7 21v-7h10v7\"/>",
  "ban": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m5.7 5.7 12.6 12.6\"/>",
  "file": "<path d=\"M6 3h8l5 5v13H6z\"/><path d=\"M14 3v5h5M9 13h7M9 17h7\"/>",
  "game": "<rect x=\"2.5\" y=\"7\" width=\"19\" height=\"11\" rx=\"4\"/><path d=\"M7 10.5v4M5 12.5h4M15.5 11.5h.01M18 13.5h.01\"/>",
  "down": "<path d=\"M12 4v11M7 11l5 5 5-5M4 20h16\"/>",
  "note": "<rect x=\"2.5\" y=\"6\" width=\"19\" height=\"12\" rx=\"2\"/><circle cx=\"12\" cy=\"12\" r=\"2.6\"/><path d=\"M6 12h.01M18 12h.01\"/>",
  "warn": "<path d=\"M12 3.5 22 20H2z\"/><path d=\"M12 10v4.5M12 17.5h.01\"/>",
  "clock": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3.5 2\"/>",
  "pencil": "<path d=\"M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19z\"/><path d=\"M14 7l3 3\"/>",
  "crown": "<path d=\"M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z\"/>",
  "inbox": "<path d=\"M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z\"/><path d=\"M3 13h5l1 3h6l1-3h5\"/>",
  "hash": "<path d=\"M5 9h15M4 15h15M10 4 8 20M16 4l-2 16\"/>",
  "book": "<path d=\"M4 4.5A1.5 1.5 0 0 1 5.5 3H19v15H5.5A1.5 1.5 0 0 0 4 19.5z\"/><path d=\"M4 19.5A1.5 1.5 0 0 0 5.5 21H19v-3\"/>",
  "wand": "<path d=\"m4 20 10-10\"/><path d=\"m12 7 5 5\"/><path d=\"M18 3v3M16.5 4.5h3M20 12v2M19 13h2\"/>",
  "wallet": "<path d=\"M4 7a2 2 0 0 1 2-2h12v4\"/><path d=\"M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2z\"/><path d=\"M16 14.5h.01\"/>",
  "edit": "<path d=\"M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17zM14 7l3 3M12 20h8\"/>",
  "hour": "<path d=\"M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9\"/>",
  "power": "<path d=\"M12 3v9\"/><path d=\"M6.3 6.8a8 8 0 1 0 11.4 0\"/>"
};
const ICON_OF: Record<string, string> = {
  "🔑": "key",
  "📦": "box",
  "👥": "users",
  "🔌": "plug",
  "✅": "checkc",
  "📋": "clip",
  "💳": "card",
  "📌": "pin",
  "🗑": "trash",
  "📣": "mega",
  "📢": "mega",
  "♻": "refresh",
  "🔄": "refresh",
  "⚙": "gear",
  "⚡": "bolt",
  "👤": "user",
  "💾": "save",
  "💰": "wallet",
  "⛔": "ban",
  "☰": "menu",
  "📊": "chart",
  "📈": "chart",
  "📜": "file",
  "🏠": "home",
  "🎮": "game",
  "⬇": "down",
  "🔒": "lock",
  "➕": "plus",
  "＋": "plus",
  "💵": "note",
  "🏷": "tag",
  "⚠": "warn",
  "🕒": "clock",
  "✏": "pencil",
  "♛": "crown",
  "✕": "x",
  "📭": "inbox",
  "🔢": "hash",
  "✔": "check",
  "✓": "check",
  "✗": "x",
  "📘": "book",
  "🪄": "wand",
  "🛒": "cart",
  "💲": "dollar",
  "📝": "edit",
  "⏳": "hour",
  "⏻": "power",
  "▣": "wallet"
};
const PLAIN = new Set(["☰", "✕", "♛", "✔", "✓", "✗", "＋"]);
const EMOJI = /[\u{1F300}-\u{1FAFF}☀-➿⬆⬇＋⏳⏻▣]\uFE0F?/gu;

/** Text with its emoji turned into badge icons. */
export function em(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(EMOJI)) {
    const char = match[0].replace("\uFE0F", "");
    const name = ICON_OF[char];
    const path = name ? PATHS[name] : undefined;
    if (!path) continue;
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(<span key={at} className={PLAIN.has(char) ? "ei p" : "ei"} dangerouslySetInnerHTML={{ __html: `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>` }} />);
    last = at + match[0].length;
  }
  if (last === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)}</>;
}
/** Emoji removed, for places that cannot hold an icon (select options). */
export const noEmoji = (text: string) => text.replace(EMOJI, "").replace(/^\s+/, "");
