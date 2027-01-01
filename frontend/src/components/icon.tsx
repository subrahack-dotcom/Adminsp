import {
  Ban, Bell, Bot, Box, Check, Clock3, Coins, CreditCard, Download, Eye, EyeOff, FileText, Gift, Hourglass, Image, KeyRound, LayoutGrid, LifeBuoy, ListPlus, Megaphone,
  MessageCircle, MousePointerClick, Palette, Percent, Plug, Plus, Power, RefreshCw, Save, Send, ShieldCheck, ShoppingCart, SlidersHorizontal, Smile,
  Sparkles, Store, Tag, Ticket, ToggleRight, Trash2, Trophy, Undo2, UserPlus, Users, Wallet, Zap, type LucideIcon,
} from "lucide-react";

const ICONS = {
  ban: Ban, bell: Bell, bot: Bot, box: Box, check: Check, clock: Clock3, coins: Coins, card: CreditCard, download: Download, eye: Eye, "eye-off": EyeOff, log: FileText,
  gift: Gift, wait: Hourglass, image: Image, key: KeyRound, grid: LayoutGrid, help: LifeBuoy, "list-plus": ListPlus, megaphone: Megaphone, chat: MessageCircle,
  tap: MousePointerClick, palette: Palette, percent: Percent, plug: Plug, plus: Plus, power: Power, refresh: RefreshCw, save: Save, send: Send,
  shield: ShieldCheck, cart: ShoppingCart, sliders: SlidersHorizontal, smile: Smile, spark: Sparkles, store: Store, tag: Tag, ticket: Ticket,
  switch: ToggleRight, trash: Trash2, trophy: Trophy, undo: Undo2, "user-plus": UserPlus, users: Users, wallet: Wallet, zap: Zap,
} satisfies Record<string, LucideIcon>;
export type IcName = keyof typeof ICONS;

/** The line icon in front of a card title or a button label. Decoration only: the words beside it carry the meaning. */
export function Ic({ n }: { n: IcName }) {
  const Icon = ICONS[n];
  return <span className="ei"><Icon aria-hidden="true" /></span>;
}

/** The coloured badge in front of a page title; `icon` is the same icon the menu shows for that page. */
export function PageIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <span className="page-ic"><Icon aria-hidden="true" /></span>;
}
