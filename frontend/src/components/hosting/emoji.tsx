// Icon set of the shop pages: an emoji in text becomes the same clean line icon the rest of the app uses (lucide).
// An emoji without an icon here stays as it is.
import { Fragment, type ReactNode } from "react";
import {
  ArrowUpRight, Ban, Banknote, BookOpen, Bot, Box, CalendarDays, ChartLine, Check, CircleAlert, CircleCheck, CircleDollarSign, ClipboardList, Clock3,
  CreditCard, Crown, Download, Eye, EyeOff, FileText, FlaskConical, Folder, FolderTree, Gamepad2, Hash, Hourglass, House, IdCard, Inbox, KeyRound,
  Lock, Megaphone, Menu, PackageX, Palette, Pencil, Phone, Pin, Plug, Plus, Power, RefreshCw, Save, Search, Settings, ShieldCheck, ShoppingCart,
  SquarePen, Star, Tag, Trash2, TrendingDown, TrendingUp, TriangleAlert, User, Users, Wallet, WandSparkles, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";

const ICON_OF: Record<string, LucideIcon> = {
  "🔑": KeyRound, "📦": Box, "👥": Users, "🔌": Plug, "✅": CircleCheck, "📋": ClipboardList, "💳": CreditCard, "📌": Pin, "🗑": Trash2,
  "📣": Megaphone, "📢": Megaphone, "♻": RefreshCw, "🔄": RefreshCw, "⚙": Settings, "⚡": Zap, "👤": User, "💾": Save, "💰": Wallet, "👛": Wallet,
  "⛔": Ban, "🚫": Ban, "☰": Menu, "📊": ChartLine, "📈": ChartLine, "📜": FileText, "🏠": House, "🎮": Gamepad2, "⬇": Download, "🔒": Lock,
  "➕": Plus, "＋": Plus, "💵": Banknote, "🏷": Tag, "⚠": TriangleAlert, "🕒": Clock3, "✏": Pencil, "✎": Pencil, "♛": Crown, "👑": Crown, "✕": X, "✗": X,
  "📭": Inbox, "🔢": Hash, "✔": Check, "✓": Check, "📘": BookOpen, "🪄": WandSparkles, "🛒": ShoppingCart, "💲": CircleDollarSign, "📝": SquarePen,
  "⏳": Hourglass, "⏻": Power, "▣": Wallet, "🤖": Bot, "🎨": Palette, "🙈": EyeOff, "👁": Eye, "🛠": Wrench, "🔍": Search, "⭐": Star,
  "📂": Folder, "📁": Folder, "🗂": FolderTree, "🗃": FolderTree, "📞": Phone, "🆔": IdCard, "📅": CalendarDays, "🗓": CalendarDays, "🛡": ShieldCheck,
  "🧪": FlaskConical, "🔴": CircleAlert, "▲": TrendingUp, "▼": TrendingDown, "↗": ArrowUpRight, "📤": PackageX,
};
// Small marks that sit inside a line of text keep the text colour.
const PLAIN = new Set(["☰", "✕", "♛", "✔", "✓", "✗", "＋", "✎", "▲", "▼", "↗", "🔴"]);
const EMOJI = /[\u{1F300}-\u{1FAFF}☀-➿⬆⬇＋⏳⏻▣▲▼↗]\uFE0F?/gu;

/** One emoji as its icon, for a place that holds nothing else (a button, an avatar). */
export function Ei({ of, plain }: { of: string; plain?: boolean }) {
  const Icon = ICON_OF[of];
  return Icon ? <span className={plain ? "ei p" : "ei"}><Icon aria-hidden="true" /></span> : <>{of}</>;
}

/** Text with its emoji turned into icons. */
export function em(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(EMOJI)) {
    const char = match[0].replace("\uFE0F", "");
    const Icon = ICON_OF[char];
    if (!Icon) continue;
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(<span className={PLAIN.has(char) ? "ei p" : "ei"}><Icon aria-hidden="true" /></span>);
    last = at + match[0].length;
  }
  if (last === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)}</>;
}
/** Emoji removed, for places that cannot hold an icon (select options). */
export const noEmoji = (text: string) => text.replace(EMOJI, "").replace(/^\s+/, "");
