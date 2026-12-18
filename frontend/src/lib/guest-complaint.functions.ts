import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { COMPLAINT, TICKET_SECRET } from "./complaints";
import { openGuestTicket, readGuestTicket, sendGuestMessage, startGuestTicket } from "./guest-ticket.server";

const body = z.string().trim().min(1).max(COMPLAINT.bodyMax);
const token = z.string().regex(TICKET_SECRET);
const startInput = z.object({
  body,
  name: z.string().trim().min(COMPLAINT.nameMin).max(COMPLAINT.nameMax),
  telegram: z.string().trim().min(COMPLAINT.telegramMin).max(COMPLAINT.telegramMax),
  phone: z.string().trim().min(COMPLAINT.phoneMin).max(COMPLAINT.phoneMax),
});
const chatInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), token }),
  z.object({ action: z.literal("open"), token, number: z.string().regex(/^[1-9][0-9]{0,11}$/) }),
  z.object({ action: z.literal("send"), token, body }),
]);

// The sign-in page's complaint chat, open to visitors who are not signed in. The API server limits how often a ticket
// can be started and returns the ticket's secret once; every later call must carry that secret.
export const guestStart = createServerFn({ method: "POST" })
  .inputValidator((data) => startInput.parse(data))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return startGuestTicket(data);
  });

export const guestChat = createServerFn({ method: "POST" })
  .inputValidator((data) => chatInput.parse(data))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    if (data.action === "read") return readGuestTicket(data.token);
    if (data.action === "open") return openGuestTicket(data.number, data.token);
    return sendGuestMessage(data.token, data.body);
  });
