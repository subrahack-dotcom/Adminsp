import { useState } from "react";
import { bulkDeleteBody, marginDraft, marginText, readMarginDraft, saveMarginAndApply, type Margin, type MarginDraft } from "@/lib/source-margins";
import { Ei, ListState, Modal, PageHead, Pager, SaveSwitches, Toggle, amountInput, money, sendTogether, useAction, useAdmin, useAdminQuery, useSwitches, type Paged } from "./core";
import { Confirm, PricesModal } from "./users";
import { parentBalanceText, parentRateText, type ParentBalanceReply } from "@/lib/parent-balance";
import { readCreditInr } from "@/lib/banti";
import { ParentLoadBox } from "./parent-load";
import { IndividualMargins, MarginEditor, OriginalCost, TierFields, tierPrices } from "./margins";
import { BantiShopCard } from "./banti-shop";
import { MasterPresetsCard } from "./master-presets";
import { canExcept, exceptionLabel, sendLocks } from "@/lib/auto-load-exceptions";
import { SOURCE_FILTERS, isSourceFilter, productsQuery, type SourceFilter } from "@/lib/master-presets";

type Plan = { id: string; label: string; cost_cents?: string | null; price_cents: string; reseller_price_cents: string | null; pro_price_cents?: string | null; source_plan_id: string; stock: string; auto_load_skip?: boolean };
export type Product = { id: string; name: string; badge: string; source: string; source_ref: string; active: boolean; reset_enabled: boolean; plans: Plan[] };
export const SOURCES: { id: string; name: string }[] = [
  { id: "stock", name: "Own stock" }, { id: "upstream", name: "Parent shop" }, { id: "bantibhaiya", name: "Bantibhaiya Shop" }, { id: "haxxcker", name: "Haxxcker" }, { id: "license", name: "License Dash" }, { id: "apex", name: "Apex" },
  { id: "seller", name: "Seller Dash" }, { id: "elitehaxx", name: "EliteHaxX" }, { id: "dolphin", name: "Dolphin Bot" },
];
/** Sources this shop can really sell from; the others are only listed. */
const WORKING = ["stock", "upstream", "bantibhaiya"];
const sourceName = (id: string) => SOURCES.find((s) => s.id === id)?.name ?? id;
const dollars = (cents: string | null) => (cents === null ? "" : (Number(cents) / 100).toFixed(2));

type DraftPlan = { id?: string; label: string; price: string; resellerPrice: string; proPrice: string; sourcePlanId: string };
function ProductEditor({ product }: { product?: Product }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const [name, setName] = useState(product?.name ?? "");
  const [badge, setBadge] = useState(product?.badge ?? "");
  const [source, setSource] = useState(product?.source ?? "stock");
  const [sourceRef, setSourceRef] = useState(product?.source_ref ?? "");
  const [plans, setPlans] = useState<DraftPlan[]>(product?.plans.map((p) => ({ id: p.id, label: p.label, price: dollars(p.price_cents), resellerPrice: dollars(p.reseller_price_cents), proPrice: dollars(p.pro_price_cents ?? null), sourcePlanId: p.source_plan_id }))
    ?? [{ label: "", price: "", resellerPrice: "", proPrice: "", sourcePlanId: "" }]);
  // A choice for this save only: the changed prices are not announced to anyone.
  const [silent, setSilent] = useState(false);
  const setPlan = (index: number, patch: Partial<DraftPlan>) => setPlans((list) => list.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  async function save() {
    if (!name.trim()) return toast("Enter a product name", "bad");
    const body: { id?: string; label: string; price: string; resellerPrice: string | null; proPrice: string | null; sourcePlanId: string }[] = [];
    for (const plan of plans) {
      const price = amountInput(plan.price);
      const reseller = plan.resellerPrice.trim() === "" ? null : amountInput(plan.resellerPrice);
      if (!plan.label.trim()) return toast("Every plan needs a name, like 1 Day", "bad");
      if (price === null) return toast(`Enter a price for ${plan.label.trim()}`, "bad");
      if (plan.resellerPrice.trim() !== "" && reseller === null) return toast(`Reseller price for ${plan.label.trim()} must be a number`, "bad");
      const pro = plan.proPrice.trim() === "" ? null : amountInput(plan.proPrice);
      if (plan.proPrice.trim() !== "" && pro === null) return toast(`Pro Reseller price for ${plan.label.trim()} must be a number`, "bad");
      body.push({ ...(plan.id ? { id: plan.id } : {}), label: plan.label.trim(), price, resellerPrice: reseller, proPrice: pro, sourcePlanId: plan.sourcePlanId.trim() });
    }
    const payload = { name: name.trim(), badge: badge.trim(), source, sourceRef: sourceRef.trim(), plans: body };
    const done = await run(() => (product ? call("PATCH", `/products/${product.id}`, { body: silent ? { ...payload, silent: true } : payload }) : call("POST", "/products", { body: payload })), product ? (silent ? "Product saved silently" : "Product saved") : "Product created");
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
          {WORKING.includes(source) ? null : <div className="note" style={{ color: "#fca5a5", marginTop: 6 }}>{sourceName(source)} is not connected on your server yet, so this product cannot be bought until it is. Own stock works now.</div>}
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
            <input className="tx" inputMode="decimal" aria-label="Pro Reseller price" placeholder="⭐ Pro $" value={plan.proPrice} onChange={(e) => setPlan(index, { proPrice: e.target.value })} />
          </div>
          {source !== "stock" ? <input className="tx" style={{ marginTop: 6 }} aria-label="Plan ID at the source" placeholder="Plan ID at the source" maxLength={100} value={plan.sourcePlanId} onChange={(e) => setPlan(index, { sourcePlanId: e.target.value })} /> : null}
        </div>
      ))}
      <div className="note">Price is what a user pays. Leave 👑 or ⭐ empty and that role pays the price before it.</div>
      {product ? <div className="note">Removing a plan also removes its unsold stock keys.</div> : null}
      {product ? <div className="sw" style={{ marginTop: 8 }}><span><b style={{ fontSize: 13 }}>Silent update (Do not send notification)</b><div className="note">{silent ? "Nobody is told about the prices you save now." : "Each account whose own price changes is told: users for the user price, resellers for 👑, pro resellers for ⭐. Sub-sellers are never told by the shop."}</div></span><Toggle label="Silent update (Do not send notification)" on={silent} disabled={busy} onChange={setSilent} /></div> : null}
      <button className="btn ghost sm" style={{ marginTop: 6 }} onClick={() => setPlans((list) => [...list, { label: "", price: "", resellerPrice: "", proPrice: "", sourcePlanId: "" }])}>+ Add plan</button>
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

/** One plan's lock against the automatic Load; it only marks the change, SAVE CHANGES sends it. */
function LockButton({ name, on, disabled, onChange }: { name: string; on: boolean; disabled: boolean; onChange: (next: boolean) => void }) {
  return <> · <button type="button" style={{ background: "none", border: 0, color: on ? "#fcd34d" : "inherit", padding: 0, cursor: "pointer", font: "inherit", whiteSpace: "nowrap" }} aria-pressed={on} disabled={disabled}
    aria-label={`Lock price of ${name} against automatic load`} onClick={() => onChange(!on)}>{exceptionLabel(on)}</button></>;
}

export function ProductsPage() {
  const { call, openModal, connected, toast } = useAdmin();
  const { run } = useAction();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [source, setSource] = useState<SourceFilter>("");
  const products = useAdminQuery<Paged<Product>>("/products", productsQuery(search, page, source));
  // An older server ignores the source filter and sends every product: those rows are left out here.
  const sent = products.data?.data ?? [];
  const rows = source ? sent.filter((p) => p.source === source) : sent;
  const total = rows.length === sent.length ? products.data?.total ?? 0 : rows.length;
  const filtered = Boolean(search.trim() || source);
  // Ticked products; "all" means every product the search shows, on every page.
  const [picked, setPicked] = useState<string[] | "all">([]);
  const isPicked = (id: string) => picked === "all" || picked.includes(id);
  const count = picked === "all" ? total : picked.length;
  const tick = (id: string, on: boolean) => setPicked((old) => { const list = old === "all" ? rows.map((r) => r.id) : old; return on ? [...new Set([...list, id])] : list.filter((x) => x !== id); });
  const deletePicked = () => openModal(<Confirm title="Delete products" yes={`Delete ${count}`} danger
    text={<>Delete <b>{count} product{count === 1 ? "" : "s"}</b> with their plans and unsold stock keys? This cannot be undone. Past sales stay in Key Sales.</>}
    onYes={async () => { const out = await run(() => call<{ deleted: number }>("POST", "/products/bulk-delete", { body: bulkDeleteBody(picked, search, source) })); if (out) { toast(`${out.deleted} product${out.deleted === 1 ? "" : "s"} deleted`, "ok"); setPicked([]); setPage(1); } }} />);
  // Owner's rule: a lock changes on screen at once and nothing is sent until SAVE CHANGES, then every lock goes in one request.
  const locks = useSwitches((changes) => sendLocks(call, changes), "Price locks saved");
  return (
    <>
      <PageHead page="a-prod" />
      <button className="btn" style={{ marginTop: 0 }} disabled={!connected} onClick={() => openModal(<ProductEditor />)}><Ei n="plus" p /> NEW PRODUCT</button>
      <div style={{ height: 14 }} />
      <MasterPresetsCard />
      <div className="inp" style={{ marginBottom: 8 }}><input placeholder="Search products…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setPicked([]); }} /></div>
      <select className="tx" style={{ marginBottom: 12 }} aria-label="Filter by key source" value={source} onChange={(e) => { if (isSourceFilter(e.target.value)) { setSource(e.target.value); setPage(1); setPicked([]); } }}>
        {SOURCE_FILTERS.map((s) => <option key={s.id} value={s.id}>{s.id ? `Only ${s.name}` : s.name}</option>)}
      </select>
      {rows.length ? (
        <div className="bulk-bar">
          <label className="bulk-pick"><input type="checkbox" checked={picked === "all"} onChange={(e) => setPicked(e.target.checked ? "all" : [])} /> Select all {total}{filtered ? " found" : ""}</label>
          {count ? <button className="ib" onClick={() => setPicked([])}>Clear</button> : null}
          <button className="ib r" disabled={!count} onClick={deletePicked}><Ei n="trash" /> Delete selected{count ? ` (${count})` : ""}</button>
        </div>
      ) : null}
      <ListState query={products} empty={!rows.length} icon="box" emptyTitle={filtered ? "No products found" : "No products yet"} emptyText={filtered ? "Try another name or source." : "Tap NEW PRODUCT to add your first one."} />
      {rows.map((product) => (
        <div className="sub" key={product.id} data-testid={`product-${product.name}`}>
          <div className="h"><input type="checkbox" className="bulk-box" aria-label={`Select ${product.name}`} checked={isPicked(product.id)} onChange={(e) => tick(product.id, e.target.checked)} /> {product.name} {product.badge ? <span className="tag g">{product.badge}</span> : null} {product.active ? null : <span className="tag r">DISABLED</span>}</div>
          <div style={{ margin: "6px 0" }}><span className="tag p"><Ei n={product.source === "stock" ? "box" : "key"} /> {sourceName(product.source)}</span>{" "}
            {WORKING.includes(product.source) ? null : <span className="tag r">NOT CONNECTED</span>}</div>
          <div className="plans">
            {product.plans.map((plan) => (
              <span key={plan.id}>{plan.label} · {plan.cost_cents != null && product.source !== "stock" ? <><OriginalCost cents={plan.cost_cents} /> · </> : null}{tierPrices(plan)}
                {product.source === "stock" ? <> · <button style={{ background: "none", border: 0, color: "inherit", padding: 0, cursor: "pointer", font: "inherit" }} aria-label={`Stock for ${plan.label}`} onClick={() => openModal(<StockModal product={product} plan={plan} />)}><Ei n="box" />{plan.stock}</button></> : null}
                {canExcept(product.source, plan) ? <LockButton name={`${product.name} ${plan.label}`} {...locks.bind(plan.id, plan.auto_load_skip)} /> : null}</span>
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
      <SaveSwitches switches={locks} page />
      <Pager page={page} total={total} limit={20} onPage={setPage} />
    </>
  );
}

export function ResetPage() {
  const { call } = useAdmin();
  // Keys are product ids.
  const switches = useSwitches((changes) => sendTogether(changes.map(([id, on]) => () => call("PATCH", `/products/${id}`, { body: { resetEnabled: on } }))));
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
              <Toggle label={`Reset for ${product.name}`} {...switches.bind(product.id, product.reset_enabled)} /></div>
          ))}
        </div>
      ) : null}
      <SaveSwitches switches={switches} page />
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

type Duration = { key: string; label: string; count: number };
type Upstream = { url: string; connected: boolean; usdInr?: number; inrPerUsd?: number; markupPct: number; markupFixed: number; markupTiers?: Pick<Margin, "reseller" | "pro">; individualMargins?: number; plans: number; durations?: Duration[]; durationMargins?: Record<string, Margin> };

export function ParentShopCard() {
  const { call, toast, openModal } = useAdmin();
  const info = useAdminQuery<Upstream>("/sources/upstream");
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const [draft, setDraft] = useState<MarginDraft | null>(null);
  const [durationMargins, setDurationMargins] = useState<Record<string, Margin> | null>(null);
  const [balance, setBalance] = useState("");
  const [busy, setBusy] = useState("");
  const d = info.data ?? (info.error ? { url: "", connected: false, markupPct: 0, markupFixed: 0, plans: 0 } : undefined);
  const dirty = durationMargins !== null || draft !== null || url !== null || rate !== null || !!token;
  const hasTiers = d?.markupTiers !== undefined;
  // An older server does not know the parent rate and would refuse a Save that carries it.
  const hasRate = d?.usdInr !== undefined;
  const typedRate = rate ?? (d?.usdInr ? String(d.usdInr) : "");
  const defaultMargin: Margin = { pct: d?.markupPct ?? 0, fixed: d?.markupFixed ?? 0, ...d?.markupTiers };
  const saved = marginDraft(defaultMargin);
  async function act(name: string, work: () => Promise<void>) {
    setBusy(name);
    try { await work(); } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); }
    setBusy("");
  }
  const save = () => act("save", async () => {
    // An older server knows only the user's margin; it is sent the two user values alone.
    const margin = readMarginDraft(draft ?? saved);
    if (!margin) throw new Error("Fill every margin box: 0–1000% and $0–1000000");
    const percent = margin.pct, amount = margin.fixed;
    const usdInr = readCreditInr(rate ?? "");
    if (rate?.trim() && usdInr === null) throw new Error("₹ for $1 must be a number above 0");
    let updated = 0;
    try {
      updated = await saveMarginAndApply(call, "/sources/upstream", { url: (url ?? d?.url ?? "").trim(), ...(token.trim() ? { token: token.trim() } : {}), ...(usdInr !== null ? { usdInr } : {}), markupPct: percent, markupFixed: amount, ...(hasTiers ? { markupTiers: { reseller: margin.reseller, pro: margin.pro } } : {}), ...(durationMargins ? { durationMargins } : {}) });
    } catch (error) {
      // The settings were saved even when only the price update failed, so show the saved values.
      if (error instanceof Error && error.message.startsWith("Margin saved")) { setToken(""); setRate(null); setDurationMargins(null); setDraft(null); setUrl(null); await info.refetch(); }
      throw error;
    }
    setToken(""); setRate(null); setDurationMargins(null); setDraft(null); setUrl(null);
    toast(`Parent shop saved. Updated ${updated} plan prices.`, "ok"); await info.refetch();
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
    <span className="lbl">₹ for $1 at the parent shop</span>
    <div className="inp"><input aria-label="Rupees for one parent shop dollar" inputMode="decimal" placeholder="25" disabled={!hasRate} value={typedRate} onChange={e => setRate(e.target.value)} /></div>
    <div className="note" style={{ marginTop: 6 }}>{hasRate ? <>{parentRateText(readCreditInr(typedRate), d.inrPerUsd)} After changing it, press Load products & prices again so the costs follow the new rate.</> : "This box needs the newest server. Redeploy it on Railway, then refresh this page."}</div>
    <h4>Default margin (all products)</h4>
    <TierFields draft={draft ?? saved} onChange={setDraft} tiers={hasTiers} />
    {hasTiers ? null : <div className="srcout bad">Reseller and Pro Reseller margins need the newest server. Redeploy it on Railway, then refresh this page.</div>}
    <div className="note" style={{ marginTop: 6 }}>Three prices per plan: User, 👑 Reseller, ⭐ Pro Reseller. Loading products again brings the parent's newest cost and keeps your margins as they are. Priority: individual plan → duration → default. Save puts the margins on all Parent shop prices right away, replacing prices edited directly in Products. Own stock, custom user prices and past orders stay unchanged.</div>
    <h4>Margins by duration</h4>
    {!d.durations?.length ? <div className="note">Load products first to see all hours and days together.</div> : d.durations.map(duration => {
      const m = (durationMargins ?? d.durationMargins ?? {})[duration.key];
      return <div className="source-margin-row" key={duration.key}><div><b>{duration.label}</b><div className="note">{duration.count} plans · {m ? marginText(m) : "Default margin"}</div></div>
        <button className="ib" disabled={!!busy} onClick={() => openModal(<MarginEditor title={`Margin · ${duration.label}`} margin={m ?? defaultMargin} onSave={async margin => {
          const next = { ...durationMargins ?? d.durationMargins }; if (margin) next[duration.key] = margin; else delete next[duration.key]; setDurationMargins(next);
          toast("Duration margin ready. Save Parent shop to keep it.", "ok");
        }} />)}>Edit margin</button></div>;
    })}
    {dirty ? <div className="note">Unsaved settings — press Save before Apply or Load.</div> : null}
    <IndividualMargins count={d.individualMargins} stamp={info.dataUpdatedAt} onChange={() => void info.refetch()} />
    <div className="acts" style={{ marginTop: 12 }}>
      <button className="btn sm" disabled={!!busy} onClick={() => void save()}>{busy === "save" ? "Saving…" : "Save"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.connected || dirty} onClick={() => openModal(<ParentLoadBox onDone={() => void info.refetch()} />)}>Load products & prices</button>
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
          <BantiShopCard />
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
