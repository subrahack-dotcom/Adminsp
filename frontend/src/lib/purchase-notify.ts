// Purchase notifications of a hosted bot, as the website shows and edits them. The server checks the same rules again on save
// (`cleanNotify` in server/src/bot/notify.js); keep the two in step.
export type NotifyButtonKind = "bot" | "dm" | "link";
export type ButtonColor = "red" | "green" | "blue" | "yellow";
export type NotifyButton = { label: string; kind: NotifyButtonKind; value: string; color?: ButtonColor };
export type NotifyConfig = { broadcast_on: boolean; group_on: boolean; text: string; group_chat: string; group_topic: string; channel_on: boolean; channel_chat: string; buttons: NotifyButton[] };

export const BUTTON_KINDS: [NotifyButtonKind, string][] = [["bot", "Open my bot (Start)"], ["dm", "Message a username (DM)"], ["link", "Custom link"]];
/**
 * The colours a button can have, with the shade the preview paints. Telegram itself has red, green and blue buttons only;
 * a yellow button is sent with a 🟡 before its name (`noticeButtons` on the server), and the preview shows the same.
 */
export const BUTTON_COLORS: { id: ButtonColor; label: string; shade: string }[] = [
  { id: "red", label: "Red", shade: "#dc2626" }, { id: "green", label: "Green", shade: "#16a34a" }, { id: "blue", label: "Blue", shade: "#2563eb" }, { id: "yellow", label: "Yellow", shade: "#eab308" },
];
/** The button's name as Telegram shows it. */
export const buttonText = (b: NotifyButton): string => `${b.color === "yellow" ? "🟡 " : ""}${b.label || "Button"}`;
export const FIELD_HELP: Record<string, string> = {
  name: "buyer's name", masked_name: "buyer's name, partly hidden", username: "buyer's @username", user_id: "buyer's Telegram ID, partly hidden", product: "product name", plan: "plan / duration", price: "price paid", shop: "your shop name", masked_key: "the key, hidden except its last 3 characters", time: "delivery date and time (India)",
};

/** A channel as people paste it: @name, -100…, or the link of the channel or of one of its posts. Mirrors `channelChat` on the server. */
export function isChannel(typed: string): boolean {
  const v = typed.trim(), link = /^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(.+)$/i.exec(v)?.[1];
  if (!link) return /^(-?\d{5,16}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(v);
  return /^c\/\d{5,13}(?:\/\d+)*\/?(?:\?.*)?$/.test(link) || /^(?:s\/)?[A-Za-z][A-Za-z0-9_]{3,31}(?:\/\d+)?\/?(?:\?.*)?$/.test(link);
}
/** How long a message is for Telegram: a premium emoji written as {e<n>} counts as one emoji. Mirrors `captionLength` on the server. */
export const captionLength = (text: string): number => text.replace(/\{e\d{1,6}\}/g, "⭐️").length;

/** What is wrong with the form, in the owner's words, or null when it can be saved. */
export function notifyProblem(c: NotifyConfig, maxButtons = 2): string | null {
  if ((c.broadcast_on || c.group_on || c.channel_on) && !c.text.trim()) return "Write the purchase message first";
  if (c.group_on && !c.group_chat.trim()) return "Enter the Group ID first";
  if (c.group_chat.trim() && !/^(-?\d{5,16}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(c.group_chat.trim())) return "Group ID must look like -1001234567890, or @groupusername for a public group";
  if (c.group_topic.trim() && !/^[1-9]\d{0,9}$/.test(c.group_topic.trim())) return "Topic ID must be a number";
  if (c.channel_on && !c.channel_chat.trim()) return "Enter the channel first";
  if (c.channel_chat.trim() && !isChannel(c.channel_chat)) return "Channel must look like @channelname, -1001234567890, or a link to one of its posts";
  return buttonsProblem(c.buttons, maxButtons);
}

/** The button rules alone; a broadcast uses the same buttons as a purchase notification. */
export function buttonsProblem(buttons: NotifyButton[], maxButtons = 2): string | null {
  if (buttons.length > maxButtons) return `At most ${maxButtons} buttons`;
  for (const b of buttons) {
    if (!b.label.trim()) return "Give every button a name";
    if (b.kind === "dm" && !/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(b.value.trim())) return `Button "${b.label.trim()}": enter a Telegram username like @yourname`;
    if (b.kind === "link" && !/^https:\/\/\S+$/.test(b.value.trim())) return `Button "${b.label.trim()}": the link must start with https://`;
  }
  return null;
}
/** Buttons as they are sent to the server: trimmed, an "open my bot" button carries no value, and a colour goes along only when one was chosen. */
export const tidyButtons = (buttons: NotifyButton[]): NotifyButton[] => buttons.map((b) => ({ label: b.label.trim(), kind: b.kind, value: b.kind === "bot" ? "" : b.value.trim(), ...(b.color ? { color: b.color } : {}) }));

/** How the message will read for a made-up buyer, so the owner sees the {words} filled in. */
export function notifyPreview(text: string, shop: string): string {
  const sample: Record<string, string> = { name: "Rahul", masked_name: "Ra***l", username: "@rahul", user_id: "85****57", product: "Sample Product", plan: "7 Days", price: "₹199.00", shop, masked_key: "**********************D35", time: "2026-12-15 17:24:54" };
  return text.replace(/\{(\w+)\}/g, (all, key: string) => sample[key] ?? all);
}
