import { Bot, House, CirclePlus, Megaphone, CalendarDays, Check, Lock, ClipboardList, Download, Gauge, Monitor, Phone, ShieldCheck, SlidersHorizontal, Clock3, CreditCard, FileText, Gamepad2, Hash, Hourglass, KeyRound, LockKeyhole, Plug, Plus, Power, RotateCcw, Save, TrendingUp, Users, Wallet, X, Zap, type LucideIcon } from "lucide-react";
import type { IconName } from "@/components/admin/core";

export type PortalIconName = IconName | "bolt" | "validity" | "quantity" | "statistics" | "home" | "hosting" | "logout" | "monitor" | "sun" | "download" | "copy" | "lock" | "phone" | "calendar" | "gauge" | "shield" | "complain";
const icons: Partial<Record<PortalIconName, LucideIcon>> = {
  key: KeyRound, catalog: Gamepad2, wallet: Wallet, deposit: CirclePlus,
  api: Plug, gear: LockKeyhole, users: Users, save: Save, cross: X,
  check: Check, clock: Clock3, plus: Plus, log: FileText, bank: CreditCard,
  reset: RotateCcw, bolt: Zap, validity: Hourglass, quantity: Hash,
  statistics: TrendingUp, home: House, hosting: Bot, logout: Power, monitor: Monitor, sun: SlidersHorizontal, download: Download, copy: ClipboardList, lock: Lock,
  phone: Phone, calendar: CalendarDays, gauge: Gauge, shield: ShieldCheck, complain: Megaphone,
};
export const portalIcon = (n: PortalIconName): LucideIcon => icons[n] ?? KeyRound;
export function PortalIcon({ n, p }: { n: PortalIconName; p?: boolean }) {
  const Icon = icons[n] ?? KeyRound;
  return <span className={p ? "ei p" : "ei"}><Icon aria-hidden="true" /></span>;
}