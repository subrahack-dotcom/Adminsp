import { describe, expect, it } from "vitest";
import { BAN_REASON_MAX, banDraft, readBan } from "@/lib/ban";

describe("ban with a reason", () => {
  it("a reason is optional and limited to what the server accepts", () => {
    expect(banDraft("  Shiv se baat kro ")).toEqual({ ok: true, reason: "Shiv se baat kro" });
    expect(banDraft("")).toEqual({ ok: true, reason: "" });
    expect(banDraft("x".repeat(BAN_REASON_MAX)).ok).toBe(true);
    expect(banDraft("x".repeat(BAN_REASON_MAX + 1)).ok).toBe(false);
  });
  it("the sign-in page shows the ban and its reason only when the server says the account is banned", () => {
    expect(readBan(JSON.stringify({ error: "This account has been banned", banned: true, reason: "Shiv se baat kro" }))).toEqual({ reason: "Shiv se baat kro" });
    expect(readBan(JSON.stringify({ error: "This account has been banned", banned: true }))).toEqual({ reason: "" });
    expect(readBan(JSON.stringify({ error: "Only the admin can sign in during maintenance" }))).toBeNull();
    expect(readBan("not json")).toBeNull();
    expect(readBan(undefined)).toBeNull();
  });
});
