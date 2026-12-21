import { useState } from "react";
import { ListState, Modal, Pager, money, useAction, useAdmin, useAdminQuery, type Paged } from "./admin/core";

/** Orders shown per page, on the user's Key History and on the admin's review list. */
export const ORDERS_PER_PAGE = 5;
type Order = { id?: string; order_id?: string; username?: string; buyer_username?: string; buyer_name?: string; parent_reseller_username?: string | null; source?: string; bot_username?: string | null; bot_name?: string | null; bot_customer_id?: string | null; pending_reason?: string; product_name?: string; product?: string; plan_label?: string; plan?: string; status: string; price_cents: number; guild_id?: string | null; upstream_state?: string; delivery?: { key?: string }; key?: string; review_note?: string };
/** Where an order came from, in the admin's words. An older server sends only `via`. */
export function orderSource(o: Pick<Order, "source" | "bot_username" | "bot_name"> & { via?: string }): string {
  const source = o.source ?? o.via;
  if (source === "bot") return `🤖 Bot (${o.bot_username ? `@${o.bot_username}` : o.bot_name || "hosted bot"})`;
  return source === "dashboard" ? "🌐 Web Dashboard" : "🔌 Reseller API";
}
/** Who, where and why for one order, on the admin's cards and in the review window. */
function OrderMeta({ order: o }: { order: Order & { via?: string } }) {
  const buyer = o.buyer_username ?? o.username;
  return <div className="st" style={{ flexDirection: "column", gap: 4, overflowWrap: "anywhere" }}>
    <span>🏷️ <b>Source:</b> {orderSource(o)}{o.bot_customer_id ? ` · Telegram user ${o.bot_customer_id}` : ""}</span>
    <span>👤 <b>Buyer:</b> {buyer ? `@${buyer}` : "-"}{o.buyer_name && o.buyer_name !== buyer ? ` (${o.buyer_name})` : ""}</span>
    <span>🏢 <b>Reseller / Owner:</b> {o.parent_reseller_username ? `@${o.parent_reseller_username}` : "Direct Customer"}</span>
    {o.pending_reason ? <span role="note">⚠️ <b>Reason:</b> {o.pending_reason}</span> : null}
  </div>;
}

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
    <OrderMeta order={order} />
    <p className="note">Check the real API account first. A timeout does not prove failure. No automatic refund or re-purchase.</p>
    <button className="ib" disabled={busy} onClick={() => void run(() => call("GET", `/orders/${order.id}/evidence`)).then(data => {if(data)setEvidence(JSON.stringify(data,null,2));})}>CHECK EVIDENCE</button>
    {evidence ? <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:12}}>{evidence}</pre> : null}
    {!order.guild_id ? <><label htmlFor="order-key" className="lbl">Delivered key</label><textarea id="order-key" className="tx" value={key} onChange={e=>setKey(e.target.value)} /></> : <p className="note">Guild ID: {order.guild_id}</p>}
    <label htmlFor="order-note" className="lbl">Review note</label><textarea id="order-note" className="tx" value={note} onChange={e=>setNote(e.target.value)} />
    {action ? <><p role="alert">{action === "refund" ? `Refund ${money(order.price_cents)} to ${order.username}? This settles the order permanently.` : action === "pending" ? "Save the review note and keep this order pending without changing the wallet?" : "Confirm you verified delivery in the real API account. This settles the order permanently."}</p><button className="btn" disabled={busy} onClick={()=>void review()}>CONFIRM {action.toUpperCase()}</button><button className="ib" onClick={()=>setAction(null)}>BACK</button></> : <div><button className="btn sm" onClick={()=>setAction("complete")}>MARK COMPLETED</button><button className="btn ghost sm" onClick={()=>setAction("refund")}>MANUAL REFUND</button><button className="ib" onClick={()=>setAction("pending")}>KEEP PENDING</button></div>}
  </Modal>;
}

const toggleStyle = { display: "flex", width: "100%", alignItems: "center", justifyContent: "space-between", gap: 8, background: "none", border: 0, padding: 0, color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" } as const;

/**
 * `collapsible` (the user's Key History): the list starts closed behind a header that shows how many orders are still pending,
 * so the keys below stay at the top of the page; a tap opens or closes it.
 */
export function OrderHistory({ admin = false, collapsible = false }: { admin?: boolean; collapsible?: boolean }) {
  const {role,openModal}=useAdmin();
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState("pending");
  const [open,setOpen]=useState(!collapsible);
  const allowed=!admin || role === "admin";
  const orders=useAdminQuery<Paged<Order> & { pending?: number }>("/orders",{page:String(page),limit:String(ORDERS_PER_PAGE),...(admin?{status}: {})},allowed);
  if(!allowed)return null;
  const rows=orders.data?.data ?? [];
  const title=admin?"⏳ Pending Orders":"Your orders";
  const waiting=orders.data?.pending;
  return <section className="card" aria-label={admin?"Pending order review":"Your orders"}>
    {collapsible
      ? <h3 style={{margin:0}}><button type="button" style={toggleStyle} aria-expanded={open} aria-controls="order-history-list" onClick={()=>setOpen(!open)}>
          <span>{title}{waiting ? <> <span className="tag">⏳ PENDING ({waiting})</span></> : null}</span>
          <span className="note" style={{margin:0,whiteSpace:"nowrap"}}>{open?"Tap to hide ▲":"Tap to view ▼"}</span>
        </button></h3>
      : <h3>{title}</h3>}
    {open ? <div id="order-history-list">
    <p className="note">{admin?"All products: manually verify delivery before completing or refunding. No automatic refunds.":"Pending orders stay charged until the admin verifies delivery or manually refunds. Do not place a duplicate order."}</p>
    <button className="ib" onClick={()=>void orders.refetch()}>REFRESH ORDERS</button>
    {admin?<div className="seg">{["pending","completed","refunded","all"].map(s=><button key={s} className={status===s?"on":""} onClick={()=>{setStatus(s);setPage(1);}}>{s.toUpperCase()}</button>)}</div>:null}
    <ListState query={orders} empty={!rows.length} emptyTitle="No orders" />
    {rows.map(o=><div className="sub" key={o.id ?? o.order_id}>
      <b>{o.product_name ?? o.product} · {o.plan_label ?? o.plan}</b><p className="note">{o.username} · {money(o.price_cents)} · <span className="tag">{o.status.toUpperCase()}</span></p>
      <p className="note" style={{overflowWrap:"anywhere"}}>Order ID: {o.id ?? o.order_id}</p>
      {admin?<OrderMeta order={o}/>:null}
      {o.guild_id?<p className="note">Guild ID: {o.guild_id}</p>:null}
      {admin && o.review_note?<p className="note">Review: {o.review_note}</p>:null}
      {o.key ?? o.delivery?.key ? <div className="keys-box" style={{overflowWrap:"anywhere"}}>{o.key ?? o.delivery?.key}</div>:null}
      {admin && o.upstream_state?<p className="note">{o.upstream_state === "no_stock" ? "The supplier answered out of stock: refunded automatically." : o.upstream_state === "no_funds" ? "The supplier answered insufficient balance: refunded automatically. Top up your supplier account." : `API evidence: ${o.upstream_state} (not a refund decision)`}</p>:null}
      {admin && o.status === "pending"?<button className="btn sm" onClick={()=>openModal(<OrderReview order={o}/>)}>REVIEW ORDER</button>:null}
    </div>)}
    <Pager page={page} total={orders.data?.total ?? 0} limit={ORDERS_PER_PAGE} onPage={setPage}/>
    </div> : null}
  </section>;
}
