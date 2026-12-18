// Bantibhaiya Shop card (Admin → Sources). The server keeps the same rules in server/src/banti.js and server/src/routes/manage.js; change both together.
export const BANTI_BASE = "/sources/banti";
export const BANTI_DEFAULT_URL = "https://bantibhaiya.to/api/reseller_v1.php";

/** The typed "₹ per credit" as a number, or null when it is empty, not a number, zero or above 100000. */
export function readCreditInr(text: string): number | null {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 && value <= 100000 ? value : null;
}

/** Cost of a plan in this shop's cents: credits x ₹ per credit / ₹ for $1. Mirrors `bantiCostCents` on the server. */
export const creditCostCents = (credits: number, creditInr: number, inrPerUsd: number) => Math.round((credits * creditInr) / inrPerUsd * 100);

/** One line telling the admin what a credit costs in dollars, or what is still missing. */
export function creditRateText(creditInr: number | null, inrPerUsd: number | null): string {
  if (!creditInr) return "Enter ₹ per credit to see what a credit costs in dollars.";
  if (!inrPerUsd || inrPerUsd <= 0) return 'Set "₹ for $1 of balance (users)" in Settings first: a credit price is turned into dollars with it.';
  return `1 credit = ₹${creditInr} = $${(creditCostCents(1, creditInr, inrPerUsd) / 100).toFixed(2)} (at ₹${inrPerUsd} for $1)`;
}

type Saved = { url: string; creditInr: number };
/** What Save sends for the connection: only keys that were typed, so saved keys are never wiped. Returns a message when a box is wrong. */
export function bantiSaveBody(form: { url: string; apiKey: string; masterKey: string; creditInr: string }, saved: Saved): { url: string; apiKey?: string; masterKey?: string; creditInr?: number } | string {
  const url = form.url.trim() || BANTI_DEFAULT_URL;
  if (!url.startsWith("https://")) return "The Base URL must start with https://";
  const typed = form.creditInr.trim();
  const rate = readCreditInr(typed);
  if (typed && rate === null) return "₹ per credit must be a number above 0";
  if (!typed && !(saved.creditInr > 0)) return "Enter ₹ per credit, for example 15";
  return { url, ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}), ...(form.masterKey.trim() ? { masterKey: form.masterKey.trim() } : {}), ...(rate !== null ? { creditInr: rate } : {}) };
}
