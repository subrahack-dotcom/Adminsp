import { Ic } from "@/components/icon";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { SOURCE_FILTERS, isSourceFilter, pickedBody, productsQuery, type SourceFilter } from "@/lib/products";
import { ApiError, Ei, ListState, Modal, PageHead, Pager, SaveSwitches, Toggle, amountInput, money, sendTogether, useAction, useAdmin, useAdminQuery, useSettled, useSwitches, type Paged } from "./core";
import { Confirm, PricesModal } from "./users";

type Plan = { id: string; label: string; cost_cents?: string | null; price_cents: string; reseller_price_cents: string | null; pro_price_cents?: string | null; source_plan_id: string; stock: string; needs_guild_id?: boolean };
export type Product = { id: string; name: string; badge: string; source: string; source_ref: string; active: boolean; /** Why it is not in the shop (withPlans in server/src/routes/products.js); missing on an older server. */ off?: "admin" | "supplier" | "margin" | null; reset_enabled: boolean; plans: Plan[] };
const OFF_TAG = { admin: "Hidden", supplier: "Not at supplier", margin: "Needs margin" };
const SOURCE_NAMES: Record<string, string> = { stock: "Own stock", upstream: "Parent shop", bantibhaiya: "Bantibhaiya Shop" };
const sourceName = (id: string) => SOURCE_NAMES[id] ?? id;
/** A plan with a supplier price is priced by its margin (Pricing page); only your own stock has typed prices. */
const byMargin = (product: Pick<Product, "source"> | undefined, plan: { cost_cents?: string | null }) => Boolean(product) && product?.source !== "stock" && Number(plan.cost_cents ?? 0) > 0;
const rolePrices = (plan: Plan) => [`User ${money(plan.price_cents)}`, plan.reseller_price_cents == null ? "" : `Reseller ${money(plan.reseller_price_cents)}`, plan.pro_price_cents == null ? "" : `Pro ${money(plan.pro_price_cents)}`].filter(Boolean).join(" · ");
const dollars = (cents: string | null) => (cents === null ? "" : (Number(cents) / 100).toFixed(2));

type DraftPlan = { id?: string; auto?: boolean; label: string; price: string; resellerPrice: string; proPrice: string; sourcePlanId: string };
function ProductEditor({ product }: { product?: Product }) {
  const { call, toast, closeModal, go } = useAdmin();
  const { run, busy } = useAction();
  const [name, setName] = useState(product?.name ?? "");
  const [badge, setBadge] = useState(product?.badge ?? "");
  // A new product here is always own stock; supplier products come in through Load.
  const source = product?.source ?? "stock", sourceRef = product?.source_ref ?? "";
  const [plans, setPlans] = useState<DraftPlan[]>(product?.plans.map((p) => ({ id: p.id, auto: byMargin(product, p), label: p.label, price: dollars(p.price_cents), resellerPrice: dollars(p.reseller_price_cents), proPrice: dollars(p.pro_price_cents ?? null), sourcePlanId: p.source_plan_id }))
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
      <span className="lbl">Plans</span>
      {plans.map((plan, index) => (
        <div key={plan.id ?? `new-${index}`} style={{ marginBottom: 10, padding: 10, background: "var(--card2)", borderRadius: 12 }}>
          <div className="row">
            <input className="tx" style={{ flex: 2 }} aria-label="Plan name" placeholder="1 Day" maxLength={60} value={plan.label} onChange={(e) => setPlan(index, { label: e.target.value })} />
            <button className="ib r" style={{ flex: "none" }} aria-label="Remove plan" disabled={plans.length === 1} onClick={() => setPlans((list) => list.filter((_, i) => i !== index))}><Ei n="trash" /></button>
          </div>
          {plan.auto ? <div className="note" style={{ marginTop: 6 }}>Priced by margin: user ${plan.price}{plan.resellerPrice ? `, reseller $${plan.resellerPrice}` : ""}{plan.proPrice ? `, pro $${plan.proPrice}` : ""}</div> : <div className="row" style={{ marginTop: 6 }}>
            <input className="tx" inputMode="decimal" aria-label="Price" placeholder="User $" value={plan.price} onChange={(e) => setPlan(index, { price: e.target.value })} />
            <input className="tx" inputMode="decimal" aria-label="Reseller price" placeholder="Reseller $" value={plan.resellerPrice} onChange={(e) => setPlan(index, { resellerPrice: e.target.value })} />
            <input className="tx" inputMode="decimal" aria-label="Pro Reseller price" placeholder="Pro $" value={plan.proPrice} onChange={(e) => setPlan(index, { proPrice: e.target.value })} />
          </div>}
        </div>
      ))}
      {source === "stock" ? <div className="note">Leave Reseller or Pro empty and that account pays the price before it.</div> : <button type="button" className="lnk" onClick={() => { closeModal(); go("a-price"); }}>Change its margin on the Pricing page</button>}
      {product && source === "stock" ? <div className="note">Removing a plan also removes its unsold keys.</div> : null}
      {product && source === "stock" ? <div className="sw" style={{ marginTop: 8 }}><span><b>Silent update</b><div className="note">{silent ? "Nobody is told about the prices you save now." : "Accounts whose price changes get a notification."}</div></span><Toggle label="Silent update (Do not send notification)" on={silent} disabled={busy} onChange={setSilent} /></div> : null}
      {source === "stock" ? <button className="btn ghost sm" style={{ marginTop: 6 }} onClick={() => setPlans((list) => [...list, { label: "", price: "", resellerPrice: "", proPrice: "", sourcePlanId: "" }])}>Add plan</button> : null}
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}><Ic n="save" /> Save product</button>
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
    <Modal title={<>{product.source === "stock" ? "Stock" : "Your stock"} · {product.name} · {plan.label}</>}>
      {product.source === "stock" ? null : <div className="note" style={{ marginBottom: 6 }}>Keys you add here are sold first. When none is left, the key comes from the supplier's API by itself.</div>}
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
    <Modal title={<>Special prices · {product.name}</>}>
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
  const { call, openModal, connected, toast, go } = useAdmin();
  const { run, busy } = useAction();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [source, setSource] = useState<SourceFilter>("");
  const products = useAdminQuery<Paged<Product>>("/products", productsQuery(search, page, source));
  // An older server ignores the chosen tab and sends every product: those rows are left out here.
  const sent = products.data?.data ?? [];
  const rows = source ? sent.filter((p) => (source === "hidden" ? !p.active : p.source === source)) : sent;
  const total = rows.length === sent.length ? products.data?.total ?? 0 : rows.length;
  const filtered = Boolean(search.trim() || source);
  // Owner's rule (2026-12-27): a product is closed until it is tapped; a search or another page opens nothing.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (id: string) => setOpen((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  // Ticked products; "all" means every product the search shows, on every page.
  const [picked, setPicked] = useState<string[] | "all">([]);
  const isPicked = (id: string) => picked === "all" || picked.includes(id);
  const count = picked === "all" ? total : picked.length;
  const tick = (id: string, on: boolean) => setPicked((old) => { const list = old === "all" ? rows.map((r) => r.id) : old; return on ? [...new Set([...list, id])] : list.filter((x) => x !== id); });
  const deletePicked = () => openModal(<Confirm title="Delete products" yes={`Delete ${count}`} danger
    text={<>Delete <b>{count} product{count === 1 ? "" : "s"}</b> with their plans and unsold stock keys? This cannot be undone. Past sales stay in Key Sales.</>}
    onYes={async () => { const out = await run(() => call<{ deleted: number }>("POST", "/products/bulk-delete", { body: pickedBody(picked, search, source) })); if (out) { toast(`${out.deleted} product${out.deleted === 1 ? "" : "s"} deleted`, "ok"); setPicked([]); setPage(1); } }} />);
  const setShown = async (show: boolean) => {
    const out = await run(async () => {
      try { return await call<{ changed: number }>("POST", "/products/visibility", { body: { ...pickedBody(picked, search, source), show } }); }
      catch (error) { throw error instanceof ApiError && error.status === 404 ? new Error("Hiding many at once starts working after the server folder is redeployed.") : error; }
    });
    if (out) { toast(`${out.changed} product${out.changed === 1 ? "" : "s"} ${show ? "back in the shop" : "hidden from the shop"}`, "ok"); setPicked([]); setPage(1); }
  };
  return (
    <>
      <PageHead page="a-prod" />
      <div className="acts" style={{ marginBottom: 14 }}>
        <button className="btn sm" onClick={() => go("a-src")}><Ic n="download" /> Load from supplier</button>
        <button className="btn sm ghost" disabled={!connected} onClick={() => openModal(<ProductEditor />)}><Ei n="plus" /> Own-stock product</button>
      </div>
      <div className="tabs" role="group" aria-label="Filter products">
        {SOURCE_FILTERS.map((s) => <button key={s.id} className={source === s.id ? "on" : ""} aria-pressed={source === s.id} onClick={() => { if (isSourceFilter(s.id)) { setSource(s.id); setPage(1); setPicked([]); } }}>{s.name}</button>)}
      </div>
      <div className="inp" style={{ marginBottom: 12 }}><input aria-label="Search products" placeholder="Search products" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setPicked([]); }} /></div>
      {rows.length ? (
        <div className="bulk-bar">
          <label className="bulk-pick"><input type="checkbox" checked={picked === "all"} onChange={(e) => setPicked(e.target.checked ? "all" : [])} /> Select all {total}{filtered ? " found" : ""}</label>
          {count ? <button className="ib" onClick={() => setPicked([])}>Clear</button> : null}
          {source === "hidden" ? null : <button className="ib" disabled={!count || busy} onClick={() => void setShown(false)}><Ic n="eye-off" /> Hide selected{count ? ` (${count})` : ""}</button>}
          {source === "hidden" ? <button className="ib g" disabled={!count || busy} onClick={() => void setShown(true)}><Ic n="eye" /> Show selected{count ? ` (${count})` : ""}</button> : null}
          <button className="ib r" disabled={!count} onClick={deletePicked}><Ei n="trash" /> Delete selected{count ? ` (${count})` : ""}</button>
        </div>
      ) : null}
      <ListState query={products} empty={!rows.length} icon="box" emptyTitle={source === "hidden" && !search.trim() ? "No hidden products" : filtered ? "No products found" : "No products yet"} emptyText={source === "hidden" && !search.trim() ? "Tick products in the list and press Hide selected." : filtered ? "Try another name or tab." : "Load products from a supplier, or add your own stock."} />
      {rows.map((product) => { const shown = open.has(product.id), off = product.active ? null : product.off ?? "admin"; const show = (next: boolean) => void run(() => call("PATCH", `/products/${product.id}`, { body: { active: next } }), next ? "Product is back in the shop" : "Product hidden from the shop"); return (
        <div className="sub" key={product.id} data-testid={`product-${product.name}`}>
          <div className="h"><input type="checkbox" className="bulk-box" aria-label={`Select ${product.name}`} checked={isPicked(product.id)} onChange={(e) => tick(product.id, e.target.checked)} />
            <button type="button" className="prod-toggle" aria-expanded={shown} onClick={() => flip(product.id)}>
              <span><span className="prod-name">{product.name} {product.badge ? <span className="tag g">{product.badge}</span> : null}</span><small>{sourceName(product.source)} · {product.plans.length} plan{product.plans.length === 1 ? "" : "s"}</small></span>
              {off ? <span className="tag r">{OFF_TAG[off]}</span> : null}
              <ChevronDown className="chev" aria-hidden="true" />
            </button>
          </div>
          {shown ? <>
          <div className="plans" style={{ marginTop: 10 }}>
            {product.plans.map((plan) => (
              <span key={plan.id}><b>{plan.label}</b> · {rolePrices(plan)}
                {product.source === "stock" ? <> · <button aria-label={`Stock for ${plan.label}`} onClick={() => openModal(<StockModal product={product} plan={plan} />)}>{plan.stock} keys</button></>
                  // Your stock (owner's rule 2026-12-29): keys of your own on a supplier plan, sold before the supplier's API is asked. A Guild ID plan delivers no key.
                  : plan.needs_guild_id ? null : <> · <button aria-label={`Your stock for ${plan.label}`} onClick={() => openModal(<StockModal product={product} plan={plan} />)}>Your stock · {Number(plan.stock ?? 0)}</button></>}</span>
            ))}
          </div>
          {off ? <div className="note" style={{ marginTop: 10 }}>{off === "admin" ? "Hidden from the shop. Automatic load keeps its price fresh but never shows it again; only you can."
            : off === "supplier" ? "Hidden because the supplier no longer has it. It comes back by itself when the supplier has it again, unless you press Keep hidden."
            : "Waiting for your default margin on the Pricing page. It goes on sale when you save that margin, unless you press Keep hidden."}</div> : null}
          <div className="acts" style={{ marginTop: 10 }}>
            <button className="ib" onClick={() => openModal(<ProductEditor product={product} />)}>Edit</button>
            <button className="ib" onClick={() => openModal(<ProductPricesModal product={product} />)}>Special prices</button>
            {off ? <button className="ib g" disabled={busy} onClick={() => show(true)}><Ic n="eye" /> Show in shop</button> : null}
            {off === "admin" ? null : <button className="ib" disabled={busy} onClick={() => show(false)}><Ic n="eye-off" /> {off ? "Keep hidden" : "Hide from shop"}</button>}
            <button className="ib r" onClick={() => openModal(<Confirm title="Delete product" yes="Delete" danger text={<>Delete <b>{product.name}</b> with its plans and unsold stock keys? Past sales stay in Key Sales.</>}
              onYes={() => run(() => call("DELETE", `/products/${product.id}`), "Product deleted")} />)}><Ic n="trash" /> Delete</button>
          </div>
          </> : null}
        </div>
      ); })}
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
      <ListState query={products} empty={!rows.length} icon="reset" emptyTitle="No products yet" emptyText="Add a product first." />
      {rows.length ? (
        <div className="card">
          {rows.map((product) => (
            <div className="sw" key={product.id}><b>{product.name}</b>
              <Toggle label={`Reset for ${product.name}`} {...switches.bind(product.id, product.reset_enabled)} /></div>
          ))}
        </div>
      ) : null}
      <SaveSwitches switches={switches} />
    </>
  );
}

export function CustomPricesPage() {
  const { openModal } = useAdmin();
  const [search, setSearch] = useState("");
  const users = useAdminQuery<{ data: { id: string; username: string; count: string }[] }>("/users/custom-priced", { q: useSettled(search.trim()) }, true, true);
  const rows = users.data?.data ?? [];
  return (
    <>
      <PageHead page="a-cp" />
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search users…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <ListState query={users} empty={!rows.length} icon="price" emptyTitle="No special prices yet" emptyText="Open a user and choose Prices to set one." />
      {rows.map((user) => (
        <button className="sub" key={user.id} style={{ display: "block", width: "100%", textAlign: "left", color: "inherit", cursor: "pointer" }} onClick={() => openModal(<PricesModal user={user} />)}>
          <div className="h"><Ei n="user" /> {user.username}<span className="tag p" style={{ marginLeft: "auto" }}>{user.count} price{Number(user.count) === 1 ? "" : "s"}</span></div>
        </button>
      ))}
    </>
  );
}
