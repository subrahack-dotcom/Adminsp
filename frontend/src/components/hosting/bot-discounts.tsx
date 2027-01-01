import { Ic } from "@/components/icon";
import { useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { MAX_DISCOUNT_LABEL, discountPreview, readDiscount, salePriceLabel, type Discount, type DiscountPlan } from "@/lib/bot-margins";
import { Busy, useShopAction } from "./shared";

type ProductDiscount = Discount & { pid: string; name: string };
// discounted / cut_short: how many plans the bot sells cheaper now, and how many of them the owner's cost stops short of the full discount.
type Discounts = { max_label?: number; all: Discount | null; products: ProductDiscount[]; discounted: number; cut_short: number };
export type DiscountProduct = { pid: string; name: string; plans: DiscountPlan[] };
const send = (d: Discount) => ({ kind: d.kind, value: d.value, label: d.label, active: d.active });

/** One discount: its type, amount, event name, on/off switch, Save and Remove. `pid` is a product's id, or "all". */
function DiscountBox({ base, pid, title, saved, plans }: { base: string; pid: string; title: string; saved: Discount | null; plans: DiscountPlan[] }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [kind, setKind] = useState<Discount["kind"]>(saved?.kind ?? "pct");
  const [value, setValue] = useState(saved ? String(saved.value) : "");
  const [label, setLabel] = useState(saved?.label ?? "");
  const path = `${base}/ctl/discounts/${pid}`, on = Boolean(saved?.active);
  const typed = readDiscount(kind, value, label);
  const preview = typed.ok ? discountPreview(plans, typed.discount) : null;
  function save() {
    if (!typed.ok) return toast(typed.error, "bad");
    // A new discount starts on; a saved one keeps its switch.
    void act("save", () => call("POST", path, { body: { ...typed.discount, active: saved ? saved.active : true } }), saved ? "Discount saved" : "Discount is on");
  }
  return <div data-testid={`discount-${pid}`} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
    <div className="sw" style={{ borderTop: 0, padding: 0 }}><span style={{ minWidth: 0 }}><b style={{ overflowWrap: "anywhere" }}>{title}</b>{saved ? <span className={on ? "tag g" : "tag r"} style={{ marginLeft: 6 }}>{on ? "ON" : "OFF"}</span> : null}</span>
      {saved ? <button className={on ? "tog on" : "tog"} role="switch" aria-checked={on} aria-label={`${title} discount`} disabled={busy !== null}
        onClick={() => void act("switch", () => call("POST", path, { body: { ...send(saved), active: !on } }), on ? "Discount switched off" : "Discount switched on")} /> : null}</div>
    <div className="seg" style={{ marginTop: 8 }}>
      <button type="button" className={kind === "pct" ? "on" : ""} aria-pressed={kind === "pct"} onClick={() => setKind("pct")}>% off</button>
      <button type="button" className={kind === "fixed" ? "on" : ""} aria-pressed={kind === "fixed"} onClick={() => setKind("fixed")}>₹ off</button></div>
    <div className="row" style={{ gap: 6 }}>
      <input className="tx" style={{ height: 40 }} inputMode="decimal" aria-label={`${title} discount amount`} placeholder={kind === "pct" ? "Percent, like 10" : "Rupees, like 5"} maxLength={10} autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
      <input className="tx" style={{ height: 40 }} aria-label={`${title} event name`} placeholder="Event name (optional), like Diwali" maxLength={MAX_DISCOUNT_LABEL} autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} /></div>
    {preview?.example ? <div className="note" data-testid={`preview-${pid}`} style={{ marginTop: 6 }}>
      {preview.example.badge ? <>Price button in your bot: <b>{salePriceLabel(preview.example.was, preview.example.now, preview.example.badge)}</b></> : <>This plan is already at your cost, so nothing can be taken off.</>}
      {preview.short ? <> · {preview.short} of {preview.plans} plan{preview.plans === 1 ? "" : "s"} stop{preview.short === 1 ? "s" : ""} at your cost and get{preview.short === 1 ? "s" : ""} a smaller discount.</> : null}</div> : null}
    <div className="row" style={{ marginTop: 8, gap: 6 }}>
      <button className="ib g" style={{ height: 36 }} aria-label={`Save ${title} discount`} disabled={busy !== null} onClick={save}><Busy on={busy === "save"}>{saved ? "Save" : "Start discount"}</Busy></button>
      {saved ? <button className="ib r" style={{ height: 36 }} aria-label={`Remove ${title} discount`} disabled={busy !== null}
        onClick={() => { if (window.confirm(`Remove the discount for ${title}? Prices go back to normal.`)) void act("remove", () => call("DELETE", path), "Discount removed"); }}><Busy on={busy === "remove"}>Remove</Busy></button> : null}</div>
  </div>;
}

/**
 * Manage My Shop → Products → Event discount: a percentage or rupees off, for all products or for one product (its own discount is
 * used instead of the all-products one while it is on). The bot never sells below the owner's cost, whatever is typed here.
 * An older server has no discounts and the card stays away.
 */
export function EventDiscounts({ base, products }: { base: string; products: DiscountProduct[] }) {
  const q = useAdminQuery<Discounts>(`${base}/ctl/discounts`);
  const [adding, setAdding] = useState("");
  if (!q.data) return null;
  const { all, products: saved } = q.data;
  const plansOf = (pid: string) => products.find((p) => p.pid === pid)?.plans ?? [];
  const free = products.filter((p) => !saved.some((s) => s.pid === p.pid));
  const added = free.find((p) => p.pid === adding);
  return <div className="card" data-testid="event-discounts" style={{ marginBottom: 12 }}><h3><Ic n="percent" /> Event discount</h3>
    <div className="note" style={{ marginBottom: 4 }}>Run a sale in your bot: take a percentage or a fixed rupee amount off your prices. Customers see the old price crossed out, the new price and the badge on each price button, and pay the new price. Your bot never sells below your cost.</div>
    {q.data.discounted ? <div className="note" data-testid="discount-now" style={{ marginBottom: 4 }}><b>{q.data.discounted} plan{q.data.discounted === 1 ? " is" : "s are"} on discount now.</b>{q.data.cut_short ? ` ${q.data.cut_short} stop${q.data.cut_short === 1 ? "s" : ""} at your cost.` : ""}</div> : null}
    <DiscountBox key={`all-${all ? `${all.kind}-${all.value}-${all.label}` : "new"}`} base={base} pid="all" title="All products" saved={all} plans={products.flatMap((p) => p.plans)} />
    {saved.map((d) => <DiscountBox key={`${d.pid}-${d.kind}-${d.value}-${d.label}`} base={base} pid={d.pid} title={d.name} saved={d} plans={plansOf(d.pid)} />)}
    {free.length ? <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
      <div className="note" style={{ marginBottom: 6 }}>A product's own discount is used for that product instead of the all-products one.</div>
      <select className="sel" aria-label="Product for its own discount" value={added ? adding : ""} onChange={(e) => setAdding(e.target.value)}>
        <option value="">Add a discount for one product…</option>{free.map((p) => <option key={p.pid} value={p.pid}>{p.name}</option>)}</select>
      {added ? <DiscountBox key={added.pid} base={base} pid={added.pid} title={added.name} saved={null} plans={added.plans} /> : null}</div> : null}
  </div>;
}
