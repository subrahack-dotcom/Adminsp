import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Ic } from "@/components/icon";
import { useAdmin } from "./core";
import { Confirm } from "./users";

/**
 * Owner's rule (2026-12-31): two connection strings and one button; everything in the first PostgreSQL database is copied into the second.
 * Only by hand. The strings can be saved and changed: the server keeps them and sends back only the database's address, never the string. Server side: server/src/db-copy.js; change both together.
 */
type Job = { state: "running" | "done" | "failed"; step: string; table: string | null; tablesDone: number; tablesTotal: number; rowsDone: number; rowsTotal: number;
  from: string; to: string; startedAt: string; finishedAt: string | null; error: string | null };
type Saved = { from: string | null; to: string | null };
type Status = { job: Job | null; /** missing on a server that cannot keep the strings */ saved?: Saved };
type Check = { sourceTables: number; sourceBytes: number; targetTables: number; from: string; to: string };
const KEY = ["admin", "/db-copy", {}];
const count = (n: number) => n.toLocaleString("en-IN");
const size = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const said = (error: unknown) =>
  error instanceof Error && "status" in error && error.status === 404 ? "Database copy starts working after the server folder is redeployed." : error instanceof Error ? error.message : "Try again.";
function took(job: Job) {
  const seconds = Math.max(1, Math.round((new Date(job.finishedAt ?? job.startedAt).getTime() - new Date(job.startedAt).getTime()) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
}

export function DatabaseCopy() {
  const { call, role, toast, openModal, connected } = useAdmin();
  const queryClient = useQueryClient();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [changing, setChanging] = useState<{ from?: boolean; to?: boolean }>({});
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const status = useQuery<Status>({
    queryKey: KEY, queryFn: () => call("GET", "/db-copy"), enabled: connected && role === "admin", retry: false,
    // Asked again only while a copy is running.
    refetchInterval: (query) => (query.state.data?.job?.state === "running" ? 2000 : false),
  });
  if (role !== "admin") return null;
  const job = status.data?.job ?? null;
  const running = job?.state === "running";
  const saved = status.data?.saved;
  const typed = { ...(from.trim() ? { from: from.trim() } : {}), ...(to.trim() ? { to: to.trim() } : {}) };
  const some = Boolean(typed.from || typed.to);

  async function keep(send: () => Promise<{ saved: Saved }>, done: string) {
    setSaving(true);
    try {
      const answer = await send();
      queryClient.setQueryData<Status>(KEY, (old) => ({ job: old?.job ?? null, saved: answer.saved }));
      setFrom(""); setTo(""); setChanging({});
      toast(done, "ok");
    } catch (error) { toast(said(error), "bad"); } finally { setSaving(false); }
  }

  async function start(seen: Check) {
    try {
      const made = await call<{ job: Job }>("POST", "/db-copy/start", { body: { ...typed, replace: seen.targetTables > 0, ...(saved ? { expect: { from: seen.from, to: seen.to } } : {}) } });
      queryClient.setQueryData<Status>(KEY, (old) => ({ ...old, job: made.job }));
    } catch (error) { toast(said(error), "bad"); }
  }
  async function check() {
    if (!(typed.from ?? saved?.from) || !(typed.to ?? saved?.to)) return toast("Paste both connection strings", "bad");
    setChecking(true);
    try {
      const seen = await call<Check>("POST", "/db-copy/check", { body: typed });
      openModal(<Confirm title="Copy database" yes={seen.targetTables ? "Erase and copy" : "Copy"} danger={seen.targetTables > 0} onYes={() => start(seen)}
        text={<>Copy <b>{seen.sourceTables} tables</b> ({size(seen.sourceBytes)}) from <b>{seen.from}</b> to <b>{seen.to}</b>?
          {seen.targetTables ? <><br /><br /><b>{seen.to}</b> already has {seen.targetTables} tables. Everything in it is erased first.</> : null}</>} />);
    } catch (error) { toast(said(error), "bad"); } finally { setChecking(false); }
  }

  const side = (which: "from" | "to", name: string, value: string, set: (text: string) => void) => {
    const now = saved?.[which];
    const edit = (on: boolean) => { set(""); setChanging((old) => ({ ...old, [which]: on })); };
    return (
      <>
        <span className="lbl">{name} (connection string)</span>
        {now && !changing[which] ? (
          <div className="sw" data-testid={`saved-${which}`}><span style={{ minWidth: 0, overflowWrap: "anywhere" }}><span className="tag g">SAVED</span> <b>{now}</b></span>
            <button type="button" className="ib" style={{ flex: "none" }} aria-label={`Change ${name}`} disabled={running} onClick={() => edit(true)}>Change</button></div>
        ) : (
          <div className="row">
            <input className="tx" aria-label={name} placeholder="postgresql://user:password@host/database" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={2000} value={value} onChange={(e) => set(e.target.value)} />
            {now ? <button type="button" className="ib" style={{ flex: "none" }} aria-label={`Keep the saved ${name}`} onClick={() => edit(false)}>Cancel</button> : null}
          </div>
        )}
      </>
    );
  };

  return (
    <div className="card" data-testid="database-copy">
      <h3><Ic n="refresh" /> Database copy</h3>
      <div className="note">Copies every table and all data from one PostgreSQL database into another. It runs only when you press the button.{saved ? " Saved strings stay on your server; only the database address is shown here, never the password." : ""}</div>
      {side("from", "Copy from", from, setFrom)}
      {side("to", "Copy to", to, setTo)}
      {saved && some ? <button type="button" className="btn ghost" disabled={saving || running} onClick={() => void keep(() => call("PUT", "/db-copy/strings", { body: typed }), "Strings saved")}><Ic n="save" /> {saving ? "Saving…" : typed.from && typed.to ? "Save both strings" : "Save string"}</button> : null}
      <button className="btn" disabled={checking || running || saving} onClick={() => void check()}>{checking ? "Checking…" : running ? "Copying…" : "Copy all data"}</button>
      {saved && (saved.from || saved.to) ? <button type="button" className="lnk" style={{ marginTop: 10 }} disabled={saving || running} onClick={() => void keep(() => call("DELETE", "/db-copy/strings"), "Saved strings removed")}>Remove saved strings</button> : null}
      {job ? (
        <div style={{ marginTop: 12 }} role="status" data-testid="database-copy-status">
          <div className="h2"><b style={{ minWidth: 0, overflowWrap: "anywhere" }}>{job.from} → {job.to}</b>
            <span className={job.state === "done" ? "tag g" : job.state === "failed" ? "tag r" : "tag p"}>{job.state === "done" ? "DONE" : job.state === "failed" ? "FAILED" : "COPYING"}</span></div>
          {running ? (
            <>
              <progress style={{ width: "100%", marginTop: 8 }} aria-label="Copy progress" {...(job.rowsTotal ? { value: job.rowsDone, max: job.rowsTotal } : {})} />
              <div className="note">{job.step}{job.table ? ` · ${job.table}` : ""}{job.tablesTotal ? ` · ${job.tablesDone}/${job.tablesTotal} tables · ${count(job.rowsDone)}/${count(job.rowsTotal)} rows` : ""}</div>
            </>
          ) : job.state === "done" ? (
            <div className="note">Copied {job.tablesDone} tables and {count(job.rowsDone)} rows in {took(job)}. Every table's row count was matched.</div>
          ) : (
            <div className="note" style={{ overflowWrap: "anywhere" }}>{job.error} The target database was left as it was.</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
