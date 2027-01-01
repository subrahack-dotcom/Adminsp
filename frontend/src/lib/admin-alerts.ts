// Admin alerts of a hosted bot (the owner's second bot that privately reports deposits, payments and purchases), as the website
// shows and edits them. The server checks the same rules again on save (`cleanAlerts` in server/src/bot/alerts.js); keep the two in step.
import { tagsOf } from "./rich-text";
export type AlertKind = { id: string; label: string };
export type AlertsForm = { on: boolean; token: string; send_admin: boolean; extra_ids: string[]; events: Record<string, boolean> };
/** One real event the bot queued and how it ended; a test message is never in this list. */
export type RecentSend = { kind: string; state: string; created_at: string };
export type AlertsData = Omit<AlertsForm, "token"> & { allowed: true; token_hint: string; bot_username: string; kinds: AlertKind[]; max_ids: number; admin_tg_id: string; recent?: RecentSend[]; last_sale?: LastSale | null };

/** The bot's newest delivered sale: whether something was made for it, whether an old copy of the server handled it, and why nothing was made. */
export type LastSale = { item: string; at: string; sent: boolean; old_server: boolean; note: string };
/** What to tell the owner about their newest sale when nothing was sent for it, or null when there is nothing to tell. `what` names the message. */
export function lastSaleLine(sale: LastSale | null | undefined, what: "purchase message" | "alert"): string | null {
  if (!sale || sale.sent) return null;
  const which = `Your last sale (${sale.item}, ${new Date(sale.at).toLocaleString()})`;
  if (sale.old_server) return `${which} was handled by an old copy of the shop server, so no ${what} was made for it. Tell the admin: the old server is still running and must be stopped.`;
  if (sale.note) return `${which} made no ${what}: ${sale.note}`;
  return what === "alert" ? `${which} made no alert: purchase alerts were switched off or not saved at that moment.` : null;
}

/** How a queued message ended, in the owner's words. */
export const sendState = (state: string): string => (state === "done" ? "Sent" : state === "failed" ? "Not delivered (see Logs)" : "Waiting to be sent");

const TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const TG_ID = /^[1-9]\d{4,14}$/;

/** The typed IDs as they are sent: trimmed, empty ones dropped, each once. */
export const tidyIds = (ids: string[]): string[] => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];

/** What is wrong with the form, in the owner's words, or null when it can be saved. `hasToken` says a token is already saved. */
export function alertsProblem(f: AlertsForm, hasToken: boolean, maxIds = 5): string | null {
  const token = f.token.trim();
  if (token && !TOKEN.test(token)) return "Paste the alert bot token exactly as @BotFather sent it";
  const ids = tidyIds(f.extra_ids);
  if (ids.length > maxIds) return `At most ${maxIds} extra Telegram IDs`;
  const bad = ids.find((id) => !TG_ID.test(id));
  if (bad) return `"${bad.slice(0, 20)}" is not a Telegram ID. Enter numbers only, like 5400113187.`;
  if (f.on && !token && !hasToken) return "Paste the alert bot token first";
  if (f.on && !f.send_admin && !ids.length) return "Choose who gets the alerts: the bot admin, or add a Telegram ID";
  return null;
}

// Admin → Telegram bots → Alert design: what the server tells about each alert (`alertDesignView` in server/src/bot/alerts.js).
export type AlertField = { key: string; help: string; sample: string };
export type AlertDesignKind = { id: string; label: string; text: string; custom: boolean; default_text: string; fields: AlertField[] };
export type AlertDesignData = { max_text?: number; emoji_tokens?: boolean; /** true when the server reads text styles (rich-text.ts) in an alert */ text_styles?: boolean; kinds: AlertDesignKind[] };
/**
 * An alert's text with the made-up values in it, as `renderAlert` on the server does with the real ones: a line that names a value
 * this event does not have is left out, and another {word} stays as typed.
 */
export function alertPreview(text: string, fields: AlertField[]): string {
  const values = new Map(fields.map((f) => [f.key, f.sample]));
  const kept: string[] = [];
  // A text style that a left-out line opened or closed still opens or closes: its tags move to the next line that stays (`renderAlert` on the server).
  let carry = "";
  for (const line of text.split("\n")) {
    let empty = false;
    const filled = line.replace(/\{(\w+)\}/g, (all, key: string) => { const value = values.get(key); if (value === undefined) return all; if (value === "") empty = true; return value; });
    if (empty) carry += tagsOf(line); else { kept.push(carry + filled); carry = ""; }
  }
  const lastLine = kept.length - 1;
  if (carry && lastLine >= 0) kept[lastLine] = `${kept[lastLine] ?? ""}${carry}`;
  return kept.join("\n");
}
