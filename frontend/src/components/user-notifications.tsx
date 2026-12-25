import { Ic } from "@/components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { ADMIN_INBOX_BASE, NOTICES_BASE, NOTICE_LOOK, keepText, noticeKind, popupQueue, type MyNotices, type UserNotice } from "@/lib/notifications";

// The pop-up sits above everything else on the page (menus, pop-ups, payment screens), as the owner asked.
const CSS = `.ntf-n { position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 9px; background: var(--hot); box-shadow: 0 0 12px 0 var(--hot); color: var(--bg); font-size: 11px; font-weight: 750; line-height: 18px; text-align: center; }
.ntf-veil { position: fixed; inset: 0; z-index: 300; display: flex; padding: 16px; background: var(--veil); overflow-y: auto; animation: fade .16s ease-out; }
.ntf-pop { --ntf: var(--acc); width: 100%; max-width: 400px; margin: auto; padding: 20px; border: 1px solid color-mix(in oklab, var(--ntf) 45%, var(--line)); border-radius: 6px 22px 6px 22px; background: linear-gradient(90deg, var(--ntf), var(--acc2), var(--hot)) top / 100% 2px no-repeat, var(--card); box-shadow: var(--shadow-pop), 0 0 60px -18px var(--ntf); animation: sheet .24s cubic-bezier(.2, .8, .2, 1); }
.ntf-pop.fresh { --ntf: var(--ok); }
.ntf-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--ntf); font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; text-shadow: 0 0 12px var(--ntf); }
.ntf-pop h3, .ntf-row h3 { margin: 6px 0 0; font-size: 17px; overflow-wrap: anywhere; }
.ntf-row h3 { font-size: 15px; }
.ntf-body { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
.ntf-row { padding: 12px 0; border-top: 1px solid var(--line); }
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
        <div className="ntf-h"><span>{look.label}</span>{queue.length > 1 ? <span>{queue.length} new</span> : null}</div>
        <NoticeText notice={now} />
        <button className="btn" style={{ marginTop: 12 }} onClick={close}>{queue.length > 1 ? "Next" : "OK"}</button>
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
    <Modal title="Notifications">
      <style>{CSS}</style>
      <div className="note">{keepText(list.data?.keep_days)}</div>
      {list.isLoading ? <div className="note" role="status" style={{ textAlign: "center", padding: 16 }}>Loading…</div> : null}
      {!list.isLoading && !rows.length ? <div className="note" style={{ textAlign: "center", padding: 16 }}>No notifications.</div> : null}
      {rows.map((n) => (
        <div className="ntf-row" key={n.id} data-testid="notice-row">
          <NoticeText notice={n} />
          <button className="btn ghost sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => void remove(n.id)}><Ic n="trash" /> Delete</button>
        </div>
      ))}
      {rows.length > 1 ? (
        sure ? (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn ghost sm" disabled={busy} onClick={() => setSure(false)}>Cancel</button>
            <button className="btn sm" style={{ flex: 1 }} disabled={busy} onClick={() => { setSure(false); void removeAll(); }}>Yes, delete all</button>
          </div>
        ) : <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => setSure(true)}><Ic n="trash" /> Delete all</button>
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
