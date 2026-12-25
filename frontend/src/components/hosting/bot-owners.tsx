import { Ic } from "@/components/icon";
import { Ei } from "./emoji";
import { useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { ownerProblem, type OwnersData } from "@/lib/bot-owners";
import { Busy, LoadError, Loading, useShopAction } from "./shared";

/** Manage My Shop → Control: the Telegram accounts that own this bot. Adding or removing saves at once. */
export function OwnersCard({ base }: { base: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const q = useAdminQuery<OwnersData>(`${base}/ctl/owners`);
  const [typed, setTyped] = useState("");
  const d = q.data;
  const save = (key: string, ids: string[], done: string) => act(key, () => call("POST", `${base}/ctl/owners`, { body: { ids } }), done);
  async function add() {
    if (!d) return;
    const problem = ownerProblem(typed, d);
    if (problem) return toast(problem, "bad");
    if (await save("add", [...d.ids, typed.trim()], "Owner added")) setTyped("");
  }
  return <div className="card"><h3><Ic n="users" /> Bot owners</h3>
    <div className="note" style={{ marginBottom: 8 }}>Add the Telegram IDs of people who should run this bot with you. Each owner gets the same <b>Admin Panel</b> inside the bot as the bot admin: user details, adding and cutting a user's balance, broadcast and support tickets. Add only people you trust.</div>
    {!d ? (q.error ? <LoadError error={q.error} /> : <Loading />) : <>
      <div className="sw"><div style={{ minWidth: 0 }}><b>{d.admin_tg_id}</b><div className="note">Bot admin (main owner)</div></div></div>
      {d.ids.map((id) => <div className="sw" key={id}><div style={{ minWidth: 0 }}><b>{id}</b><div className="note">Owner</div></div>
        <button className="ib r" aria-label={`Remove ${id}`} disabled={busy !== null} onClick={() => void save(`del-${id}`, d.ids.filter((x) => x !== id), "Owner removed")}><Busy on={busy === `del-${id}`}><Ei of="✕" plain /></Busy></button></div>)}
      <span className="lbl" style={{ marginTop: 10 }}>Add an owner ({d.ids.length} / {d.max})</span>
      <div className="row"><input className="tx" aria-label="Owner Telegram ID" inputMode="numeric" maxLength={15} placeholder="5400113187" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button className="ib" style={{ height: 42, padding: "0 14px", flex: "none" }} disabled={busy !== null || d.ids.length >= d.max} onClick={() => void add()}><Busy on={busy === "add"}>Add</Busy></button></div>
      <div className="note" style={{ marginTop: 8 }}>A new owner must open the bot in Telegram and press <b>Start</b> once. Then the Admin Panel button appears for them.</div>
    </>}
  </div>;
}
