// Complaint chat for a visitor who is not signed in. The guest holds the ticket's secret (shown once when the ticket starts
// and kept in their browser); the owner's API server recognises the ticket by it and returns nothing without it.
import { backendFetch } from "./admin-backend.server";
import type { GuestStart, GuestTicket } from "./complaints";
import { jsonRecord } from "./json";

type Refused = { ok: false; error: string };
/** ticket null = no ticket has this secret (any more). */
export type GuestReadResult = { ok: true; ticket: GuestTicket | null } | Refused;
export type GuestStartResult = { ok: true; number: string; token: string } | Refused;
const BASE = "/api/public/complaints";
const OFFLINE: Refused = { ok: false, error: "Complaints are not available right now. Please try again later." };

export async function readGuestTicket(token: string): Promise<GuestReadResult> {
  const result = await backendFetch(`${BASE}/read`, { method: "POST", body: { token } });
  if (result.ok) {
    const ticket: GuestTicket = JSON.parse(result.json);
    return { ok: true, ticket };
  }
  if (result.status === 404) return { ok: true, ticket: null };
  return { ok: false, error: result.error };
}
/** "I already have a ticket": the secret must belong to the Ticket ID the guest typed. */
export async function openGuestTicket(number: string, token: string): Promise<GuestReadResult> {
  const result = await readGuestTicket(token);
  if (!result.ok) return result;
  if (!result.ticket || String(result.ticket.number) !== number) return { ok: false, error: "Ticket ID or secret is wrong." };
  return result;
}
export async function startGuestTicket(input: GuestStart): Promise<GuestStartResult> {
  const result = await backendFetch(`${BASE}/start`, { method: "POST", body: input });
  // An older server does not know complaints yet.
  if (!result.ok) return result.status === 404 ? OFFLINE : { ok: false, error: result.error };
  const made = jsonRecord(result.json);
  const token = made["token"], number = made["number"];
  if (typeof token !== "string" || (typeof number !== "string" && typeof number !== "number")) return OFFLINE;
  return { ok: true, number: String(number), token };
}
export async function sendGuestMessage(token: string, body: string): Promise<GuestReadResult> {
  const result = await backendFetch(`${BASE}/send`, { method: "POST", body: { token, body } });
  if (!result.ok && result.status !== 409) return { ok: false, error: result.error };
  return readGuestTicket(token); // 409 = the admin closed it meanwhile; the fresh ticket shows that
}
