import { useState } from "react";
import { PortalIcon as Ei } from "./user-portal-icons";
import { ComplaintThread } from "./complaint-thread";
import { ApiError, ListState, useAction, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { COMPLAINT, COMPLAINTS_BASE, messageDraft, statusLabel, ticketLabel, type Complaint } from "@/lib/complaints";

export const useMyComplaints = () => useAdminQuery<{ data: Complaint[] }>(COMPLAINTS_BASE);

/** Any signed-in shop user chats with the main admin here; the account's username is all the admin needs. */
export function ComplaintsPage() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const list = useMyComplaints();
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const rows = list.data?.data ?? [];
  const title = <div className="page-t portal-title"><Ei n="complain" /> Complain to Admin</div>;

  if (open) return <>{title}<ComplaintThread id={open} back={() => setOpen(null)} /></>;
  // An older server does not know complaints yet.
  if (list.error instanceof ApiError && list.error.status === 404) {
    return <>{title}<div className="card"><b>Not available yet</b><div className="note" style={{ marginTop: 6 }}>Complaints will start working as soon as the shop's server is updated.</div></div></>;
  }
  async function start() {
    const draft = messageDraft(text);
    if (!draft.ok) return toast(draft.error, "bad");
    const made = await run(() => call<{ id: string }>("POST", COMPLAINTS_BASE, { body: { body: draft.body } }), "Chat started with the admin");
    if (made) { setText(""); setOpen(made.id); }
  }
  return (
    <>
      {title}
      <div className="card">
        <h3>Start a chat with the admin</h3>
        <div className="note" style={{ marginBottom: 10 }}>Were you cheated, or did a reseller do something wrong with you? Tell the admin here. Only the main admin reads this. Your reseller cannot see it.</div>
        <textarea className="tx" aria-label="Your first message" maxLength={COMPLAINT.bodyMax} placeholder="Write what happened: who, what you paid, when, and what went wrong." value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => void start()}>START CHAT</button>
      </div>
      <div className="sec">MY CHATS</div>
      <ListState query={list} empty={!rows.length} emptyTitle="No chats yet" emptyText="Your chats with the admin show here with their ticket number and status." />
      {rows.map((c) => (
        <button key={c.id} type="button" className="sub" style={{ display: "block", width: "100%", textAlign: "left", color: "inherit", cursor: "pointer" }} onClick={() => setOpen(c.id)}>
          <div className="h"><span style={{ flex: 1, minWidth: 0 }}>{ticketLabel(c)}</span>{c.unread ? <span className="tag r">NEW REPLY</span> : null}<span className={c.status === "open" ? "tag g" : "tag s"}>{statusLabel(c.status)}</span></div>
          <div className="st" style={{ marginBottom: 0 }}><span style={{ overflowWrap: "anywhere" }}>{c.subject}</span><span>{when(c.updated_at)}</span></div>
        </button>
      ))}
    </>
  );
}
