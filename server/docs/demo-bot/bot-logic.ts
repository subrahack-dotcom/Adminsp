// Pure shop rules (shared by the bot, the dashboard and tests).
export type SpinOdds = {
  balance_pct: number;
  coupon_pct: number;
  balance_min: number;
  balance_max: number;
  coupon_min: number;
  coupon_max: number;
};

export const DEFAULT_ODDS: SpinOdds = {
  balance_pct: 20,
  coupon_pct: 15,
  balance_min: 1,
  balance_max: 10,
  coupon_min: 5,
  coupon_max: 15,
};

export function parseOdds(raw: unknown): SpinOdds {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (key: keyof SpinOdds) => {
    const v = Number(src[key]);
    return Number.isFinite(v) && v >= 0 ? v : DEFAULT_ODDS[key];
  };
  return {
    balance_pct: num("balance_pct"),
    coupon_pct: num("coupon_pct"),
    balance_min: num("balance_min"),
    balance_max: num("balance_max"),
    coupon_min: num("coupon_min"),
    coupon_max: num("coupon_max"),
  };
}

export type Prize = { type: "none" | "balance" | "coupon"; value: number };

/** roll and size are random numbers in [0, 1): roll picks the prize kind, size its amount. */
export function pickPrize(odds: SpinOdds, roll: number, size: number): Prize {
  const r = roll * 100;
  const between = (min: number, max: number) => Math.round(Math.min(min, max) + size * Math.abs(max - min));
  if (r < odds.balance_pct) return { type: "balance", value: between(odds.balance_min, odds.balance_max) };
  if (r < odds.balance_pct + odds.coupon_pct) {
    return { type: "coupon", value: Math.min(100, between(odds.coupon_min, odds.coupon_max)) };
  }
  return { type: "none", value: 0 };
}

export const MIN_DEPOSIT = 1;
export const MAX_DEPOSIT = 100000;

/** A typed INR amount, or null when it is not a valid amount. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/^₹/, "");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n >= MIN_DEPOSIT && n <= MAX_DEPOSIT ? n : null;
}

export function isValidUtr(text: string): boolean {
  return /^[A-Za-z0-9]{6,30}$/.test(text.trim());
}

/** Service IDs are digits only. */
export function isDigitsId(text: string): boolean {
  return /^\d{1,20}$/.test(text.trim());
}

/** Resellers pay the reseller price when the plan has one. */
export function priceFor(plan: { price: number; reseller_price: number | null }, isReseller: boolean): number {
  return isReseller && plan.reseller_price !== null ? Number(plan.reseller_price) : Number(plan.price);
}

export function applyCoupon(price: number, percent: number): number {
  const pct = Math.max(0, Math.min(100, percent));
  return Math.round(price * (100 - pct)) / 100;
}

export function resellerProgress(deposited: number, minimum: number): { pct: number; remaining: number } {
  if (minimum <= 0) return { pct: 100, remaining: 0 };
  return {
    pct: Math.max(0, Math.min(100, Math.floor((deposited / minimum) * 100))),
    remaining: Math.max(0, Math.round((minimum - deposited) * 100) / 100),
  };
}
