import { Ic } from "@/components/icon";
import { useState } from "react";
import { Pager, Toggle, useAdmin, useAdminQuery } from "@/components/admin/core";
import { HISTORY_PAGE, OWN_LIMITS, addPlanProblem, buyerText, keysProblem, parsePlanLines, productProblem, rawKeys, repeatCount, strayTitle, tidyKeys, typedPrice, withoutDuplicates, type Duplicate, type OwnData, type OwnKey, type OwnLimits, type OwnPlan, type OwnProduct, type StockHistory, type StrayStock } from "@/lib/own-stock";
import { istTime } from "./bot-user-details";
import { em } from "./emoji";
import { Busy, LoadError, Loading, rupee, useShopAction } from "./shared";

const numInput = { type: "number", min: 0, step: "any", inputMode: "decimal" } as const;
const planTitle = (product: OwnProduct, plan: OwnPlan) => `${product.name} — ${plan.label}`;

/** Paste keys for one plan, one per line. `dupAlert` is the owner's last choice of the Duplicate alert switch; an older server sends none and the switch stays away. */
export function AddKeysBox({ base, product, plan, limits, dupAlert, onDone }: { base: string; product: OwnProduct; plan: OwnPlan; limits: OwnLimits; dupAlert?: boolean | undefined; onDone?: (() => void) | undefined }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [text, setText] = useState("");
  const [alertOn, setAlertOn] = useState(dupAlert ?? true);
  const [found, setFound] = useState<Duplicate[]>([]);
  const known = dupAlert !== undefined;
  const keys = known ? rawKeys(text) : tidyKeys(text), repeats = known ? repeatCount(keys) : 0;
  async function add() {
    const problem = keysProblem(keys, limits);
    if (problem) return toast(problem, "bad");
    let result: { added: number; skipped: number; stock: number; duplicates?: Duplicate[] } = { added: 0, skipped: 0, stock: 0 };
    const ok = await act("add", async () => { result = await call<typeof result>("POST", `${base}/ctl/own/plans/${plan.id}/keys`, { body: known ? { keys, dup_alert: alertOn } : { keys } }); });
    if (!ok) return;
    const stopped = result.duplicates ?? [];
    if (stopped.length) { setFound(stopped); return toast(`${stopped.length} duplicate key${stopped.length === 1 ? "" : "s"} found. Nothing was added. Remove ${stopped.length === 1 ? "it" : "them"} and add again.`, "bad"); }
    toast(`${result.added} key${result.added === 1 ? "" : "s"} added${result.skipped ? ` · ${result.skipped} already in stock, skipped` : ""} · ${result.stock} in stock now`, "ok");
    (onDone ?? closeModal)();
  }
  return <>
    <h3><Ic n="key" /> Add keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{planTitle(product, plan)} · {plan.stock} in stock</div>
    {known ? <div className="sw" style={{ marginTop: 10 }}><div style={{ minWidth: 0 }}><b>Duplicate alert</b><div className="note">{alertOn ? "On: a key you typed twice, or one this bot already has (in stock or sold), stops the upload so you can remove it." : "Off: duplicate keys are added as they are."}</div></div>
      <Toggle label="Duplicate alert" on={alertOn} onChange={(next) => { setAlertOn(next); setFound([]); }} /></div> : null}
    <textarea className="tx" style={{ height: 180, margin: "10px 0 6px", padding: 10, fontFamily: "monospace", fontSize: 13 }} placeholder={"One key per line\nKEY-AAAA-1111\nKEY-BBBB-2222"} aria-label="Keys, one per line" autoComplete="off" spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setFound([]); }} />
    <div className="note" style={keys.length > limits.upload ? { color: "var(--bad)" } : undefined}>{keys.length} key{keys.length === 1 ? "" : "s"} · at most {limits.upload} at a time. Each sale gives the customer the oldest key first.</div>
    {repeats && !found.length ? <div className="note" data-testid="repeat-note" style={{ color: alertOn ? "var(--bad)" : undefined }}>{em("⚠")} {repeats} line{repeats === 1 ? "" : "s"} in this list repeat{repeats === 1 ? "s" : ""} another line.</div> : null}
    {found.length ? <div role="alert" data-testid="duplicates" style={{ marginTop: 8, padding: 10, borderRadius: 12, border: "1px solid var(--bad)", background: "color-mix(in oklab, var(--bad) 13%, var(--card))" }}>
      <b style={{ color: "var(--bad)" }}>{em("⚠")} {found.length} duplicate key{found.length === 1 ? "" : "s"} · nothing was added</b>
      <div style={{ maxHeight: 150, overflowY: "auto", margin: "8px 0" }}>{found.map((d) => <div key={d.key} style={{ marginBottom: 6 }}><code style={{ fontSize: 12, overflowWrap: "anywhere", color: "var(--bad)" }}>{d.key}</code><div className="note">{d.where}</div></div>)}</div>
      <button className="ib r" style={{ height: 36 }} onClick={() => { setText(withoutDuplicates(text, found)); setFound([]); }}>Remove duplicates from my list</button>
    </div> : null}
    <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Cancel</button>
      <button className="btn" style={{ margin: 0 }} disabled={busy !== null} onClick={() => void add()}><Busy on={busy === "add"} text="Adding">Add keys</Busy></button></div>
  </>;
}

/** Add many plans to one own product at once: one plan per line, "name - user price | reseller price". All are added, or none. */
export function BulkPlansBox({ base, product, limits }: { base: string; product: OwnProduct; limits: OwnLimits }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [text, setText] = useState("");
  const parsed = parsePlanLines(text, product, limits);
  async function add() {
    if (parsed.problem) return toast(parsed.problem, "bad");
    const n = parsed.plans.length;
    if (await act("bulk", () => call("POST", `${base}/ctl/own/${product.id}/plans/bulk`, { body: { plans: parsed.plans } }), `${n} plan${n === 1 ? "" : "s"} added`)) closeModal();
  }
  return <>
    <h3><Ic n="list-plus" /> Add many plans</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{product.name} · {product.plans.length} of {limits.plans} plans used</div>
    <div className="note" style={{ marginTop: 8 }}>One plan per line: <b>name - user price | reseller price</b>. The reseller price is optional.</div>
    <textarea className="tx" style={{ height: 160, margin: "8px 0 6px", padding: 10, fontFamily: "monospace", fontSize: 13 }} placeholder={"1 Day - 100 | 80\n7 Days - 500 | 400\n30 Days - 1500"} aria-label="Plans, one per line" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
    {text.trim() ? parsed.problem ? <div className="note" role="alert" style={{ color: "var(--bad)" }}>{parsed.problem}</div>
      : <div data-testid="bulk-preview">{parsed.plans.map((pl) => <div className="sw" style={{ marginBottom: 4 }} key={pl.label}><b style={{ fontSize: 13, minWidth: 0, overflowWrap: "anywhere" }}>{pl.label}</b><span className="note" style={{ flex: "none" }}>user {rupee(pl.price)}{pl.reseller_price ? ` · reseller ${rupee(pl.reseller_price)}` : ""}</span></div>)}</div> : null}
    <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Cancel</button>
      <button className="btn" style={{ margin: 0 }} disabled={busy !== null} onClick={() => void add()}><Busy on={busy === "bulk"} text="Adding">Add plans</Busy></button></div>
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
    <h3><Ic n="key" /> Unsold keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{planTitle(product, plan)}{keys ? ` · ${keys.length}${keys.length >= 500 ? "+" : ""} unsold` : ""}</div>
    <div style={{ maxHeight: "52vh", overflowY: "auto", margin: "10px 0" }}>{!keys ? (q.error ? <LoadError error={q.error} /> : <Loading />) : keys.length ? keys.map((k) => <div className="sw" style={{ marginBottom: 4 }} key={k.id}>
      <code style={{ minWidth: 0, fontSize: 12, overflowWrap: "anywhere" }}>{k.key}</code>
      <button className="ib r" style={{ flex: "none", height: 34 }} aria-label={`Delete key ${k.key}`} disabled={busy !== null} onClick={() => void act(k.id, () => call("DELETE", `${path}/${k.id}`), "Key deleted")}><Busy on={busy === k.id}>Delete</Busy></button></div>)
      : <div className="note">No unsold keys. Customers see this plan as out of stock until you add keys.</div>}</div>
    <div className="row">{keys?.length ? <button className="btn ghost" style={{ margin: 0 }} disabled={busy !== null} onClick={() => { if (window.confirm("Delete ALL unsold keys of this plan? Keys already delivered to customers stay with them.")) void act("all", () => call("DELETE", path, { query: { all: "yes" } }), "All unsold keys deleted"); }}><Busy on={busy === "all"}>Delete all</Busy></button> : null}
      <button className="btn" style={{ margin: 0 }} onClick={closeModal}>Done</button></div>
  </>;
}

/**
 * View keys (owner's rule 2026-12-21): every key of one plan, a page at a time. Keys still in stock are on top; under them, always,
 * the sold keys with when each was sold and who bought it. A key still in stock can be deleted; a sold key can be cleared from this
 * list to keep it short (one, or all sold keys of the plan), and its buyer still keeps the key.
 */
export function StockKeys({ base, plan }: { base: string; plan: OwnPlan }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const [page, setPage] = useState(1);
  const keysPath = `${base}/ctl/own/plans/${plan.id}/keys`, soldPath = `${base}/ctl/own/plans/${plan.id}/sold`;
  const q = useAdminQuery<StockHistory>(`${base}/ctl/own/plans/${plan.id}/history`, { page: String(page), limit: String(HISTORY_PAGE) });
  const d = q.data;
  if (!d) return q.error ? <LoadError error={q.error} /> : <Loading />;
  const inStock = d.keys.filter((k) => !k.sold), sold = d.keys.filter((k) => k.sold);
  return <>
    <div className="row" style={{ gap: 6, margin: "10px 0 4px" }}><span className="tag g" data-testid="stock-available">{d.available} available</span><span className="tag p" data-testid="stock-sold">{d.sold} sold</span></div>
    <div style={{ maxHeight: "50vh", overflowY: "auto", margin: "6px 0" }}>
      {d.total ? null : <div className="note">No keys yet. Add keys and they will be sold first.</div>}
      {inStock.length ? <div className="sec" style={{ marginTop: 6 }}>Available</div> : null}
      {inStock.map((k) => <div className="sw" style={{ marginBottom: 4 }} key={k.id} data-testid="stock-key">
        <div style={{ minWidth: 0 }}><code style={{ fontSize: 12, overflowWrap: "anywhere" }}>{k.key}</code><div className="note">Added {istTime(k.added_at)}</div></div>
        <button className="ib r" style={{ flex: "none", height: 34 }} aria-label={`Delete key ${k.key}`} disabled={busy !== null} onClick={() => void act(k.id, () => call("DELETE", `${keysPath}/${k.id}`), "Key deleted")}><Busy on={busy === k.id}>Delete</Busy></button></div>)}
      {sold.length ? <div className="sec" style={{ marginTop: 10 }}>Sold</div> : null}
      {sold.map((k) => <div style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }} key={k.id} data-testid="stock-key">
        <div className="sw" style={{ alignItems: "flex-start" }}><div style={{ minWidth: 0 }}><code style={{ fontSize: 12, overflowWrap: "anywhere", opacity: 0.75 }}>{k.key}</code> <span className="tag r">Sold</span></div>
          {d.clear_sold ? <button className="ib" style={{ flex: "none", height: 30 }} aria-label={`Clear sold key ${k.key}`} disabled={busy !== null} onClick={() => void act(`sold-${k.id}`, () => call("DELETE", `${soldPath}/${k.id}`), "Sold key cleared")}><Busy on={busy === `sold-${k.id}`}>Clear</Busy></button> : null}</div>
        <div className="note">Sold {istTime(k.sold_at)}{k.price ? ` · ${rupee(k.price)}` : ""}</div>
        <div className="note" style={{ overflowWrap: "anywhere" }}>Buyer: {buyerText(k)}</div></div>)}
    </div>
    <Pager page={page} total={d.total} limit={d.limit || HISTORY_PAGE} onPage={setPage} />
    {d.available ? <button className="btn ghost" style={{ margin: "6px 0 0" }} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete ALL ${d.available} available key${d.available === 1 ? "" : "s"} of this plan? Sold keys stay in the list and with their buyers.`)) void act("all", async () => { await call("DELETE", keysPath, { query: { all: "yes" } }); setPage(1); }, "All available keys deleted"); }}><Busy on={busy === "all"}>Delete all available keys</Busy></button> : null}
    {d.clear_sold && d.sold ? <button className="btn ghost" style={{ margin: "6px 0 0" }} disabled={busy !== null} onClick={() => { if (window.confirm(`Clear ALL ${d.sold} sold key${d.sold === 1 ? "" : "s"} of this plan from this list? The buyers keep their keys, and your sales and orders stay. Only this list forgets when each key was sold and who bought it. This cannot be undone.`)) void act("sold-all", async () => { await call("DELETE", soldPath, { query: { all: "yes" } }); setPage(1); }, "All sold keys cleared"); }}><Busy on={busy === "sold-all"}>Clear all sold keys</Busy></button> : null}
  </>;
}

/**
 * Your stock for one plan: add keys of your own, one per line, or view every key. Works for a plan of the owner's own product and
 * for a plan that comes from the shop: there the bot gives these keys first and orders from the shop only when none is left.
 */
export function YourStockBox({ base, product, plan, own, start = "add" }: { base: string; product: OwnProduct; plan: OwnPlan; own: boolean; start?: "add" | "keys" }) {
  const { closeModal } = useAdmin();
  const [tab, setTab] = useState<"add" | "keys">(start);
  const settings = useAdminQuery<OwnData>(`${base}/ctl/own`);
  const tabButton = (id: "add" | "keys", text: string) => <button className={tab === id ? "ib g" : "ib"} style={{ height: 36, flex: 1 }} aria-pressed={tab === id} onClick={() => setTab(id)}>{em(text)}</button>;
  return <>
    <h3><Ic n="box" /> Your stock</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{planTitle(product, plan)}</div>
    <div className="note" style={{ marginTop: 6 }}>{own ? "Keys you upload yourself. Each sale gives the customer the oldest key first." : "Keys you already have for this plan. The bot gives these first and nothing is taken from your shop wallet. When none is left, the key comes from the shop as usual. Customers see no difference."}</div>
    <div className="row" style={{ gap: 6, margin: "10px 0" }}>{tabButton("add", "＋ Add keys")}{tabButton("keys", "🔑 View keys")}</div>
    {tab === "add" ? <AddKeysBox base={base} product={product} plan={plan} limits={settings.data?.limits ?? OWN_LIMITS} dupAlert={settings.data?.dup_alert} onDone={() => setTab("keys")} />
      : <><StockKeys base={base} plan={plan} /><button className="btn" style={{ margin: "10px 0 0" }} onClick={closeModal}>Done</button></>}
  </>;
}

function OwnProductCard({ base, product, limits, bulk, dupAlert, history }: { base: string; product: OwnProduct; limits: OwnLimits; bulk: boolean; dupAlert?: boolean | undefined; history: boolean }) {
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
      {p.hidden ? <div className="note" style={{ marginBottom: 8 }}>{em("🙈")} This product is hidden: customers do not see it in your bot. Its prices and keys are kept. Tap Hidden to show it again.</div> : null}
      {p.plans.length ? p.plans.map((pl) => <div key={pl.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{pl.label}</b> <span className={`tag ${pl.stock ? "g" : "r"}`}>{pl.stock ? `${pl.stock} in stock` : "Out of stock"}</span>
          <div className="note">{pl.price ? rupee(pl.price) : "no price - hidden"} · sold {pl.sold}</div></div>
        <div className="row" style={{ marginTop: 6, gap: 6, flexWrap: "wrap" }}>
          <button className="ib g" style={{ height: 34 }} aria-label={`Add keys to ${planTitle(p, pl)}`} onClick={() => openModal(<AddKeysBox base={base} product={p} plan={pl} limits={limits} dupAlert={dupAlert} />)}>{em("＋")} Add keys</button>
          <button className="ib" style={{ height: 34 }} aria-label={`View keys of ${planTitle(p, pl)}`} onClick={() => openModal(history ? <YourStockBox base={base} product={p} plan={pl} own start="keys" /> : <KeysBox base={base} product={p} plan={pl} />)}>View keys</button>
          <button className="ib r" style={{ height: 34 }} aria-label={`Delete plan ${planTitle(p, pl)}`} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete the plan "${pl.label}"? Its ${pl.stock} unsold key${pl.stock === 1 ? "" : "s"} will be deleted too. Keys already delivered stay with the customers.`)) void act(`del-${pl.id}`, () => call("DELETE", `${base}/ctl/own/plans/${pl.id}`), "Plan deleted"); }}><Busy on={busy === `del-${pl.id}`}>Delete plan</Busy></button>
        </div></div>) : <div className="note" style={{ marginBottom: 8 }}>No plans yet. Add one below so customers can buy this product.</div>}
      <div className="sec">Add a plan</div>
      <input className="tx" style={{ height: 38 }} placeholder="Plan name, like 7 Days" aria-label={`New plan name for ${p.name}`} maxLength={60} autoComplete="off" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} />
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <input className="tx" {...numInput} style={{ height: 38 }} placeholder="User ₹" aria-label={`New plan user price for ${p.name}`} value={add.price} onChange={(e) => setAdd({ ...add, price: e.target.value })} />
        <input className="tx" {...numInput} style={{ height: 38 }} placeholder="Reseller ₹" aria-label={`New plan reseller price for ${p.name}`} value={add.reseller} onChange={(e) => setAdd({ ...add, reseller: e.target.value })} />
        <button className="ib g" style={{ flex: "none", height: 38, padding: "0 12px" }} disabled={busy !== null} onClick={() => void addPlan()}><Busy on={busy === "plan"}>Add plan</Busy></button></div>
      {bulk ? <button className="ib" style={{ height: 36, marginTop: 8 }} aria-label={`Add many plans to ${p.name}`} onClick={() => openModal(<BulkPlansBox base={base} product={p} limits={limits} />)}>{em("＋")} Add many plans at once</button> : null}
      <button className="ib r" style={{ height: 36, marginTop: 12 }} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete "${p.name}" with all its plans and ${stock} unsold key${stock === 1 ? "" : "s"}? Keys already delivered stay with the customers.`)) void act("del", () => call("DELETE", `${base}/ctl/own/${p.id}`), "Product deleted"); }}><Busy on={busy === "del"}>Delete product</Busy></button>
    </div>
  </details>;
}

const low = (text: string) => text.trim().toLowerCase();
type SellPlan = { id: string; product: string; label: string };
/** Moves the saved keys of a plan that left the shop to a plan the bot sells now. A plan with the same names is picked beforehand. */
export function MoveKeysBox({ base, from }: { base: string; from: StrayStock }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  // A plan that takes no key (a Guild Glory plan) comes without a stock count.
  const q = useAdminQuery<{ products: { pid: string; name: string; shop_name?: string; plans: { id: string; duration: string; stock?: number; left?: boolean }[] }[] }>(`${base}/ctl/products`);
  const [picked, setPicked] = useState<string | null>(null);
  // A plan the shop no longer has is no place to move keys to (these keys may sit on one).
  const products = (q.data?.products ?? []).map((p) => ({ ...p, plans: p.plans.filter((x) => !x.left && x.id !== from.id) }));
  const plans: SellPlan[] = products.flatMap((p) => p.plans.filter((x) => typeof x.stock === "number").map((x) => ({ id: x.id, product: p.name, label: x.duration })));
  const same = from.label ? products.filter((p) => low(p.shop_name ?? p.name) === low(from.product)).flatMap((p) => p.plans).find((x) => typeof x.stock === "number" && low(x.duration) === low(from.label))?.id : undefined;
  const to = picked ?? same ?? "", target = plans.find((x) => x.id === to);
  async function move() {
    if (!target) return toast("Choose the plan these keys are for", "bad");
    if (await act("move", () => call("POST", `${base}/ctl/own/plans/${from.id}/move`, { body: { to: target.id } }), `Keys moved to ${target.product} — ${target.label}`)) closeModal();
  }
  return <>
    <h3><Ic n="key" /> Move keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{strayTitle(from)} · {from.stock} key{from.stock === 1 ? "" : "s"}</div>
    {!q.data ? (q.error ? <LoadError error={q.error} /> : <Loading />) : <>
      <span className="lbl">Move to</span>
      <select className="sel" aria-label="Move keys to" value={to} onChange={(e) => setPicked(e.target.value)}><option value="">Choose a plan</option>{plans.map((x) => <option key={x.id} value={x.id}>{x.product} — {x.label}</option>)}</select>
      <div className="note" style={{ marginTop: 6 }}>Choose the plan these keys really belong to: customers who buy it get these keys.</div></>}
    <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Cancel</button>
      <button className="btn" style={{ margin: 0 }} disabled={busy !== null || !q.data} onClick={() => void move()}><Busy on={busy === "move"} text="Moving">Move keys</Busy></button></div>
  </>;
}
function StrayKeysBox({ base, from }: { base: string; from: StrayStock }) {
  const { closeModal } = useAdmin();
  return <><h3><Ic n="box" /> Saved keys</h3><div className="note" style={{ overflowWrap: "anywhere" }}>{strayTitle(from)}</div>
    <StockKeys base={base} plan={{ id: from.id, label: from.label, price: 0, stock: from.stock, sold: 0 }} /><button className="btn" style={{ margin: "10px 0 0" }} onClick={closeModal}>Done</button></>;
}
/** Keys that are saved but whose plan is not in the bot now, so no product below shows them. */
function StrayStockCard({ base, stray }: { base: string; stray: StrayStock[] }) {
  const { openModal } = useAdmin();
  const total = stray.reduce((sum, s) => sum + s.stock, 0);
  return <div className="card" style={{ marginBottom: 12 }} data-testid="stray-stock"><h3><Ic n="key" /> Saved keys without a plan</h3>
    <div className="note" style={{ marginBottom: 8 }}>{total} key{total === 1 ? " of yours is" : "s of yours are"} saved, but the plan {total === 1 ? "it was" : "they were"} added to is not in your bot now, so {total === 1 ? "it is" : "they are"} not being sold. Move them to a plan you sell.</div>
    {stray.map((s) => <div key={s.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
      <b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{strayTitle(s)}</b> <span className="tag g">{s.stock} saved</span>
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <button className="ib g" style={{ height: 34 }} aria-label={`Move keys of ${strayTitle(s)}`} onClick={() => openModal(<MoveKeysBox base={base} from={s} />)}>Move keys</button>
        <button className="ib" style={{ height: 34 }} aria-label={`View saved keys of ${strayTitle(s)}`} onClick={() => openModal(<StrayKeysBox base={base} from={s} />)}>View keys</button></div></div>)}
  </div>;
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
    {q.data?.stray?.length ? <StrayStockCard base={base} stray={q.data.stray} /> : null}
    <div className="sec">My own products</div>
    <div className="note" style={{ marginBottom: 10 }}>Sell products of your own with keys you upload. A sale gives the customer one of your keys at once, and nothing is taken from your shop wallet. Prices can be changed in the product list below.</div>
    {!q.data ? (q.error ? <LoadError error={q.error} /> : <Loading />) : products.map((p) => <OwnProductCard key={p.id} base={base} product={p} limits={limits} bulk={q.data?.bulk === true} dupAlert={q.data?.dup_alert} history={q.data?.key_history === true} />)}
    {q.data ? <div className="card"><h3><Ic n="plus" /> Add my own product</h3>
      <input className="tx" style={{ height: 40 }} placeholder="Product name, like Drop Client" aria-label="Own product name" maxLength={60} autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <input className="tx" style={{ height: 40, marginTop: 6 }} placeholder="First plan, like 1 Month" aria-label="First plan name" maxLength={60} autoComplete="off" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <input className="tx" {...numInput} style={{ height: 40 }} placeholder="User price ₹" aria-label="First plan user price" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        <input className="tx" {...numInput} style={{ height: 40 }} placeholder="Reseller ₹ (optional)" aria-label="First plan reseller price" value={f.reseller} onChange={(e) => setF({ ...f, reseller: e.target.value })} /></div>
      <button className="btn" style={{ margin: "10px 0 0", height: 42 }} disabled={busy !== null} onClick={() => void addProduct()}><Busy on={busy === "add"} text="Adding">{em("＋")} Add product</Busy></button>
    </div> : null}
  </div>;
}
