import { useState } from "react";
import { ComplaintThread } from "@/components/complaint-thread";
import { ApiError, ListState, Pager, useAction, useAdmin, useAdminQuery, when, type Paged } from "@/components/admin/core";
import { COMPLAINTS_BASE, complainantLine, statusLabel, ticketLabel, type AdminComplaint } from "@/lib/complaints";

const useCount = (enabled: boolean) => useAdminQuery<{ open: number; unread: number }>(`${COMPLAINTS_BASE}/count`, undefined, enabled);

/** Unread complaints for the menu badge; managers never see complaints, so nothing is asked for them. */
export function useUnreadComplaints() {
  const { role } = useAdmin();
  return useCount(role === "admin").data?.unread ?? 0;
}

/** Home screen: how many complaints wait for the admin. */
export function ComplaintsHomeCard() {
  const { role, go } = useAdmin();
  const count = useCount(role === "admin").data;
  if (!count || (!count.open && !count.unread)) return null;
  return (
    <div className="card" data-testid="complaints-home">
      <div className="h2"><h3>📣 Complaints</h3>{count.unread ? <span className="tag r">{count.unread} NEW</span> : null}</div>
      <div className="note">{count.open} open chat{count.open === 1 ? "" : "s"} waiting for you.</div>
      <button className="btn sm" style={{ marginTop: 8 }} onClick={() => go("a-comp")}>OPEN COMPLAINTS</button>
    </div>
  );
}

export function AdminComplaintsPage() {
  const { call, role, go } = useAdmin();
  const { run, busy } = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState("open");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const main = role === "admin";
  const list = useAdminQuery<Paged<AdminComplaint>>(COMPLAINTS_BASE, { q: q.trim(), ...(status ? { status } : {}), page: String(page), limit: "20" }, main);
  const rows = list.data?.data ?? [];
  const head = <><button className="back" onClick={() => go("a-home")}>‹ Control Center</button><div className="page-t">📣 Complaints</div></>;

  if (!main) return <>{head}<div className="note">Only the main admin can read complaints.</div></>;
  if (open) {
    const row = rows.find((c) => c.id === open);
    return (
      <>
        <div className="page-t">📣 Complaints</div>
        <ComplaintThread id={open} admin back={() => setOpen(null)}>
          {(t) => (
            <>
              {row ? <div className="note" style={{ overflowWrap: "anywhere" }}>From: <b>{complainantLine(row)}</b></div> : null}
              <button className="btn sm ghost" style={{ marginTop: 10 }} disabled={busy}
                onClick={() => void run(() => call("POST", `${COMPLAINTS_BASE}/${open}/status`, { body: { status: t.status === "open" ? "closed" : "open" } }), t.status === "open" ? "Marked solved. Chat closed." : "Chat reopened")}>
                {t.status === "open" ? "Mark solved & close chat" : "Reopen chat"}
              </button>
            </>
          )}
        </ComplaintThread>
      </>
    );
  }
  if (list.error instanceof ApiError && list.error.status === 404) {
    return <>{head}<div className="card"><b>Server update needed</b><div className="note" style={{ marginTop: 6 }}>Complaints start working after the server folder is redeployed on Railway.</div></div></>;
  }
  return (
    <>
      {head}
      <div className="note" style={{ marginBottom: 10 }}>Users, resellers and sub-sellers chat with you here from their dashboard, and anyone can from the sign-in page. Only you can read these. Managers and resellers cannot.</div>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="inp" style={{ flex: 2 }}><input aria-label="Search complaints" placeholder="Search name, phone or ticket #…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <select className="tx" aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="open">Open</option><option value="closed">Solved</option><option value="">All</option></select>
      </div>
      <ListState query={list} empty={!rows.length} emptyTitle="No chats here" />
      {rows.map((c) => (
        <button key={c.id} type="button" className="sub" style={{ display: "block", width: "100%", textAlign: "left", color: "inherit", cursor: "pointer" }} onClick={() => setOpen(c.id)}>
          <div className="h"><span style={{ flex: 1, minWidth: 0 }}>{ticketLabel(c)}</span>{c.unread ? <span className="tag r">NEW</span> : null}<span className={c.status === "open" ? "tag g" : "tag s"}>{statusLabel(c.status)}</span></div>
          <div className="st" style={{ marginBottom: 0 }}><span style={{ overflowWrap: "anywhere" }}>{complainantLine(c)}</span><span style={{ overflowWrap: "anywhere" }}>{c.subject}</span><span>{when(c.updated_at)}</span></div>
        </button>
      ))}
      <Pager page={page} total={list.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}
