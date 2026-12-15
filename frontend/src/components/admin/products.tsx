import { useState } from "react";
import { saveMarginAndApply } from "@/lib/source-margins";
import { Ei, ListState, Modal, PageHead, Pager, Toggle, amountInput, money, useAction, useAdmin, useAdminQuery, type Paged } from "./core";
import { Confirm, PricesModal } from "./users";
import { parentBalanceText, type ParentBalanceReply } from "@/lib/parent-balance";

type Plan = { id: string; label: string; price_cents: string; reseller_price_cents: string | null; source_plan_id: string; stock: string };
export type Product = { id: string; name: string; badge: string; source: string; source_ref: string; active: boolean; reset_enabled: boolean; plans: Plan[] };
export const SOURCES: { id: string; name: string }[] = [
  { id: "stock", name: "Own stock" }, { id: "upstream", name: "Parent shop" }, { id: "haxxcker", name: "Haxxcker" }, { id: "license", name: "License Dash" }, { id: "apex", name: "Apex" },
  { id: "seller", name: "Seller Dash" }, { id: "elitehaxx", name: "EliteHaxX" }, { id: "dolphin", name: "Dolphin Bot" },
];
const sourceName = (id: string) => SOURCES.find((s) => s.id === id)?.name ?? id;
const dollars = (cents: string | null) => (cents === null ? "" : (Number(cents) / 100).toFixed(2));

type DraftPlan = { id?: string; label: string; price: string; resellerPrice: string; sourcePlanId: string };
function ProductEditor({ product }: { product?: Product }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const [name, setName] = useState(product?.name ?? "");
  const [badge, setBadge] = useState(product?.badge ?? "");
  const [source, setSource] = useState(product?.source ?? "stock");
  const [sourceRef, setSourceRef] = useState(product?.source_ref ?? "");
  const [plans, setPlans] = useState<DraftPlan[]>(product?.plans.map((p) => ({ id: p.id, label: p.label, price: dollars(p.price_cents), resellerPrice: dollars(p.reseller_price_cents), sourcePlanId: p.source_plan_id }))
    ?? [{ label: "", price: "", resellerPrice: "", sourcePlanId: "" }]);
  const setPlan = (index: number, patch: Partial<DraftPlan>) => setPlans((list) => list.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  async function save() {
    if (!name.trim()) return toast("Enter a product name", "bad");
    const body: { id?: string; label: string; price: string; resellerPrice: string | null; sourcePlanId: string }[] = [];
    for (const plan of plans) {
      const price = amountInput(plan.price);
      const reseller = plan.resellerPrice.trim() === "" ? null : amountInput(plan.resellerPrice);
      if (!plan.label.trim()) return toast("Every plan needs a name, like 1 Day", "bad");
      if (price === null) return toast(`Enter a price for ${plan.label.trim()}`, "bad");
      if (plan.resellerPrice.trim() !== "" && reseller === null) return toast(`Reseller price for ${plan.label.trim()} must be a number`, "bad");
      body.push({ ...(plan.id ? { id: plan.id } : {}), label: plan.label.trim(), price, resellerPrice: reseller, sourcePlanId: plan.sourcePlanId.trim() });
    }
    const payload = { name: name.trim(), badge: badge.trim(), source, sourceRef: sourceRef.trim(), plans: body };
    const done = await run(() => (product ? call("PATCH", `/products/${product.id}`, { body: payload }) : call("POST", "/products", { body: payload })), product ? "Product saved" : "Product created");
    if (done) closeModal();
  }
  return (
    <Modal title={product ? "Edit product" : "New product"}>
      <span className="lbl" style={{ marginTop: 0 }}>Name</span>
      <input className="tx" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      <span className="lbl">Badge (optional)</span>
      <input className="tx" maxLength={60} placeholder="Shown beside the name" value={badge} onChange={(e) => setBadge(e.target.value)} />
      <span className="lbl">Key source</span>
      <select className="tx" value={source} onChange={(e) => setSource(e.target.value)}>
        {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {source !== "stock" ? (
        <>
          <div className="note" style={{ color: "#fca5a5", marginTop: 6 }}>{sourceName(source)} is not connected on your server yet, so this product cannot be bought until it is. Own stock works now.</div>
          <span className="lbl">Product ID at the source</span>
          <input className="tx" maxLength={100} value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} />
        </>
      ) : null}
      <span className="lbl">Plans</span>
      {plans.map((plan, index) => (
        <div key={plan.id ?? `new-${index}`} style={{ margin: "0 0 10px", padding: 10, border: "1px solid var(--line)", borderRadius: 14 }}>
          <div className="row">
            <input className="tx" style={{ flex: 2 }} aria-label="Plan name" placeholder="1 Day" maxLength={60} value={plan.label} onChange={(e) => setPlan(index, { label: e.target.value })} />
            <button className="ib r" style={{ flex: "none" }} aria-label="Remove plan" disabled={plans.length === 1} onClick={() => setPlans((list) => list.filter((_, i) => i !== index))}><Ei n="trash" /></button>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <input className="tx" inputMode="decimal" aria-label="Price" placeholder="Price $" value={plan.price} onChange={(e) => setPlan(index, { price: e.target.value })} />
            <input className="tx" inputMode="decimal" aria-label="Reseller price" placeholder="👑 Reseller $" value={plan.resellerPrice} onChange={(e) => setPlan(index, { resellerPrice: e.target.value })} />
          </div>
          {source !== "stock" ? <input className="tx" style={{ marginTop: 6 }} aria-label="Plan ID at the source" placeholder="Plan ID at the source" maxLength={100} value={plan.sourcePlanId} onChange={(e) => setPlan(index, { sourcePlanId: e.target.value })} /> : null}
        </div>
      ))}
      {product ? <div className="note">Removing a plan also removes its unsold stock keys.</div> : null}
      <button className="btn ghost sm" style={{ marginTop: 6 }} onClick={() => setPlans((list) => [...list, { label: "", price: "", resellerPrice: "", sourcePlanId: "" }])}>+ Add plan</button>
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}><Ei n="save" /> SAVE PRODUCT</button>
    </Modal>
  );
}

function StockModal({ product, plan }: { product: Product; plan: Plan }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const keys = useAdminQuery<Paged<{ id: string; key_text: string }>>("/stock", { planId: plan.id, page: String(page), limit: "20" });
  async function add() {
    const list = text.split("\n").map((k) => k.trim()).filter(Boolean);
    if (!list.length) return toast("Paste at least one key", "bad");
    if (list.length > 500) return toast("Add at most 500 keys at a time", "bad");
    const done = await run(() => call<{ added: number; skipped: number }>("POST", "/stock", { body: { planId: plan.id, keys: list } }));
    if (done) { setText(""); toast(`${done.added} key${done.added === 1 ? "" : "s"} added${done.skipped ? `, ${done.skipped} already there` : ""}`, "ok"); }
  }
  return (
    <Modal title={<>Stock · {product.name} · {plan.label}</>}>
      <div className="note"><b>{keys.data?.total ?? Number(plan.stock)}</b> unsold keys</div>
      <span className="lbl">Add keys (one per line)</span>
      <textarea className="tx" style={{ minHeight: 90 }} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => void add()}><Ei n="plus" p /> Add keys</button>
      <span className="lbl">Unsold keys</span>
      {(keys.data?.data ?? []).map((key) => (
        <div className="sw" key={key.id}>
          <span className="note" style={{ wordBreak: "break-all", minWidth: 0 }}>{key.key_text}</span>
          <button className="ib r" style={{ flex: "none" }} aria-label="Remove key" disabled={busy} onClick={() => void run(() => call("DELETE", `/stock/${key.id}`), "Key removed")}><Ei n="trash" /></button>
        </div>
      ))}
      {keys.data && !keys.data.data.length ? <div className="note">No keys in stock.</div> : null}
      <Pager page={page} total={keys.data?.total ?? 0} limit={20} onPage={setPage} />
    </Modal>
  );
}

function ProductPricesModal({ product }: { product: Product }) {
  const { openModal } = useAdmin();
  const list = useAdminQuery<{ data: { user_id: string; username: string; plan_id: string; label: string; price_cents: string; custom_price_cents: string }[] }>(`/products/${product.id}/custom-prices`);
  const rows = list.data?.data ?? [];
  return (
    <Modal title={<>Custom prices · {product.name}</>}>
      {list.isLoading ? <div className="note">Loading…</div> : null}
      {!list.isLoading && !rows.length ? <div className="note">No user has a special price for this product. Set one from Users → Prices.</div> : null}
      {rows.map((row) => (
        <div className="sw" key={`${row.user_id}-${row.plan_id}`}>
          <span style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{row.username}</b> <span className="note">{row.label} · normal {money(row.price_cents)}</span></span>
          <button className="ib g" style={{ flex: "none" }} onClick={() => openModal(<PricesModal user={{ id: row.user_id, username: row.username }} />)}>{money(row.custom_price_cents)}</button>
        </div>
      ))}
    </Modal>
  );
}

export function ProductsPage() {
  const { call, openModal, connected } = useAdmin();
  const { run } = useAction();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const products = useAdminQuery<Paged<Product>>("/products", { q: search.trim(), page: String(page), limit: "20" });
  const rows = products.data?.data ?? [];
  return (
    <>
      <PageHead page="a-prod" />
      <button className="btn" style={{ marginTop: 0 }} disabled={!connected} onClick={() => openModal(<ProductEditor />)}><Ei n="plus" p /> NEW PRODUCT</button>
      <div style={{ height: 14 }} />
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search products…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
      <ListState query={products} empty={!rows.length} icon="box" emptyTitle={search.trim() ? "No products found" : "No products yet"} emptyText={search.trim() ? "Try another name." : "Tap NEW PRODUCT to add your first one."} />
      {rows.map((product) => (
        <div className="sub" key={product.id} data-testid={`product-${product.name}`}>
          <div className="h">{product.name} {product.badge ? <span className="tag g">{product.badge}</span> : null} {product.active ? null : <span className="tag r">DISABLED</span>}</div>
          <div style={{ margin: "6px 0" }}><span className="tag p"><Ei n={product.source === "stock" ? "box" : "key"} /> {sourceName(product.source)}</span>{" "}
            {product.source !== "stock" ? <span className="tag r">NOT CONNECTED</span> : null}</div>
          <div className="plans">
            {product.plans.map((plan) => (
              <span key={plan.id}>{plan.label} · {money(plan.price_cents)}{plan.reseller_price_cents !== null ? ` · 👑${money(plan.reseller_price_cents)}` : ""}
                {product.source === "stock" ? <> · <button style={{ background: "none", border: 0, color: "inherit", padding: 0, cursor: "pointer", font: "inherit" }} aria-label={`Stock for ${plan.label}`} onClick={() => openModal(<StockModal product={product} plan={plan} />)}><Ei n="box" />{plan.stock}</button></> : null}</span>
            ))}
          </div>
          <div className="acts" style={{ marginTop: 10 }}>
            <button className="ib g" onClick={() => openModal(<ProductEditor product={product} />)}><Ei n="edit" /> Edit</button>
            <button className="ib o" onClick={() => openModal(<ProductPricesModal product={product} />)}><Ei n="price" /> Custom prices</button>
            <button className="ib o" onClick={() => void run(() => call("PATCH", `/products/${product.id}`, { body: { active: !product.active } }), product.active ? "Product disabled" : "Product enabled")}>{product.active ? "🚫 Disable" : "✅ Enable"}</button>
            <button className="ib r" onClick={() => openModal(<Confirm title="Delete product" yes="Delete" danger text={<>Delete <b>{product.name}</b> with its plans and unsold stock keys? Past sales stay in Key Sales.</>}
              onYes={() => run(() => call("DELETE", `/products/${product.id}`), "Product deleted")} />)}><Ei n="trash" /> Delete</button>
          </div>
        </div>
      ))}
      <Pager page={page} total={products.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}

export function ResetPage() {
  const { call } = useAdmin();
  const { run, busy } = useAction();
  const products = useAdminQuery<Paged<Product>>("/products", { limit: "100" });
  const rows = products.data?.data ?? [];
  return (
    <>
      <PageHead page="a-reset" />
      <div className="note" style={{ textAlign: "center", marginBottom: 12 }}>Turn ON the products whose users may reset their keys. They appear on the users' Reset Keys page.</div>
      <ListState query={products} empty={!rows.length} icon="reset" emptyTitle="No products yet" emptyText="Add a product first." />
      {rows.length ? (
        <div className="card">
          {rows.map((product) => (
            <div className="sw" key={product.id}><b>{product.name}</b>
              <Toggle label={`Reset for ${product.name}`} on={product.reset_enabled} disabled={busy} onChange={(on) => void run(() => call("PATCH", `/products/${product.id}`, { body: { resetEnabled: on } }), on ? "Reset allowed" : "Reset switched off")} /></div>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function CustomPricesPage() {
  const { openModal } = useAdmin();
  const [search, setSearch] = useState("");
  const users = useAdminQuery<{ data: { id: string; username: string; count: string }[] }>("/users/custom-priced", { q: search.trim() });
  const rows = users.data?.data ?? [];
  return (
    <>
      <PageHead page="a-cp" />
      <div className="note" style={{ marginBottom: 10 }}>Jin users ka price customize kiya hai wo yaha hain. User pe tap karo to uske customized products dikhenge.</div>
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search users…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <ListState query={users} empty={!rows.length} icon="price" emptyTitle="No custom prices yet" emptyText={<>Users → <Ei n="price" /> Prices se kisi user ka price set karo, wo yaha dikhega.</>} />
      {rows.map((user) => (
        <button className="sub" key={user.id} style={{ display: "block", width: "100%", textAlign: "left", color: "inherit", cursor: "pointer" }} onClick={() => openModal(<PricesModal user={user} />)}>
          <div className="h"><Ei n="user" /> {user.username}<span className="tag p" style={{ marginLeft: "auto" }}>{user.count} price{Number(user.count) === 1 ? "" : "s"}</span></div>
        </button>
      ))}
    </>
  );
}

type Margin = { pct: number; fixed: number };
type Duration = { key: string; label: string; count: number };
type Upstream = { url: string; connected: boolean; markupPct: number; markupFixed: number; plans: number; durations?: Duration[]; durationMargins?: Record<string, Margin> };

function MarginEditor({ title, margin, onSave }: { title: string; margin: Margin; onSave: (margin: Margin | null) => Promise<void> }) {
  const { toast, closeModal } = useAdmin();
  const [pct, setPct] = useState(String(margin.pct));
  const [fixed, setFixed] = useState(String(margin.fixed));
  const [busy, setBusy] = useState(false);
  async function save(value: Margin | null) {
    if (value && (!pct.trim() || !fixed.trim() || !Number.isFinite(value.pct) || !Number.isFinite(value.fixed) || value.pct < 0 || value.pct > 1000 || value.fixed < 0 || value.fixed > 1000000)) return toast("Enter a valid margin: 0–1000% and $0–1000000", "bad");
    setBusy(true);
    try { await onSave(value); closeModal(); } catch (error) { toast(error instanceof Error ? error.message : "Margin could not be saved", "bad"); }
    setBusy(false);
  }
  return <Modal title={title}>
    <div className="note">Selling price = parent USD cost × (1 + margin % / 100) + fixed margin ($). An individual margin replaces the duration margin, not adds to it.</div>
    <label className="lbl" htmlFor="override-percent">Margin %</label><input id="override-percent" className="tx" inputMode="decimal" value={pct} onChange={e => setPct(e.target.value)} />
    <label className="lbl" htmlFor="override-fixed">Fixed margin ($)</label><input id="override-fixed" className="tx" inputMode="decimal" value={fixed} onChange={e => setFixed(e.target.value)} />
    <button className="btn" disabled={busy} onClick={() => void save({ pct: Number(pct), fixed: Number(fixed) })}>SAVE MARGIN</button>
    <button className="btn ghost" disabled={busy} onClick={() => void save(null)}>USE DEFAULT MARGIN</button>
  </Modal>;
}

function IndividualMargins() {
  const { call, openModal, toast } = useAdmin();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const plans = useAdminQuery<Paged<{ id: string; label: string; product_name: string; price_cents: string; cost_cents: string | null; margin: Margin | null; effectiveMargin: Margin }>>("/sources/upstream/plans", { q: search.trim(), page: String(page), limit: "20" });
  return <details className="source-individual"><summary>Individual product / plan margins</summary>
    <div className="note">Individual margin wins over duration and default, including after sync. Saving a margin updates prices right away; prices edited directly in Products are replaced.</div>
    <div className="inp" style={{ marginTop: 10 }}><input aria-label="Search individual margins" placeholder="Search product or duration…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></div>
    {plans.error ? <div className="srcout bad">Update your Railway server to manage individual margins.</div> : null}
    {plans.isLoading ? <div className="note">Loading plans…</div> : null}
    {plans.data?.data.map(plan => <div className="source-margin-row" key={plan.id}>
      <div><b>{plan.product_name} · {plan.label}</b><div className="note">{plan.margin ? "Individual" : "Inherited"} · {plan.effectiveMargin.pct}% + ${plan.effectiveMargin.fixed.toFixed(2)}<br />Cost {plan.cost_cents === null ? "not synced" : money(plan.cost_cents)} · Current price {money(plan.price_cents)}</div></div>
      <button className="ib" onClick={() => openModal(<MarginEditor title={`${plan.product_name} · ${plan.label}`} margin={plan.margin ?? plan.effectiveMargin} onSave={async margin => {
        let updated = 0;
        try { updated = await saveMarginAndApply(call, `/sources/upstream/plans/${plan.id}/margin`, { margin }); } finally { await plans.refetch(); }
        toast(`Margin saved. Updated ${updated} plan prices.`, "ok");
      }} />)}>Edit margin</button>
    </div>)}
    {plans.data && !plans.data.data.length ? <div className="note">No synced plans match.</div> : null}
    <Pager page={page} total={plans.data?.total ?? 0} limit={20} onPage={setPage} />
  </details>;
}

function ParentShopCard() {
  const { call, toast, openModal } = useAdmin();
  const info = useAdminQuery<Upstream>("/sources/upstream");
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [pct, setPct] = useState<string | null>(null);
  const [fixed, setFixed] = useState<string | null>(null);
  const [durationMargins, setDurationMargins] = useState<Record<string, Margin> | null>(null);
  const [balance, setBalance] = useState("");
  const [busy, setBusy] = useState("");
  const d = info.data ?? (info.error ? { url: "", connected: false, markupPct: 0, markupFixed: 0, plans: 0 } as Upstream : undefined);
  const dirty = durationMargins !== null || pct !== null || fixed !== null || url !== null || !!token;
  async function act(name: string, work: () => Promise<void>) {
    setBusy(name);
    try { await work(); } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); }
    setBusy("");
  }
  const save = () => act("save", async () => {
    const percent = Number(pct ?? d?.markupPct ?? 0), amount = Number(fixed ?? d?.markupFixed ?? 0);
    if ((pct !== null && !pct.trim()) || (fixed !== null && !fixed.trim()) || !Number.isFinite(percent) || !Number.isFinite(amount) || percent < 0 || percent > 1000 || amount < 0 || amount > 1000000) throw new Error("Enter a valid margin: 0–1000% and $0–1000000");
    let updated = 0;
    try {
      updated = await saveMarginAndApply(call, "/sources/upstream", { url: (url ?? d?.url ?? "").trim(), ...(token.trim() ? { token: token.trim() } : {}), markupPct: percent, markupFixed: amount, ...(durationMargins ? { durationMargins } : {}) });
    } catch (error) {
      // The settings were saved even when only the price update failed, so show the saved values.
      if (error instanceof Error && error.message.startsWith("Margin saved")) { setToken(""); setDurationMargins(null); setPct(null); setFixed(null); setUrl(null); await info.refetch(); }
      throw error;
    }
    setToken(""); setDurationMargins(null); setPct(null); setFixed(null); setUrl(null);
    toast(`Parent shop saved. Updated ${updated} plan prices.`, "ok"); await info.refetch();
  });
  const sync = () => act("sync", async () => {
    const r = await call<{ created: number; updated: number; total: number }>("POST", "/sources/upstream/sync");
    toast(`Synced ${r.total} plans (${r.created} new, ${r.updated} updated)`, "ok"); await info.refetch();
  });
  const checkBalance = () => act("bal", async () => {
    const [r, settings] = await Promise.all([call<ParentBalanceReply>("GET", "/sources/upstream/balance"), call<{ inr_per_usd: number | null }>("GET", "/settings")]);
    setBalance(parentBalanceText(r, settings.inr_per_usd));
  });
  if (!d) return null;
  return <div className="card parent-shop-card">
    <div className="h2"><h3><Ei n="key" /> Parent Admin Shop</h3><span className={d.connected ? "tag g" : "tag r"}>{d.connected ? `CONNECTED · ${d.plans} PLANS` : "NOT CONNECTED"}</span></div>
    {info.error ? <div className="srcout bad">Your Railway server doesn't have this feature yet. Redeploy it on Railway, then refresh this page.</div> : null}
    <div className="note">Products and USD costs come from the parent <b>/catalog</b>. API products generate from the parent <b>/generate</b>. Your margin is added to its USD cost.</div>
    <div className="inp" style={{ marginTop: 10 }}><input aria-label="Parent shop API URL" placeholder="https://…/api/v1" value={url ?? d.url} onChange={e => setUrl(e.target.value)} /></div>
    <div className="inp" style={{ marginTop: 8 }}><input aria-label="Parent shop token" type="password" placeholder={d.connected ? "Token saved — type to replace" : "API token (Bearer)"} value={token} onChange={e => setToken(e.target.value)} /></div>
    <div className="source-margin-fields">
      <label><span className="lbl">Default margin %</span><div className="inp"><input aria-label="Margin percent" inputMode="decimal" value={pct ?? String(d.markupPct)} onChange={e => setPct(e.target.value)} /></div></label>
      <label><span className="lbl">Default fixed margin ($)</span><div className="inp"><input aria-label="Fixed margin" inputMode="decimal" value={fixed ?? String(d.markupFixed)} onChange={e => setFixed(e.target.value)} /></div></label>
    </div>
    <div className="note" style={{ marginTop: 6 }}>Priority: individual plan → duration → default. Save puts the margins on all Parent shop prices right away, replacing prices edited directly in Products. Own stock, custom user prices and past orders stay unchanged.</div>
    <h4>Margins by duration</h4>
    {!d.durations?.length ? <div className="note">Sync your catalog first to see all hours and days together.</div> : d.durations.map(duration => {
      const m = (durationMargins ?? d.durationMargins ?? {})[duration.key];
      return <div className="source-margin-row" key={duration.key}><div><b>{duration.label}</b><div className="note">{duration.count} plans · {m ? `${m.pct}% + $${m.fixed.toFixed(2)}` : "Default margin"}</div></div>
        <button className="ib" disabled={!!busy} onClick={() => openModal(<MarginEditor title={`Margin · ${duration.label}`} margin={m ?? { pct: d.markupPct, fixed: d.markupFixed }} onSave={async margin => {
          const next = { ...(durationMargins ?? d.durationMargins ?? {}) }; if (margin) next[duration.key] = margin; else delete next[duration.key]; setDurationMargins(next);
          toast("Duration margin ready. Save Parent shop to keep it.", "ok");
        }} />)}>Edit margin</button></div>;
    })}
    {dirty ? <div className="note">Unsaved settings — press Save before Apply or Sync.</div> : null}
    <IndividualMargins />
    <div className="acts" style={{ marginTop: 12 }}>
      <button className="btn sm" disabled={!!busy} onClick={() => void save()}>{busy === "save" ? "Saving…" : "Save"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.connected || dirty} onClick={() => void sync()}>{busy === "sync" ? "Syncing…" : "Sync products & prices"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.plans || dirty} onClick={() => openModal(<Confirm title="Apply saved margins" yes="Apply prices" text="Recalculate all Parent shop prices from the last synced USD costs? Individual margin exceptions are respected. Direct price edits in Products will be replaced; own stock and past orders stay unchanged." onYes={() => act("apply", async () => { const out = await call<{ updated: number }>("POST", "/sources/upstream/apply-margins"); toast(`Updated ${out.updated} plan prices`, "ok"); await info.refetch(); })} />)}>{busy === "apply" ? "Applying…" : "Apply saved margins"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.connected} onClick={() => void checkBalance()}>{busy === "bal" ? "Checking…" : "Parent balance"}</button>
    </div>
    {balance ? <div className="srcout ok">Parent balance: {balance}</div> : null}
  </div>;
}

type Provider = { id: string; name: string; variables: string[]; configured: boolean };
export function SourcesPage() {
  const { call, go } = useAdmin();
  const { busy } = useAction();
  const sources = useAdminQuery<{ providers: Provider[]; stockLeft: number }>("/sources");
  const [result, setResult] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [testing, setTesting] = useState("");
  async function test(provider: Provider) {
    setTesting(provider.id);
    try {
      const out = await call<{ reachable: boolean; status?: number }>("POST", `/sources/${provider.id}/test`);
      setResult((r) => ({ ...r, [provider.id]: out.reachable ? { ok: true, text: `The address answered (HTTP ${out.status}).` } : { ok: false, text: "The address did not answer." } }));
    } catch (error) {
      setResult((r) => ({ ...r, [provider.id]: { ok: false, text: error instanceof Error ? error.message : "Test failed" } }));
    }
    setTesting("");
  }
  return (
    <>
      <PageHead page="a-src" />
      <div className="note" style={{ textAlign: "center", marginBottom: 12 }}>Keys can come from these APIs or your own stock. Pick the source for each product inside <b>Products</b>.<br />
        <b>API keys / URLs are set in your server's variables</b>, never here, so they cannot leak from this screen.</div>
      <ListState query={sources} empty={false} emptyTitle="" />
      {sources.data ? (
        <>
          <ParentShopCard />
          <div className="card">
            <div className="h2"><h3><Ei n="box" /> Own stock keys</h3><span className={sources.data.stockLeft > 0 ? "tag g" : "tag r"}>{sources.data.stockLeft} LEFT</span></div>
            <div className="note">Keys you add yourself. They are sold one by one, each only once. Add keys from a product's plan in Products.</div>
            <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => go("a-prod")}><Ei n="plus" /> Add keys in Products</button>
          </div>
          {sources.data.providers.map((provider) => (
            <div className="card" key={provider.id}>
              <div className="h2"><h3><Ei n="key" /> {provider.name}</h3><span className="tag r">NOT CONNECTED</span></div>
              <div className="note">{provider.configured ? "Its keys are set on your server, but selling from this source is not built yet." : <>To set it up, add these to your server's variables: <b>{provider.variables.join(", ")}</b>.</>}{" "}
                Selling keys from this source also needs its API documentation.</div>
              <div className="acts" style={{ marginTop: 12 }}>
                <button className="btn sm ghost" disabled={busy || testing === provider.id} onClick={() => void test(provider)}><Ei n="test" /> {testing === provider.id ? "Testing…" : "Test connection"}</button>
              </div>
              {result[provider.id] ? <div className={`srcout ${result[provider.id]?.ok ? "ok" : "bad"}`}>{result[provider.id]?.text}</div> : null}
            </div>
          ))}
        </>
      ) : null}
    </>
  );
}
