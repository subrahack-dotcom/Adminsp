import { describe, expect, it } from "vitest";
import { COMPLAINT, complainantLine, guestDraft, messageDraft, savedGuestKey, statusLabel, ticketLogin } from "@/lib/complaints";

const guest = { name: " Ravi Kumar ", telegram: " @ravi_k ", phone: " +91 98765 43210 ", body: " A reseller took my money. " };
const nobody = { username: null, tier: null, parent_username: null, guest_name: null, guest_telegram: null, guest_phone: null };

describe("complaint chat with the admin", () => {
  it("a signed-in user only writes a message", () => {
    expect(messageDraft("  He took $5.\n")).toEqual({ ok: true, body: "He took $5." });
    expect(messageDraft("  ").ok).toBe(false);
  });
  it("refuses a message longer than the server accepts", () => {
    expect(messageDraft("x".repeat(COMPLAINT.bodyMax)).ok).toBe(true);
    expect(messageDraft("x".repeat(COMPLAINT.bodyMax + 1)).ok).toBe(false);
  });
  it("someone not signed in must give name, Telegram ID and phone number before the chat starts", () => {
    expect(guestDraft(guest)).toEqual({ ok: true, body: { name: "Ravi Kumar", telegram: "@ravi_k", phone: "+91 98765 43210", body: "A reseller took my money." } });
    expect(guestDraft({ ...guest, name: "" })).toEqual({ ok: false, error: "Enter your name" });
    expect(guestDraft({ ...guest, telegram: " " })).toEqual({ ok: false, error: "Enter your Telegram ID" });
    expect(guestDraft({ ...guest, phone: "" }).ok).toBe(false);
    expect(guestDraft({ ...guest, phone: "call me" }).ok).toBe(false);
    expect(guestDraft({ ...guest, body: "" }).ok).toBe(false);
  });
  it("a closed chat is shown as solved", () => {
    expect(statusLabel("open")).toBe("OPEN");
    expect(statusLabel("closed")).toBe("SOLVED");
  });
  it("tells the admin who is writing", () => {
    expect(complainantLine({ ...nobody, username: "ravi", tier: "user", parent_username: "big_seller" })).toBe("ravi · sub-seller of big_seller");
    expect(complainantLine({ ...nobody, username: "big_seller", tier: "reseller" })).toBe("big_seller · reseller");
    expect(complainantLine({ ...nobody, guest_name: "Ravi", guest_telegram: "@ravi_k", guest_phone: "98765" })).toBe("Guest: Ravi · Telegram @ravi_k · Phone 98765");
  });
  const secret = `ct_${"a1".repeat(32)}`;
  it("an earlier ticket opens with its Ticket ID and its full secret", () => {
    expect(ticketLogin({ number: " #12 ", secret: ` ${secret} ` })).toEqual({ ok: true, key: { number: "12", token: secret } });
    expect(ticketLogin({ number: "", secret }).ok).toBe(false);
    expect(ticketLogin({ number: "twelve", secret }).ok).toBe(false);
    expect(ticketLogin({ number: "12", secret: "" }).ok).toBe(false);
    expect(ticketLogin({ number: "12", secret: secret.slice(0, -1) }).ok).toBe(false);
  });
  it("the ticket saved in the browser opens again; a damaged one counts as no ticket", () => {
    expect(savedGuestKey(JSON.stringify({ number: "12", token: secret }))).toEqual({ number: "12", token: secret });
    expect(savedGuestKey(null)).toBeNull();
    expect(savedGuestKey("not json")).toBeNull();
    expect(savedGuestKey(JSON.stringify({ number: "12" }))).toBeNull();
    expect(savedGuestKey(JSON.stringify({ number: "12", token: "wrong" }))).toBeNull();
  });
});
