import { useState } from "react";
import { ListState, Modal, Pager, money, useAction, useAdmin, useAdminQuery, type Paged } from "./admin/core";

type Order = { id?: string; order_id?: string; username?: string; product_name?: string; product?: string; plan_label?: string; plan?: string; status: string; price_cents: number; guild_id?: string | null; upstream_state?: string; delivery?: { key?: string }; key?: string; review_note?: string };
function OrderReview({ order }: { order: Order }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const [note,setNote] = useState("");
  const [key,setKey] = useState(order.delivery?.key ?? "");
  const [evidence,setEvidence] = useState("");
  const [action,setAction] = useState<"complete" | "refund" | "pending" | null>(null);
  async function review() {
    if (!note.trim()) return toast("Enter your review note", "bad");
    if (action === "complete" && !order.guild_id && !key.trim()) return toast("Enter the delivered key", "bad");
    if (await run(() => call("POST", `/orders/${order.id}/review`, { body: { action, note: note.trim(), ...(action === "complete" && key.trim() ? {key:key.trim()} : {}) } }), "Order reviewed")) closeModal();
  }
  return <Modal title={<>Review order</>}>
    <p className="note">{order.username} · {order.product_name} · {money(order.price_cents)}</p>
    <p className="note" style={{overflowWrap:"anywhere"}}>Order ID: {order.id}</p>
    <p className="note">Check the real API account first. A timeout does not prove failure. No automatic refund or re-purchase.</p>
    <button className="ib" disabled={busy} onClick={() => void run(() => call("GET", `/orders/${order.id}/evidence`)).then(data => {if(data)setEvidence(JSON.stringify(data,null,2));})}>CHECK EVIDENCE</button>
    {evidence ? <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:12}}>{evidence}</pre> : null}
    {!order.guild_id ? <><label htmlFor="order-key" className="lbl">Delivered key</label><textarea id="order-key" className="tx" value={key} onChange={e=>setKey(e.target.value)} /></> : <p className="note">Guild ID: {order.guild_id}</p>}
    <label htmlFor="order-note" className="lbl">Review note</label><textarea id="order-note" className="tx" value={note} onChange={e=>setNote(e.target.value)} />
    {action ? <><p role="alert">{action === "refund" ? `Refund ${money(order.price_cents)} to ${order.username}? This settles the order permanently.` : action === "pending" ? "Save the review note and keep this order pending without changing the wallet?" : "Confirm you verified delivery in the real API account. This settles the order permanently."}</p><button className="btn" disabled={busy} onClick={()=>void review()}>CONFIRM {action.toUpperCase()}</button><button className="ib" onClick={()=>setAction(null)}>BACK</button></> : <div><button className="btn sm" onClick={()=>setAction("complete")}>MARK COMPLETED</button><button className="btn ghost sm" onClick={()=>setAction("refund")}>MANUAL REFUND</button><button className="ib" onClick={()=>setAction("pending")}>KEEP PENDING</button></div>}
  </Modal>;
}

export function OrderHistory({ admin = false }: { admin?: boolean }) {
  const {role,openModal}=useAdmin();
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState("pending");
  const allowed=!admin || role === "admin";
  const orders=useAdminQuery<Paged<Order>>("/orders",{page:String(page),limit:"20",...(admin?{status}: {})},allowed);
  if(!allowed)return null;
  const rows=orders.data?.data ?? [];
  return <section className="card" aria-label={admin?"Pending order review":"Your orders"}>
    <h3>{admin?"⏳ Pending Orders":"Your orders"}</h3>
    <p className="note">{admin?"All products: manually verify delivery before completing or refunding. No automatic refunds.":"Pending orders stay charged until the admin verifies delivery or manually refunds. Do not place a duplicate order."}</p>
    <button className="ib" onClick={()=>void orders.refetch()}>REFRESH ORDERS</button>
    {admin?<div className="seg">{["pending","completed","refunded","all"].map(s=><button key={s} className={status===s?"on":""} onClick={()=>{setStatus(s);setPage(1);}}>{s.toUpperCase()}</button>)}</div>:null}
    <ListState query={orders} empty={!rows.length} emptyTitle="No orders" />
    {rows.map(o=><div className="sub" key={o.id ?? o.order_id}>
      <b>{o.product_name ?? o.product} · {o.plan_label ?? o.plan}</b><p className="note">{o.username} · {money(o.price_cents)} · <span className="tag">{o.status.toUpperCase()}</span></p>
      <p className="note" style={{overflowWrap:"anywhere"}}>Order ID: {o.id ?? o.order_id}</p>
      {o.guild_id?<p className="note">Guild ID: {o.guild_id}</p>:null}
      {admin && o.review_note?<p className="note">Review: {o.review_note}</p>:null}
      {o.key ?? o.delivery?.key ? <div className="keys-box" style={{overflowWrap:"anywhere"}}>{o.key ?? o.delivery?.key}</div>:null}
      {admin && o.upstream_state?<p className="note">{o.upstream_state === "no_stock" ? "The supplier answered out of stock: refunded automatically." : o.upstream_state === "no_funds" ? "The supplier answered insufficient balance: refunded automatically. Top up your supplier account." : `API evidence: ${o.upstream_state} (not a refund decision)`}</p>:null}
      {admin && o.status === "pending"?<button className="btn sm" onClick={()=>openModal(<OrderReview order={o}/>)}>REVIEW ORDER</button>:null}
    </div>)}
    <Pager page={page} total={orders.data?.total ?? 0} limit={20} onPage={setPage}/>
  </section>;
}