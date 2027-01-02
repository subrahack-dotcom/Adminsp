import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type ReactNode } from "react";
import { useAdmin } from "@/components/admin/core";
import { em } from "./emoji";

export type Plan = { id: string; label: string; days: number; price_cents: string };
export type HostedBot = { id: string; name: string; bot_username: string; admin_telegram_id: string; running: boolean; expires_at: string; created_at: string; last_error: string; token_problem: boolean; admin_off?: boolean };
export type HostingPayment = { id: string; bot_name: string; plan_label: string; days: number; price_cents: string; credit_cents?: string; kind: "new" | "renew"; created_at: string };
export type Hosting = { enabled: boolean; maxBots: number; bot_credit_cents?: string; plans: Plan[]; bots: HostedBot[]; payments: HostingPayment[] };

/** Rupees the way the bot's owner sees them: ₹1,234.5 */
export const rupee = (value: number | string | null | undefined) =>
  "₹" + (Math.round(Number(value ?? 0) * 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
/** A saved price as it sits in an input: no trailing zeros, empty when not set. */
export const priceText = (value: number | string | null | undefined) => (value ? String(+Number(value).toFixed(4)) : "");

/** "24d 8h left", "5h 12m left", "40m left", or "ended". */
export function leftText(seconds: number) {
  if (seconds <= 0) return "ended";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}
export const secondsLeft = (expiresAt: string, now = Date.now()) => Math.floor((new Date(expiresAt).getTime() - now) / 1000);
/** The badge on a bot card: the admin's own off switch first, then a token problem, then an ended plan, then whether the bot has reported in. */
export function botTag(bot: Pick<HostedBot, "running" | "expires_at" | "token_problem" | "admin_off">, now = Date.now()): { text: string; kind: "g" | "r" | "p" } {
  if (bot.admin_off) return { text: "Off by admin", kind: "r" };
  if (bot.token_problem) return { text: "Change token", kind: "r" };
  if (secondsLeft(bot.expires_at, now) <= 0) return { text: "Plan ended", kind: "r" };
  return bot.running ? { text: "Running", kind: "g" } : { text: "Starting…", kind: "p" };
}

/** The bot owner's clue that the original price moved since their last Load: a tag, no amounts. An older server sends nothing and no tag shows. */
export function PriceMoveTag({ change }: { change?: string | undefined }) {
  return change === "up" ? <span className="tag r" data-testid="price-move">{em("▲ Price up")}</span> : change === "down" ? <span className="tag r" data-testid="price-move">{em("▼ Price down")}</span> : null;
}

export function EmptyBox({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><div style={{ fontSize: 34 }}>{em("📭")}</div><b>{title}</b>{children}</div>;
}
export const Loading = () => <div className="empty">Loading…</div>;
export const LoadError = ({ error }: { error: unknown }) => <div className="note" style={{ color: "var(--bad)" }}>{error instanceof Error ? error.message : "Could not load"}</div>;
/** A button's content: its label, or the busy text with a spinner. */
export function Busy({ on, text = "", children }: { on: boolean; text?: string; children: ReactNode }) {
  return on ? <>{text} <span className="spin" /></> : <>{children}</>;
}

/** Runs a change, reloads what is on screen, and reports the real outcome. `busy` names the button being worked on. */
export function useShopAction() {
  const { toast, portal } = useAdmin();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const act = useCallback(async (key: string, job: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await job();
      await queryClient.invalidateQueries({ queryKey: [portal ? "portal" : "admin"] });
      if (done) toast(done, "ok");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Something went wrong", "bad");
      return false;
    } finally { setBusy(null); }
  }, [queryClient, toast, portal]);
  return { act, busy };
}
