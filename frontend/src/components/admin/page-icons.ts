import { Activity, BotMessageSquare, BadgePercent, Bell, Bot, Box, Gauge, House, KeyRound, Landmark, Megaphone, RotateCcw, Settings, ShieldCheck, Tag, Truck, UserCog, Users, type LucideIcon } from "lucide-react";
import type { PageId } from "./core";

/** One icon per admin screen, shown in the menu and beside the page title. */
export const PAGE_ICONS: Record<PageId, LucideIcon> = {
  "a-home": House, "a-prod": Box, "a-price": BadgePercent, "a-src": Truck, "a-keys": KeyRound, "a-users": Users, "a-dep": Landmark, "a-cp": Tag, "a-comp": Megaphone, "a-notif": Bell,
  "a-host": Bot, "a-set": Settings, "a-reset": RotateCcw, "a-api": Gauge, "a-mgr": UserCog, "a-log": Activity, "a-acct": ShieldCheck, "a-ai": BotMessageSquare,
};
