import { useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { ADMIN_INBOX_BASE, NOTICES_BASE, NOTICE_LOOK, keepText, noticeKind, popupQueue, type MyNotices, type UserNotice } from "@/lib/notifications";

// The pop-up sits above everything else on the page (menus, pop-ups, payment screens), as the owner asked.
const CSS = `.ntf-bell { position: relative; display: grid; place-items: center; }
.ntf-bell svg { width: 18px; height: 18px; }
.ntf-bell .ntf-n { position: absolute; top: -6px; right: -6px; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 9px; background: #dc2626; color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
.ntf-veil { position: fixed; inset: 0; z-index: 300; display: flex; padding: calc(12px + env(safe-area-inset-top, 0px)) 12px 12px; background: rgba(0,0,0,.72); overflow-y: auto; }
.ntf-pop { --ntf: #f59e0b; width: 100%; max-width: 420px; margin: auto; border-radius: 20px; padding: 20px 16px 16px; text-align: center; color: var(--txt); background: linear-gradient(160deg, color-mix(in srgb, var(--ntf) 22%, rgb(20,12,6)), rgb(13,8,4) 60%); border: 2px solid var(--ntf); box-shadow: color-mix(in srgb, var(--ntf) 70%, transparent) 0 0 16px, color-mix(in srgb, var(--ntf) 30%, transparent) 0 0 46px; animation: ntf-in .28s ease-out; }
.ntf-pop.price { --ntf: #f59e0b; }
.ntf-pop.fresh { --ntf: #22c55e; }
.ntf-pop.message { --ntf: #38bdf8; }
.ntf-sym { width: 72px; height: 72px; margin: 0 auto 10px; display: grid; place-items: center; border-radius: 50%; font-size: 38px; line-height: 1; background: color-mix(in srgb, var(--ntf) 24%, transparent); border: 2px solid var(--ntf); box-shadow: color-mix(in srgb, var(--ntf) 55%, transparent) 0 0 22px; animation: ntf-ring 1.6s ease-in-out infinite; }
.ntf-pop .ntf-h { display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 13px; font-weight: 800; letter-spacing: .08em; color: var(--ntf); }
.ntf-new { padding: 2px 8px; border-radius: 999px; background: #dc2626; color: #fff; font-size: 11px; }
.ntf-pop h3 { margin: 10px 0 0; overflow-wrap: anywhere; }
.ntf-pop .ntf-body { text-align: left; }
.ntf-pop .btn { width: 100%; }
@keyframes ntf-in { from { opacity: 0; transform: scale(.9); } to { opacity: 1; transform: scale(1); } }
@keyframes ntf-ring { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.08); } }
@media (prefers-reduced-motion: reduce) { .ntf-pop, .ntf-sym { animation: none; } }
.ntf-body { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.ntf-row { border-top: 1px solid var(--line); padding: 10px 0; }
.ntf-row:first-of-type { border-top: 0; }`;

/** A shop user's own list, or on the admin's screens the main admin's own (what the automatic Load found). */
const useBase = () => (useAdmin().portal ? NOTICES_BASE : ADMIN_INBOX_BASE);
const useMyNotices = () => useAdminQuery<MyNotices>(useBase());

/** Reads and deletes the signed-in user's own notifications, then reads the list again. */
function useNoticeActions() {
  const { call, toast, portal } = useAdmin();
  const base = useBase();
  const KEY = [portal ? "portal" : "admin", base, {}];
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const send = async (job: () => Promise<unknown>, quiet = false) => {
    setBusy(true);
    try {
      await job();
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (error) {
      if (!quiet) toast(error instanceof Error ? error.message : "Something went wrong", "bad");
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    // A pop-up that could not be marked read stays unread under the bell; it is not shown again on this screen.
    read: (ids: string[]) => send(() => Promise.all(ids.map((id) => call("POST", `${base}/${id}/read`))), true),
    remove: (id: string) => send(() => call("DELETE", `${base}/${id}`)),
    removeAll: () => send(() => call("DELETE", base)),
  };
}

function NoticeText({ notice }: { notice: UserNotice }) {
  return (
    <>
      {notice.title ? <h3>{notice.title}</h3> : null}
      <p className="ntf-body">{notice.body}</p>
      <div className="note" style={{ marginTop: 6 }}>{when(notice.created_at)}</div>
    </>
  );
}

/** Each new notification is shown once, in the middle of the screen with the symbol of its subject, the latest first; closing one brings the next. */
export function NotificationPopups() {
  const list = useMyNotices();
  const { read } = useNoticeActions();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const queue = popupQueue(list.data?.data ?? [], closed);
  const now = queue[0];
  if (!now) return null;
  const kind = noticeKind(now.title), look = NOTICE_LOOK[kind];
  const close = () => {
    setClosed((old) => new Set([...old, now.id]));
    void read([now.id]);
  };
  return (
    <div className="ntf-veil" data-testid="notice-popup">
      <style>{CSS}</style>
      <div className={`ntf-pop ${kind}`} role="alertdialog" aria-modal="true" aria-label="Notification">
        <div className="ntf-sym" aria-hidden="true">{look.symbol}</div>
        <div className="ntf-h"><span>{look.label}</span>{queue.length > 1 ? <span className="ntf-new">{queue.length} NEW</span> : null}</div>
        <NoticeText notice={now} />
        <button className="btn" style={{ marginTop: 12 }} onClick={close}>{queue.length > 1 ? "OK, NEXT" : "OK"}</button>
      </div>
    </div>
  );
}

function BellList() {
  const list = useMyNotices();
  const { busy, read, remove, removeAll } = useNoticeActions();
  const [sure, setSure] = useState(false);
  const rows = list.data?.data ?? [];
  // Opening the bell reads whatever is still unread (a pop-up whose "read" did not reach the server).
  const marked = useRef(false);
  const unread = rows.filter((n) => !n.read_at).map((n) => n.id);
  useEffect(() => {
    if (marked.current || !unread.length) return;
    marked.current = true;
    void read(unread);
  });
  return (
    <Modal title="🔔 Notifications">
      <style>{CSS}</style>
      <div className="note">{keepText(list.data?.keep_days)}</div>
      {list.isLoading ? <div className="note" role="status" style={{ textAlign: "center", padding: 16 }}>Loading…</div> : null}
      {!list.isLoading && !rows.length ? <div className="note" style={{ textAlign: "center", padding: 16 }}>No notifications.</div> : null}
      {rows.map((n) => (
        <div className="ntf-row" key={n.id} data-testid="notice-row">
          <NoticeText notice={n} />
          <button className="btn ghost sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => void remove(n.id)}>Delete</button>
        </div>
      ))}
      {rows.length > 1 ? (
        sure ? (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn ghost sm" disabled={busy} onClick={() => setSure(false)}>Cancel</button>
            <button className="btn sm" style={{ flex: 1 }} disabled={busy} onClick={() => { setSure(false); void removeAll(); }}>YES, DELETE ALL</button>
          </div>
        ) : <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => setSure(true)}>DELETE ALL</button>
      ) : null}
    </Modal>
  );
}

/** The bell in the corner: every notification the user still has. Hidden while the shop's server does not know notifications yet. */
export function NotificationBell() {
  const { openModal } = useAdmin();
  const list = useMyNotices();
  if (!list.data) return null;
  const unread = list.data.data.filter((n) => !n.read_at).length;
  return (
    <button className="burger ntf-bell" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} onClick={() => openModal(<BellList />)}>
      <style>{CSS}</style>
      <Bell aria-hidden="true" />
      {unread ? <span className="ntf-n">{unread}</span> : null}
    </button>
  );
}
