// Owner's rule: a hosted bot loads products only from an API whose key is set. No key set = no loading, and the screen says so.
// The Real Admin Shop is named only to bot owners the admin opened it for.
export const noApiKeyMessage = (directAllowed: boolean) => directAllowed
  ? "API key is not set, so products cannot be loaded. Add your Real Admin Shop API token or your Shop Collection API key in the Payment tab first."
  : "API key is not set, so products cannot be loaded. Add your Shop Collection API key in the Payment tab first.";

/** `api_auto` is true while no Shop Collection API key is saved; `direct_on` is true while the Real Admin Shop token is in use. */
export function botLoadSource(settings: { api_auto: boolean; direct_on: boolean }): "real" | "shop" | null {
  if (settings.direct_on) return "real";
  return settings.api_auto ? null : "shop";
}

export const REMOVE_SHOP_KEY_FIRST = "Remove your Shop Collection API key above first (empty it and save). Then you can set the Real Admin Shop API token here.";

/**
 * Owner's rule: a bot keeps only one of the two product API keys. Which boxes the Payment tab shows:
 * - Real Admin Shop not opened by the admin: only the Shop Collection box.
 * - Opened, no Shop Collection key saved: only the Real Admin Shop box.
 * - Opened, Shop Collection key saved: both, but the Real Admin Shop box is locked until that key is removed.
 */
export function apiKeyBoxes(settings: { api_auto: boolean; direct_allowed: boolean; direct_on: boolean }): { shop: boolean; real: "hidden" | "open" | "locked" } {
  if (!settings.direct_allowed) return { shop: true, real: "hidden" };
  if (settings.api_auto) return { shop: false, real: "open" };
  return { shop: true, real: settings.direct_on ? "open" : "locked" };
}

/**
 * Owner's rule: products, prices and the wallet that pays all belong to the account whose Shop Collection API key is saved in the bot.
 * `api_payer` is another account's username ("" = the bot owner's own key); `api_problem` says why the saved key does not work.
 */
export function keyStatus(settings: { api_payer?: string; api_problem?: string }): string {
  if (settings.api_problem) return `⚠ ${settings.api_problem} Until then your bot does not sell the shop's products.`;
  return settings.api_payer
    ? `✅ Set. This key belongs to ${settings.api_payer}: your bot sells that account's products at its price, and every sale is charged to that account's wallet.`
    : "✅ Set. This is your own key: your bot sells this shop's products at your price, and every sale is charged to your wallet.";
}
