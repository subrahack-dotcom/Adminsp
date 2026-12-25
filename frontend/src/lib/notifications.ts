// Notifications the main admin sends to shop users. Mirrors NOTICE and the send schema in server/src/notices.js; change both together.
export const NOTICE = { titleMax: 80, bodyMax: 1000, keepDays: 2 } as const;
export const NOTICES_BASE = "/notifications";
/** The main admin's own bell (price changes found by the automatic Load); `/notifications` on the admin side is what the admin sent. */
export const ADMIN_INBOX_BASE = "/inbox";

/** One user's own copy. `read_at` is set when they close its pop-up; the server removes the copy two days later. */
export type UserNotice = { id: string; title: string; body: string; created_at: string; read_at: string | null };
export type MyNotices = { data: UserNotice[]; unread: number; keep_days?: number };
/** What the admin sent. `read_count` stays after the users' copies are gone. */
export type SentNotice = { id: string; title: string; body: string; to_all: boolean; to_username: string | null; audience?: string; recipients: number; read_count: number; created_at: string };

/** Who a notification can be sent to. Mirrors AUDIENCES in server/src/notices.js; "one" is a single chosen user. */
export const AUDIENCES = [
  { id: "all", label: "All accounts", tag: "ALL ACCOUNTS" },
  { id: "user", label: "Users only", tag: "USERS" },
  { id: "reseller", label: "Resellers only", tag: "RESELLERS" },
  { id: "pro", label: "Pro Resellers only", tag: "PRO RESELLERS" },
  { id: "sub", label: "Sub-sellers only", tag: "SUB-SELLERS" },
  { id: "one", label: "Single specific user", tag: "1 USER" },
] as const;
export type Audience = (typeof AUDIENCES)[number]["id"];
export const isAudience = (value: string): value is Audience => AUDIENCES.some((a) => a.id === value);

type Refused = { ok: false; error: string };
export type NoticeDraft = { title: string; body: string; to: Audience; userId: string | null };
/** What is sent to the server, or the reason it cannot be sent. */
export function noticeDraft(input: NoticeDraft): { ok: true; body: { title: string; body: string; userId?: string; audience?: Exclude<Audience, "all" | "one"> } } | Refused {
  const title = input.title.trim(), body = input.body.trim();
  if (!body) return { ok: false, error: "Write the message first" };
  if (body.length > NOTICE.bodyMax) return { ok: false, error: `A message can have at most ${NOTICE.bodyMax} characters` };
  if (title.length > NOTICE.titleMax) return { ok: false, error: `A title can have at most ${NOTICE.titleMax} characters` };
  if (input.to === "all") return { ok: true, body: { title, body } };
  if (input.to !== "one") return { ok: true, body: { title, body, audience: input.to } };
  if (!input.userId) return { ok: false, error: "Choose the user first" };
  return { ok: true, body: { title, body, userId: input.userId } };
}

/**
 * Owner's rule: every notification pops up once, the latest first, one after another.
 * A pop-up waits only for copies that were never read and were not closed on this screen already.
 */
export const popupQueue = (rows: UserNotice[], closed: ReadonlySet<string>) => rows.filter((n) => !n.read_at && !closed.has(n.id));

/** What a notification is about, read from the titles the server writes (server/src/shop-news.js, auto-load.js); anything else is a message from the admin. */
export type NoticeKind = "price" | "fresh" | "message";
export const noticeKind = (title: string): NoticeKind => (/^price update/i.test(title) ? "price" : /^new products?/i.test(title) ? "fresh" : "message");
/** The symbol and the word shown on top of a pop-up, so its subject is clear at a glance. */
export const NOTICE_LOOK: Record<NoticeKind, { symbol: string; label: string }> = {
  price: { symbol: "💰", label: "Price update" },
  fresh: { symbol: "🆕", label: "New product" },
  message: { symbol: "📢", label: "Notification" },
};

export function sentToText(n: Pick<SentNotice, "to_all" | "to_username" | "audience">) {
  if (n.to_username) return n.to_username;
  return AUDIENCES.find((a) => a.id === (n.audience ?? (n.to_all ? "all" : "one")))?.tag ?? "1 USER";
}
export const readByText = (n: Pick<SentNotice, "recipients" | "read_count">) => `Read by ${Math.min(n.read_count, n.recipients)} of ${n.recipients}`;
export const sentText = (recipients: number) => `Sent to ${recipients} user${recipients === 1 ? "" : "s"}`;
/** Shown under the bell so nobody is surprised when a notification is gone. */
export const keepText = (days: number = NOTICE.keepDays) => `A notification is removed automatically ${days} day${days === 1 ? "" : "s"} after you read it.`;
