// Pure formatting helpers for bot messages (shared by bot and tests).
export const DIVIDER = "━━━━━━━━━━━━━━━";

const SMALL_CAPS: Record<string, string> = {
  a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ",
  n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", s: "ꜱ", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ",
};

/** "Windows Keys" -> "Wɪɴᴅᴏᴡꜱ Kᴇʏꜱ" (first letter of each word stays a capital). */
export function smallCaps(text: string): string {
  return text
    .split(" ")
    .map((w) => {
      const first = w.charAt(0).toUpperCase();
      const rest = [...w.slice(1).toLowerCase()].map((ch) => SMALL_CAPS[ch] ?? ch).join("");
      return first + rest;
    })
    .join(" ");
}

export function rupees(n: number | string): string {
  return `₹${Number(n).toFixed(2)}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function header(emoji: string, title: string): string {
  return `${emoji} <b>${title}</b>\n${DIVIDER}`;
}

export function progressBar(pct: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(pct / 10)));
  return "▓".repeat(filled) + "░".repeat(10 - filled);
}

/** Today's date in IST as YYYY-MM-DD. */
export function istDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
}

/** Start of the current IST month as an ISO timestamp, plus its label. */
export function istMonth(d: Date = new Date()): { startIso: string; label: string } {
  const ymd = istDate(d);
  const [y, m] = ymd.split("-");
  const startIso = new Date(`${y ?? "1970"}-${m ?? "01"}-01T00:00:00+05:30`).toISOString();
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", month: "long", year: "numeric" }).format(d);
  return { startIso, label };
}

export function maskName(name: string): string {
  if (name.length <= 2) return `${name}***`;
  return `${name.slice(0, 2)}***${name.slice(-1)}`;
}

/** Referral commission, rounded to paise. */
export function commission(price: number, pct: number): number {
  return Math.round(price * pct) / 100;
}
