import { jsonRecord } from "./json";
// Ban with a reason. Mirrors BAN_REASON_MAX / banReason in server/src/validation.js; change both together.
export const BAN_REASON_MAX = 200;

/** The reason typed in the ban box, or why it cannot be saved. An empty reason is allowed. */
export function banDraft(reason: string): { ok: true; reason: string } | { ok: false; error: string } {
  const r = reason.trim();
  if (r.length > BAN_REASON_MAX) return { ok: false, error: `A reason can have at most ${BAN_REASON_MAX} characters` };
  return { ok: true, reason: r };
}
/** Reads the server's sign-in refusal: a banned account carries `banned: true` and the reason. */
export function readBan(body: string | undefined): { reason: string } | null {
  if (!body) return null;
  try {
    const parsed = jsonRecord(body);
    if (parsed["banned"] !== true) return null;
    const reason = parsed["reason"];
    return { reason: typeof reason === "string" ? reason.trim().slice(0, BAN_REASON_MAX) : "" };
  } catch {
    return null;
  }
}
