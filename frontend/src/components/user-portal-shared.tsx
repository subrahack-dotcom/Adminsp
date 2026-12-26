import { type KeyboardEvent as ReactKeyboardEvent } from "react";

import { portalIcon, type PortalIconName } from "./user-portal-icons";
import { PageIcon } from "@/components/icon";

import { useAdminQuery } from "@/components/admin/core";

export type UserPageId = "home" | "shop" | "purchases" | "transactions" | "reset" | "hosting" | "funds" | "subs" | "api" | "account" | "complaints";
export type Overview = {
  id: string;
  username: string;
  status: string;
  balance_cents: string;
  parent_id: string | null;
  tier: "user" | "reseller" | "pro";
  can_add_funds: boolean;
  can_sub_sellers: boolean;
  api_enabled: boolean;
  api_rate_limit: number | null;
  deposit_rate_bp: number;
  two_factor?: boolean;
  created_at: string;
  settings: {
    shopName: string;
    subSellerStartBalance: number | null;
    maintenanceOn: boolean;
    maintenanceMessage: string;
    apiDefaultLimit: number;
    addFundsMap?: string;
    // Rupee rates are typed by the admin; an older server may send them as text.
    inrPerUsd?: number | string | null;
    proInrPerUsd?: number | string | null;
  };
};
export const PAGE_META: Record<UserPageId, { title: string; icon: PortalIconName }> = {
  home: { title: "Home", icon: "home" },
  shop: { title: "Buy keys", icon: "key" },
  purchases: { title: "Key history", icon: "log" },
  transactions: { title: "Transactions", icon: "bank" },
  reset: { title: "Reset a key", icon: "reset" },
  hosting: { title: "Telegram bot", icon: "hosting" },
  funds: { title: "Add funds", icon: "deposit" },
  subs: { title: "Sub-sellers", icon: "users" },
  api: { title: "API Access", icon: "api" },
  account: { title: "Account and security", icon: "gear" },
  complaints: { title: "Complain to admin", icon: "complain" },
};
export const isUserPage = (page: string): page is UserPageId => page in PAGE_META;
/** A list entry that works by tap, Enter or Space. */
export const pressable = (press: () => void) => ({
  onClick: press,
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); press(); } },
});
export const useOverview = () => useAdminQuery<Overview>("/overview");

export function UserPageHead({ page }: { page: UserPageId }) {
  return <header className="page-head"><h1><PageIcon icon={portalIcon(PAGE_META[page].icon)} />{PAGE_META[page].title}</h1></header>;
}

/** keysToday, the two profits (bonus earned from sub-sellers) and the two spends (paid for own keys) come from a server of 2026-12-25.user-profit-1 or newer. */
export type Stats = { totalKeys: number; keysToday?: number; profitCents?: string; profitTodayCents?: string; /** The two parts of profitCents; from a server of 2026-12-26.seller-profit-1 or newer. */ subProfitCents?: string; botProfitCents?: string; spentCents?: string; spentTodayCents?: string; apiKeys: number; dashboardKeys: number; products: { id: string; name: string; keys: number }[]; usage: { day: string; calls: number; limited: number }[]; lastCall?: { at: string; ip: string | null } | null };
export const useStats = () => useAdminQuery<Stats>("/stats");
export const copy = (text: string, toast: (m: string, t?: "ok" | "bad") => void) => void navigator.clipboard?.writeText(text).then(() => toast("Copied", "ok"), () => toast("Could not copy", "bad"));

export type Plan = { id: string; number?: number; label: string; price_cents: number; stock: number | null; needs_guild_id?: boolean };
export type Product = { id: string; name: string; badge: string; disabled?: boolean; plans: Plan[] };
