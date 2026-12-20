import { jsonRecord } from "./json";
// Rules for a complaint chat with the main admin. Mirrors COMPLAINT and its schemas in server/src/complaints.js; change both together.
export const COMPLAINT = { bodyMax: 2000, nameMin: 2, nameMax: 60, telegramMin: 2, telegramMax: 60, phoneMin: 6, phoneMax: 20 } as const;
export const COMPLAINTS_BASE = "/complaints";

export type ComplaintMessage = { id: string; from_admin: boolean; body: string; created_at: string };
export type Ticket = { number: string | number; subject: string; status: "open" | "closed"; created_at: string; updated_at: string };
export type Complaint = Ticket & { id: string; unread: boolean };
export type AdminComplaint = Complaint & {
  user_id: string | null; username: string | null; tier: string | null; parent_username: string | null;
  guest_name: string | null; guest_telegram: string | null; guest_phone: string | null;
};
export type GuestTicket = Ticket & { guest_name: string; messages: ComplaintMessage[] };

type Refused = { ok: false; error: string };
/** One chat message, or the reason it cannot be sent. */
export function messageDraft(body: string): { ok: true; body: string } | Refused {
  const b = body.trim();
  if (!b) return { ok: false, error: "Write your message first" };
  if (b.length > COMPLAINT.bodyMax) return { ok: false, error: `A message can have at most ${COMPLAINT.bodyMax} characters` };
  return { ok: true, body: b };
}
export type GuestStart = { name: string; telegram: string; phone: string; body: string };
/** Someone who is not signed in must give a name, Telegram ID and phone number before the chat starts. */
export function guestDraft(input: GuestStart): { ok: true; body: GuestStart } | Refused {
  const name = input.name.trim(), telegram = input.telegram.trim(), phone = input.phone.trim();
  if (name.length < COMPLAINT.nameMin || name.length > COMPLAINT.nameMax) return { ok: false, error: "Enter your name" };
  if (telegram.length < COMPLAINT.telegramMin || telegram.length > COMPLAINT.telegramMax) return { ok: false, error: "Enter your Telegram ID" };
  if (phone.length < COMPLAINT.phoneMin || phone.length > COMPLAINT.phoneMax || !/^\+?[0-9][0-9 -]*$/.test(phone)) return { ok: false, error: "Enter your phone number (digits only)" };
  const message = messageDraft(input.body);
  return message.ok ? { ok: true, body: { name, telegram, phone, body: message.body } } : message;
}
export const ticketLabel = (t: Pick<Ticket, "number">) => `Ticket #${t.number}`;
/** The owner's wording: a chat is closed once it is solved. */
export const statusLabel = (status: Ticket["status"]) => (status === "open" ? "OPEN" : "SOLVED");
/** Who the admin is talking to: a signed-in user by username and role, a guest by the details they gave. */
export function complainantLine(c: Pick<AdminComplaint, "username" | "tier" | "parent_username" | "guest_name" | "guest_telegram" | "guest_phone">) {
  if (!c.username) return `Guest: ${c.guest_name ?? "?"} · Telegram ${c.guest_telegram ?? "?"} · Phone ${c.guest_phone ?? "?"}`;
  const role = c.parent_username ? `sub-seller of ${c.parent_username}` : c.tier === "pro" ? "pro reseller" : c.tier === "reseller" ? "reseller" : "user";
  return `${c.username} · ${role}`;
}

/** What a guest keeps to reopen their chat: the ticket's number and its secret (the server's `ticketToken` format). */
export type GuestKey = { number: string; token: string };
export const TICKET_SECRET = /^ct_[0-9a-f]{64}$/;
/** "I already have a ticket": the Ticket ID (with or without #) and the secret, or the reason they cannot be used. */
export function ticketLogin(input: { number: string; secret: string }): { ok: true; key: GuestKey } | Refused {
  const number = input.number.trim().replace(/^#/, "").trim();
  if (!/^[1-9][0-9]{0,11}$/.test(number)) return { ok: false, error: "Enter your Ticket ID (numbers only)" };
  const token = input.secret.trim();
  if (!TICKET_SECRET.test(token)) return { ok: false, error: "Paste the full secret you got with your ticket" };
  return { ok: true, key: { number, token } };
}
const text = (field: unknown) => (typeof field === "string" || typeof field === "number" ? String(field) : "");
/** Reads the ticket saved in this browser; anything damaged counts as no ticket. */
export function savedGuestKey(raw: string | null): GuestKey | null {
  if (!raw) return null;
  try {
    const value = jsonRecord(raw);
    const checked = ticketLogin({ number: text(value["number"]), secret: text(value["token"]) });
    return checked.ok ? checked.key : null;
  } catch {
    return null;
  }
}
