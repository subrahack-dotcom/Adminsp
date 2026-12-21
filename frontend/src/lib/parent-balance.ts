// The parent shop reports its balance in USD (balance_usd) plus its own INR figure at its own rate.
// The owner's rule: show INR as USD x the rate the admin saved in Settings, never the parent's rate.
export type ParentBalanceReply = { balance?: number | string | null; currency?: string | null; balance_usd?: number | string | null };

const amount = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const two = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function parentBalanceUsd(reply: ParentBalanceReply): number | null {
  const usd = amount(reply.balance_usd);
  if (usd !== null) return usd;
  return (reply.currency ?? "").toUpperCase() === "USD" ? amount(reply.balance) : null;
}

export function parentBalanceText(reply: ParentBalanceReply, inrPerUsd: number | null | undefined): string {
  const usd = parentBalanceUsd(reply);
  if (usd === null) return `${reply.balance ?? "?"} ${reply.currency ?? ""}`.trim() + " (the parent shop did not send a USD amount)";
  const rate = amount(inrPerUsd);
  if (rate === null || rate <= 0) return `$${two(usd)} USD (set "₹ for $1 of balance" in Settings to see INR)`;
  const inr = Math.round(usd * rate * 100) / 100;
  return `$${two(usd)} USD = ₹${two(inr)} INR (at ₹${rate} per $1)`;
}

/** One line under "₹ for $1" on the Parent shop card: what the parent's dollar is worth in this shop. Mirrors `parentCostCents` on the server. */
export function parentRateText(usdInr: number | null, inrPerUsd: number | null | undefined): string {
  if (!usdInr) return "Empty: the parent shop's $1 counts as $1 in your shop.";
  if (!inrPerUsd || inrPerUsd <= 0) return 'Set "₹ for $1 of balance (users)" in Settings first: the parent shop\'s dollar prices are turned into your shop\'s dollars with it.';
  return `$1 at the parent shop = ₹${usdInr} = $${(Math.round((usdInr / inrPerUsd) * 100) / 100).toFixed(2)} in your shop (at ₹${inrPerUsd} for $1)`;
}
