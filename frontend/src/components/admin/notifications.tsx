import { useState } from "react";
import { ApiError, ListState, Pager, useAction, useAdmin, useAdminQuery, when, type Paged } from "@/components/admin/core";
import { AUDIENCES, NOTICE, NOTICES_BASE, isAudience, noticeDraft, readByText, sentText, sentToText, type Audience, type SentNotice } from "@/lib/notifications";

type Picked = { id: string; username: string };

/** Home screen shortcut; only the main admin sends notifications. */
export function NotificationsHomeCard() {
  const { role, go } = useAdmin();
  if (role !== "admin") return null;
  return (
    <div className="card" data-testid="notifications-home">
      <div className="h2"><h3>🔔 Notifications</h3></div>
      <div className="note">Send a message to all accounts, to one kind of account or to one user. It pops up once when they open their dashboard.</div>
      <button className="btn sm" style={{ marginTop: 8 }} onClick={() => go("a-notif")}>SEND NOTIFICATION</button>
    </div>
  );
}

function UserPicker({ picked, onPick }: { picked: Picked | null; onPick: (user: Picked | null) => void }) {
  const [q, setQ] = useState("");
  const found = useAdminQuery<Paged<Picked>>("/users", { q: q.trim(), limit: "8" }, !picked && q.trim().length > 0);
  if (picked) {
    return (
      <div className="sw" data-testid="picked-user"><span>To: <b>{picked.username}</b></span><button className="btn ghost sm" style={{ width: "auto" }} onClick={() => onPick(null)}>Change</button></div>
    );
  }
  const rows = found.data?.data ?? [];
  return (
    <>
      <div className="inp"><input aria-label="Search user" placeholder="Type a username…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {q.trim() && !found.isLoading && !rows.length ? <div className="note" style={{ marginTop: 6 }}>No user with that name.</div> : null}
      {rows.map((u) => (
        <button key={u.id} type="button" className="sub" style={{ display: "block", width: "100%", textAlign: "left", color: "inherit", cursor: "pointer", marginTop: 6 }} onClick={() => { onPick({ id: u.id, username: u.username }); setQ(""); }}>
          <div className="h" style={{ marginBottom: 0 }}><span style={{ overflowWrap: "anywhere" }}>{u.username}</span></div>
        </button>
      ))}
    </>
  );
}

export function AdminNotificationsPage() {
  const { call, role, go, toast } = useAdmin();
  const { run, busy } = useAction();
  const main = role === "admin";
  const [to, setTo] = useState<Audience>("all");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<string | null>(null);
  const list = useAdminQuery<Paged<SentNotice>>(NOTICES_BASE, { page: String(page), limit: "20" }, main);
  const rows = list.data?.data ?? [];
  const head = <><button className="back" onClick={() => go("a-home")}>‹ Control Center</button><div className="page-t">🔔 Notifications</div></>;

  if (!main) return <>{head}<div className="note">Only the main admin can send notifications.</div></>;
  if (list.error instanceof ApiError && list.error.status === 404) {
    return <>{head}<div className="card"><b>Server update needed</b><div className="note" style={{ marginTop: 6 }}>Notifications start working after the server folder is redeployed on Railway.</div></div></>;
  }
  async function send() {
    const draft = noticeDraft({ title, body, to, userId: picked?.id ?? null });
    if (!draft.ok) return toast(draft.error, "bad");
    const made = await run(() => call<{ recipients: number }>("POST", NOTICES_BASE, { body: draft.body }));
    if (!made) return;
    toast(sentText(made.recipients), "ok");
    setTitle(""); setBody(""); setPage(1);
  }
  return (
    <>
      {head}
      <div className="card">
        <h3>Send notification</h3>
        <div className="note" style={{ marginBottom: 10 }}>The user sees it once as a pop-up in the middle of the screen when they open their dashboard, the latest first. After that it stays under their 🔔 bell, where they can delete it; it is removed by itself {NOTICE.keepDays} days after they read it.</div>
        <label className="lbl" htmlFor="notice-to">SEND TO</label>
        <select id="notice-to" className="tx" value={to} onChange={(e) => { if (isAudience(e.target.value)) setTo(e.target.value); }}>
          {AUDIENCES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        {to === "one" ? <div style={{ marginTop: 8 }}><UserPicker picked={picked} onPick={setPicked} /></div> : null}
        {to === "user" || to === "reseller" || to === "pro" ? <div className="note" style={{ marginTop: 6 }}>Your own accounts of this type. Sub-sellers are reached with “Sub-sellers only” or “All accounts”.</div> : null}
        <label className="lbl" htmlFor="notice-title" style={{ marginTop: 10 }}>TITLE (OPTIONAL)</label>
        <input id="notice-title" className="tx" maxLength={NOTICE.titleMax} value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="lbl" htmlFor="notice-body" style={{ marginTop: 10 }}>MESSAGE</label>
        <textarea id="notice-body" className="tx" rows={4} maxLength={NOTICE.bodyMax} placeholder="Write your message for the user." value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="note" style={{ textAlign: "right" }}>{body.length}/{NOTICE.bodyMax}</div>
        <button className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => void send()}>{busy ? "SENDING…" : "SEND NOTIFICATION"}</button>
      </div>
      <div className="sec">SENT</div>
      <ListState query={list} empty={!rows.length} emptyTitle="Nothing sent yet" />
      {rows.map((n) => (
        <div className="sub" key={n.id} data-testid="sent-notice">
          <div className="h"><span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{n.title || "Notification"}</span><span className={n.to_username ? "tag p" : "tag g"}>{sentToText(n)}</span></div>
          <div className="note" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.body}</div>
          <div className="st" style={{ marginBottom: 0 }}><span>{readByText(n)}</span><span>{when(n.created_at)}</span></div>
          {removing === n.id ? (
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn ghost sm" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button>
              <button className="btn sm" style={{ flex: 1 }} disabled={busy} onClick={() => void run(() => call("DELETE", `${NOTICES_BASE}/${n.id}`), "Deleted for everyone").then(() => setRemoving(null))}>YES, DELETE FOR EVERYONE</button>
            </div>
          ) : <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setRemoving(n.id)}>Delete</button>}
        </div>
      ))}
      <Pager page={page} total={list.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}
