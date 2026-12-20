import { useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { OWN_LIMITS, addPlanProblem, keysProblem, productProblem, tidyKeys, typedPrice, type OwnData, type OwnKey, type OwnLimits, type OwnPlan, type OwnProduct } from "@/lib/own-stock";
import { em } from "./emoji";
import { Busy, LoadError, Loading, rupee, useShopAction } from "./shared";

const numInput = { type: "number", min: 0, step: "any", inputMode: "decimal" } as const;
const planTitle = (product: OwnProduct, plan: OwnPlan) => `${product.name} — ${plan.label}`;

/** Paste keys for one plan, one per line. A key the plan already holds unsold is skipped by the server. */
export function AddKeysBox({ base, product, plan, limits }: { base: string; product: OwnProduct; plan: OwnPlan; limits: OwnLimits }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [text, setText] = useState("");
  const keys = tidyKeys(text);
  async function add() {
    const problem = keysProblem(keys, limits);
    if (problem) return toast(problem, "bad");
    let result = { added: 0, skipped: 0, stock: 0 };
    const ok = await act("add", async () => { result = await call<typeof result>("POST", `${base}/ctl/own/plans/${plan.id}/keys`, { body: { keys } }); });
    if (!ok) return;
    toast(`${result.added} key${result.added === 1 ? "" : "s"} added${result.skipped ? ` · ${result.skipped} already in stock, skipped` : ""} · ${result.stock} in stock now`, "ok");
    closeModal();
  }
  return <>
    <h3>{em("📦")} Add keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{planTitle(product, plan)} · {plan.stock} in stock</div>
    <textarea className="tx" style={{ height: 180, margin: "10px 0 6px", padding: 10, fontFamily: "monospace", fontSize: 13 }} placeholder={"One key per line\nKEY-AAAA-1111\nKEY-BBBB-2222"} aria-label="Keys, one per line" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
    <div className="note" style={keys.length > limits.upload ? { color: "#fca5a5" } : undefined}>{keys.length} key{keys.length === 1 ? "" : "s"} · at most {limits.upload} at a time. Each sale gives the customer the oldest key first.</div>
    <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Cancel</button>
      <button className="btn" style={{ margin: 0 }} disabled={busy !== null} onClick={() => void add()}><Busy on={busy === "add"} text="ADDING">Add keys</Busy></button></div>
  </>;
}

/** The unsold keys of one plan, oldest first; a delivered key is not listed because it belongs to its buyer. */
export function KeysBox({ base, product, plan }: { base: string; product: OwnProduct; plan: OwnPlan }) {
  const { call, closeModal } = useAdmin();
  const { act, busy } = useShopAction();
  const path = `${base}/ctl/own/plans/${plan.id}/keys`;
  const q = useAdminQuery<{ keys: OwnKey[] }>(path);
  const keys = q.data?.keys;
  return <>
    <h3>🔑 Unsold keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{planTitle(product, plan)}{keys ? ` · ${keys.length}${keys.length >= 500 ? "+" : ""} unsold` : ""}</div>
    <div style={{ maxHeight: "52vh", overflowY: "auto", margin: "10px 0" }}>{!keys ? (q.error ? <LoadError error={q.error} /> : <Loading />) : keys.length ? keys.map((k) => <div className="sw" style={{ marginBottom: 4 }} key={k.id}>
      <code style={{ minWidth: 0, fontSize: 12, overflowWrap: "anywhere" }}>{k.key}</code>
      <button className="ib r" style={{ flex: "none", height: 34 }} aria-label={`Delete key ${k.key}`} disabled={busy !== null} onClick={() => void act(k.id, () => call("DELETE", `${path}/${k.id}`), "Key deleted")}><Busy on={busy === k.id}>Delete</Busy></button></div>)
      : <div className="note">No unsold keys. Customers see this plan as out of stock until you add keys.</div>}</div>
    <div className="row">{keys?.length ? <button className="btn ghost" style={{ margin: 0 }} disabled={busy !== null} onClick={() => { if (window.confirm("Delete ALL unsold keys of this plan? Keys already delivered to customers stay with them.")) void act("all", () => call("DELETE", path, { query: { all: "yes" } }), "All unsold keys deleted"); }}><Busy on={busy === "all"}>Delete all</Busy></button> : null}
      <button className="btn" style={{ margin: 0 }} onClick={closeModal}>DONE</button></div>
  </>;
}

function OwnProductCard({ base, product, limits }: { base: string; product: OwnProduct; limits: OwnLimits }) {
  const { call, openModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [add, setAdd] = useState({ label: "", price: "", reseller: "" });
  const p = product, stock = p.plans.reduce((sum, pl) => sum + pl.stock, 0);
  async function addPlan() {
    const problem = addPlanProblem(p, add.label, add.price, add.reseller, limits);
    if (problem) return toast(problem, "bad");
    if (await act("plan", () => call("POST", `${base}/ctl/own/${p.id}/plans`, { body: { label: add.label.trim(), price: typedPrice(add.price), reseller_price: typedPrice(add.reseller) } }), "Plan added")) setAdd({ label: "", price: "", reseller: "" });
  }
  return <details className="card pcard" style={{ padding: 0 }}>
    <summary style={{ listStyle: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "14px 16px" }}>
      <span style={{ minWidth: 0 }}><b style={{ fontSize: 15, overflowWrap: "anywhere" }}>{p.name}</b><span className="note" style={{ display: "block" }}>{p.plans.length} plan{p.plans.length === 1 ? "" : "s"} · {stock} key{stock === 1 ? "" : "s"} in stock{p.hidden ? em(" · 🙈 hidden from bot") : ""}</span></span>
      <span className="note">▾</span></summary>
    <div style={{ padding: "0 16px 14px" }}>
      {typeof p.hidden === "boolean" ? <button className={p.hidden ? "ib r" : "ib"} style={{ height: 34, marginBottom: 8 }} aria-label={`${p.hidden ? "Show" : "Hide"} ${p.name}`} disabled={busy !== null}
        onClick={() => void act("hidden", () => call("POST", `${base}/ctl/products/${p.id}/flags`, { body: { hidden: !p.hidden } }), "Saved")}>{em(p.hidden ? "🙈 Hidden" : "👁 Hide")}</button> : null}
      {p.hidden ? <div className="note" style={{ marginBottom: 8 }}>🙈 This product is hidden: customers do not see it in your bot. Its prices and keys are kept. Tap Hidden to show it again.</div> : null}
      {p.plans.length ? p.plans.map((pl) => <div key={pl.id} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "10px 0" }}>
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{pl.label}</b> <span className={`tag ${pl.stock ? "g" : "r"}`}>{pl.stock ? `${pl.stock} IN STOCK` : "OUT OF STOCK"}</span>
          <div className="note">{pl.price ? rupee(pl.price) : "no price - hidden"} · sold {pl.sold}</div></div>
        <div className="row" style={{ marginTop: 6, gap: 6, flexWrap: "wrap" }}>
          <button className="ib g" style={{ height: 34 }} aria-label={`Add keys to ${planTitle(p, pl)}`} onClick={() => openModal(<AddKeysBox base={base} product={p} plan={pl} limits={limits} />)}>{em("＋")} Add keys</button>
          <button className="ib" style={{ height: 34 }} aria-label={`View keys of ${planTitle(p, pl)}`} onClick={() => openModal(<KeysBox base={base} product={p} plan={pl} />)}>View keys</button>
          <button className="ib r" style={{ height: 34 }} aria-label={`Delete plan ${planTitle(p, pl)}`} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete the plan "${pl.label}"? Its ${pl.stock} unsold key${pl.stock === 1 ? "" : "s"} will be deleted too. Keys already delivered stay with the customers.`)) void act(`del-${pl.id}`, () => call("DELETE", `${base}/ctl/own/plans/${pl.id}`), "Plan deleted"); }}><Busy on={busy === `del-${pl.id}`}>Delete plan</Busy></button>
        </div></div>) : <div className="note" style={{ marginBottom: 8 }}>No plans yet. Add one below so customers can buy this product.</div>}
      <div className="sec">ADD A PLAN</div>
      <input className="tx" style={{ height: 38 }} placeholder="Plan name, like 7 Days" aria-label={`New plan name for ${p.name}`} maxLength={60} autoComplete="off" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} />
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <input className="tx" {...numInput} style={{ height: 38 }} placeholder="User ₹" aria-label={`New plan user price for ${p.name}`} value={add.price} onChange={(e) => setAdd({ ...add, price: e.target.value })} />
        <input className="tx" {...numInput} style={{ height: 38 }} placeholder="Reseller ₹" aria-label={`New plan reseller price for ${p.name}`} value={add.reseller} onChange={(e) => setAdd({ ...add, reseller: e.target.value })} />
        <button className="ib g" style={{ flex: "none", height: 38, padding: "0 12px" }} disabled={busy !== null} onClick={() => void addPlan()}><Busy on={busy === "plan"}>Add plan</Busy></button></div>
      <button className="ib r" style={{ height: 36, marginTop: 12 }} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete "${p.name}" with all its plans and ${stock} unsold key${stock === 1 ? "" : "s"}? Keys already delivered stay with the customers.`)) void act("del", () => call("DELETE", `${base}/ctl/own/${p.id}`), "Product deleted"); }}><Busy on={busy === "del"}>Delete product</Busy></button>
    </div>
  </details>;
}

/** Manage My Shop → Products → My own products: the bot owner's own products, their plans and the keys they uploaded. */
export function OwnStock({ base }: { base: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const q = useAdminQuery<OwnData>(`${base}/ctl/own`);
  const [f, setF] = useState({ name: "", label: "", price: "", reseller: "" });
  const limits = q.data?.limits ?? OWN_LIMITS, products = q.data?.products ?? [];
  async function addProduct() {
    const problem = productProblem(f.name, f.label, f.price, f.reseller, products, limits);
    if (problem) return toast(problem, "bad");
    if (await act("add", () => call("POST", `${base}/ctl/own`, { body: { name: f.name.trim(), label: f.label.trim(), price: typedPrice(f.price), reseller_price: typedPrice(f.reseller) } }), "Product added. Now add its keys.")) setF({ name: "", label: "", price: "", reseller: "" });
  }
  return <div style={{ marginBottom: 14 }}>
    <div className="sec">MY OWN PRODUCTS</div>
    <div className="note" style={{ marginBottom: 10 }}>Sell products of your own with keys you upload. A sale gives the customer one of your keys at once, and nothing is taken from your shop wallet. Prices can be changed in the product list below.</div>
    {!q.data ? (q.error ? <LoadError error={q.error} /> : <Loading />) : products.map((p) => <OwnProductCard key={p.id} base={base} product={p} limits={limits} />)}
    {q.data ? <div className="card"><h3>{em("＋")} Add my own product</h3>
      <input className="tx" style={{ height: 40 }} placeholder="Product name, like Drop Client" aria-label="Own product name" maxLength={60} autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <input className="tx" style={{ height: 40, marginTop: 6 }} placeholder="First plan, like 1 Month" aria-label="First plan name" maxLength={60} autoComplete="off" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <input className="tx" {...numInput} style={{ height: 40 }} placeholder="User price ₹" aria-label="First plan user price" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        <input className="tx" {...numInput} style={{ height: 40 }} placeholder="Reseller ₹ (optional)" aria-label="First plan reseller price" value={f.reseller} onChange={(e) => setF({ ...f, reseller: e.target.value })} /></div>
      <button className="btn" style={{ margin: "10px 0 0", height: 42 }} disabled={busy !== null} onClick={() => void addProduct()}><Busy on={busy === "add"} text="ADDING">{em("＋")} ADD PRODUCT</Busy></button>
    </div> : null}
  </div>;
}
