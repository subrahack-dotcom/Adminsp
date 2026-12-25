import { Ic } from "@/components/icon";
import { useState } from "react";
import { Confirm } from "./users";
import { amountInput, money, useAction, useAdmin, useAdminQuery, when } from "./core";

type CreditCode = { id: string; code: string; amount_cents: string; created_at: string; redeemed_at: string | null; redeemed_by: string | null };
const PATH = "/bot-credit-codes";

/** Admin → Bot Hosting: redeem codes for bot credit. A seller types a code once on their Bot Hosting page. */
export function BotCreditCodes() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const q = useAdminQuery<{ data: CreditCode[] }>(PATH);
  const [amount, setAmount] = useState("");
  const [count, setCount] = useState("1");
  // A server without this feature yet answers 404: the section is then left out.
  if (!q.data) return null;
  const codes = q.data.data, open = codes.filter((c) => !c.redeemed_by);
  async function make() {
    const value = amountInput(amount), n = Number(count);
    if (!value || Number(value) <= 0) return toast("Enter an amount like 5 or 5.50", "bad");
    if (!Number.isInteger(n) || n < 1 || n > 50) return toast("Number of codes must be 1 to 50", "bad");
    const made = await run(() => call("POST", PATH, { body: { amount: value, count: n } }), n === 1 ? "Code made" : `${n} codes made`);
    if (made) setAmount("");
  }
  async function copy(code: string) {
    try { await navigator.clipboard.writeText(code); toast("Code copied", "ok"); } catch { toast("Could not copy; select the code and copy it by hand", "bad"); }
  }
  return <>
    <div className="sec">Bot credit codes ({open.length} unused)</div>
    <div className="note" style={{ marginBottom: 8 }}>Make a code worth an amount of bot credit and give it to a seller. The seller redeems it on their Bot Hosting page; each code works once. You can also give bot credit by hand from Users → Bot credit.</div>
    <div className="card">
      <div className="row"><input className="tx" inputMode="decimal" placeholder="Amount $" aria-label="Bot credit code amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input className="tx" inputMode="numeric" placeholder="How many" aria-label="Number of codes" value={count} onChange={(e) => setCount(e.target.value)} /></div>
      <button className="btn" disabled={busy} onClick={() => void make()}><Ic n="spark" /> Generate code</button>
    </div>
    {codes.map((c) => <div className="sw" key={c.id}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b style={{ fontFamily: "monospace", fontSize: 13 }}>{c.code}</b> · {money(c.amount_cents)}
        <span className="note" style={{ display: "block" }}>{c.redeemed_by ? `Redeemed by ${c.redeemed_by} · ${when(c.redeemed_at ?? c.created_at)}` : `Unused · made ${when(c.created_at)}`}</span></span>
      {c.redeemed_by ? <span className="tag g" style={{ flex: "none" }}>Used</span> : <span style={{ display: "flex", gap: 6, flex: "none" }}>
        <button className="ib" aria-label={`Copy ${c.code}`} onClick={() => void copy(c.code)}>Copy</button>
        <button className="ib r" aria-label={`Delete ${c.code}`} onClick={() => openModal(<Confirm title="Delete code" yes="Delete" danger text={<>Delete <b>{c.code}</b>? It will no longer work.</>} onYes={() => run(() => call("DELETE", `${PATH}/${c.id}`), "Code deleted")} />)}><Ic n="trash" /> Delete</button></span>}
    </div>)}
  </>;
}
