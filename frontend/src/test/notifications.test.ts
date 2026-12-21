import { describe, expect, it } from "vitest";
import { AUDIENCES, NOTICE_LOOK, keepText, noticeKind, noticeDraft, popupQueue, readByText, sentText, sentToText, type UserNotice } from "@/lib/notifications";

const copy = (id: string, read_at: string | null = null): UserNotice => ({ id, title: "", body: `message ${id}`, created_at: "2026-12-21T05:00:00Z", read_at });

describe("Sending a notification", () => {
  it("goes to all accounts, or to the one user the admin chose", () => {
    expect(noticeDraft({ title: " Sale ", body: " Prices are lower. ", to: "all", userId: "u1" })).toEqual({ ok: true, body: { title: "Sale", body: "Prices are lower." } });
    expect(noticeDraft({ title: "", body: "Hi", to: "one", userId: "u1" })).toEqual({ ok: true, body: { title: "", body: "Hi", userId: "u1" } });
  });
  it("goes to one kind of account only: users, resellers, pro resellers or sub-sellers", () => {
    expect(AUDIENCES.map((a) => a.label)).toEqual(["All accounts", "Users only", "Resellers only", "Pro Resellers only", "Sub-sellers only", "Single specific user"]);
    for (const to of ["user", "reseller", "pro", "sub"] as const) {
      // A chosen user left over from before is ignored: a group never carries a user id.
      expect(noticeDraft({ title: "", body: "Hi", to, userId: "u1" })).toEqual({ ok: true, body: { title: "", body: "Hi", audience: to } });
    }
  });
  it("is refused without a message, without a chosen user, or when too long", () => {
    expect(noticeDraft({ title: "", body: "   ", to: "all", userId: null })).toEqual({ ok: false, error: "Write the message first" });
    expect(noticeDraft({ title: "", body: "Hi", to: "one", userId: null })).toEqual({ ok: false, error: "Choose the user first" });
    expect(noticeDraft({ title: "", body: "x".repeat(1001), to: "all", userId: null }).ok).toBe(false);
    expect(noticeDraft({ title: "x".repeat(81), body: "Hi", to: "all", userId: null }).ok).toBe(false);
  });
});

describe("Pop-ups after sign-in", () => {
  it("show each unread notification once, the latest first", () => {
    const rows = [copy("3"), copy("2", "2026-12-21T06:00:00Z"), copy("1")];
    expect(popupQueue(rows, new Set()).map((n) => n.id)).toEqual(["3", "1"]);
    expect(popupQueue(rows, new Set(["3"])).map((n) => n.id)).toEqual(["1"]);
    expect(popupQueue(rows, new Set(["3", "1"]))).toEqual([]);
  });
});

describe("Notification wording", () => {
  it("says who it went to and how many read it", () => {
    expect(sentToText({ to_all: true, to_username: null })).toBe("ALL ACCOUNTS");
    expect(sentToText({ to_all: false, to_username: "ravi" })).toBe("ravi");
    expect(sentToText({ to_all: false, to_username: null, audience: "pro" })).toBe("PRO RESELLERS");
    expect(sentToText({ to_all: false, to_username: null, audience: "sub" })).toBe("SUB-SELLERS");
    expect(readByText({ recipients: 5, read_count: 2 })).toBe("Read by 2 of 5");
    expect(sentText(1)).toBe("Sent to 1 user");
    expect(sentText(12)).toBe("Sent to 12 users");
  });
  it("tells the user about the two days", () => {
    expect(keepText()).toBe("A notification is removed automatically 2 days after you read it.");
  });
});

describe("the symbol on a notification pop-up", () => {
  it("follows what the notification is about", () => {
    expect(noticeKind("Price update")).toBe("price");
    expect(noticeKind("Price update: My Bot")).toBe("price");
    expect(noticeKind("New products")).toBe("fresh");
    expect(noticeKind("New products: My Bot")).toBe("fresh");
    expect(noticeKind("Server maintenance tonight")).toBe("message");
    expect(noticeKind("")).toBe("message");
    expect(NOTICE_LOOK[noticeKind("New products")].symbol).toBe("🆕");
  });
});
