import { Ic } from "@/components/icon";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { changeText, inrText, marginDraft, marginForPrice, marginText, MARGIN_ROLES, priceBoxText, readMargin, readMargins, roleMoney, rolePrice, type Margin, type MarginBox, type MarginChange, type MarginDraft, type MarginRole, type Margins, type PricedPlan, type PricedProduct, type PricingInfo } from "@/lib/margins";
import { ApiError, ListState, Modal, PageHead, Pager, money, useAction, useAdmin, useAdminQuery, useSettled, when, type Paged } from "./core";
import { BulkPrices } from "./bulk-prices";
import { Confirm } from "./users";

const PATH = "/margins";
const SOURCE_NAME: Record<string, string> = { upstream: "Parent shop", bantibhaiya: "Bantibhaiya" };
export const usePricing = (enabled = true) => useAdminQuery<PricingInfo>(PATH, undefined, enabled);

/** Dollars with the same amount in rupees beside them. */
const both = (cents: number, rate: number) => (rate > 0 ? `${money(cents)} (${inrText(cents, rate)})` : money(cents));
/** The margin above, in the unit of the empty box that shows it. */
const hint = (above: Margin | null, kind: MarginBox["kind"], rate: number) => (!above ? "0" : kind === "inr" && above.kind === "fixed" ? String(Number((above.value * rate).toFixed(2))) : String(above.value));

/** One role: % or a fixed amount (a shop role's in dollars or rupees), the number, and what that makes of `cost`. An empty box shows the margin that counts instead. */
function MarginRow({ role, draft, onChange, inherited, cost, rate, priceBox }: { role: (typeof MARGIN_ROLES)[number]; draft: MarginDraft[MarginRole]; onChange: (next: MarginDraft[MarginRole]) => void; inherited?: Margins | null; cost: number | null; rate: number; priceBox?: boolean }) {
  // What is being typed in the selling price box; null while the box just shows what the margin makes.
  const [priceText, setPriceText] = useState<string | null>(null);
  const typed = readMargin(draft, rate), above = inherited?.[role.id] ?? null;
  const used = typed === "bad" ? null : typed ?? above;
  const price = cost === null ? null : rolePrice(cost, role.id, used, rate);
  const shop = role.money === "$", inr = shop && price !== null ? inrText(price, rate) : "";
  const change = (next: MarginDraft[MarginRole]) => { setPriceText(null); onChange(next); };
  const canPrice = priceBox && cost !== null && (shop || rate > 0);
  const unit = shop && draft.kind !== "inr" ? "$" : "₹";
  const adds = shop && typed !== null && typed !== "bad" && typed.kind === "fixed" ? `adds ${both(Math.round(typed.value * 100), rate)}` : "";
  return (
    <div className="mg-row">
      <div>
        <b>{role.name}</b>
        <small>{cost !== null && price !== null ? <>{adds ? `${adds}, ` : ""}sells at <strong>{roleMoney(role.id, price)}{inr ? ` (${inr})` : ""}</strong></> : typed === null && above ? `uses ${marginText(role.id, above, rate)}` : typed === null ? "no margin yet" : adds}</small>
      </div>
      <div className="mg-kind" role="group" aria-label={`${role.name}: percent or fixed amount`}>
        <button type="button" className={draft.kind === "pct" ? "on" : ""} aria-pressed={draft.kind === "pct"} aria-label={`${role.name} percent`} onClick={() => change({ ...draft, kind: "pct" })}>%</button>
        <button type="button" className={draft.kind === "fixed" ? "on" : ""} aria-pressed={draft.kind === "fixed"} aria-label={`${role.name} fixed amount`} onClick={() => change({ ...draft, kind: "fixed" })}>{role.money}</button>
        {shop && rate > 0 ? <button type="button" className={draft.kind === "inr" ? "on" : ""} aria-pressed={draft.kind === "inr"} aria-label={`${role.name} amount in rupees`} onClick={() => change({ ...draft, kind: "inr" })}>₹</button> : null}
      </div>
      <input className="tx" inputMode="decimal" aria-label={`${role.name} margin`} aria-invalid={typed === "bad"} placeholder={hint(above, draft.kind, rate)} value={draft.value} onChange={(e) => change({ ...draft, value: e.target.value })} />
      {canPrice && cost !== null ? (
        <label className="mg-price">
          <span>Selling price ({unit})</span>
          <input className="tx" inputMode="decimal" aria-label={`${role.name} selling price`} aria-invalid={typed === "bad"}
            placeholder={price !== null ? priceBoxText(price, role.id, draft.kind, rate) : ""}
            value={priceText ?? (typed !== null && typed !== "bad" && price !== null ? priceBoxText(price, role.id, draft.kind, rate) : "")}
            onChange={(e) => { setPriceText(e.target.value); onChange(marginForPrice(e.target.value, cost, role.id, draft.kind, rate)); }} />
        </label>
      ) : null}
    </div>
  );
}

function MarginRows({ draft, onChange, inherited, cost, rate, priceBox = false }: { draft: MarginDraft; onChange: (next: MarginDraft) => void; inherited?: Margins | null; cost: number | null; rate: number; priceBox?: boolean }) {
  const rows = (bots: boolean) => MARGIN_ROLES.filter((r) => r.id.startsWith("bot") === bots).map((role) => (
    <MarginRow key={role.id} role={role} draft={draft[role.id]} onChange={(next) => onChange({ ...draft, [role.id]: next })} inherited={inherited ?? null} cost={cost} rate={rate} priceBox={priceBox} />
  ));
  return (
    <>
      <div className="mg-group">Shop</div>
      {rows(false)}
      <div className="mg-group">Telegram bots: the price a new bot starts with</div>
      {rows(true)}
      <div className="note">{rate > 0 ? `$1 = ₹${rate}, from Settings. A shop margin typed in ₹ is saved in $.` : "Bot prices are in rupees. Set the ₹ for $1 rate in Settings first, then ₹ shows beside every $ here too."}</div>
    </>
  );
}

/** A product's or one plan's own margins. An empty box keeps using the margin above it. */
function OwnMargins({ title, path, margins, inherited, cost, rate }: { title: string; path: string; margins: Margins | null; inherited: Margins; cost: number | null; rate: number }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction({ wait: false });
  const [draft, setDraft] = useState(() => marginDraft(margins, inherited));
  async function save(next: Margins | null) {
    const done = await run(() => call<MarginChange>("PUT", path, { body: { margins: next } }));
    if (!done) return;
    toast(changeText(done), "ok");
    closeModal();
  }
  function submit() {
    const read = readMargins(draft, [], rate);
    if (!read.ok) return toast(read.error, "bad");
    // Every box emptied is the same as removing the margin.
    void save(Object.keys(read.margins).length ? read.margins : null);
  }
  return (
    <Modal title={title}>
      <div className="note">{cost === null ? "For every plan of this product." : <>Supplier price <b>{both(cost, rate)}</b>.</>} {cost === null ? "" : "Type a margin or a selling price: the other one fills in by itself. "}Leave a box empty to keep the margin it has now.</div>
      <MarginRows draft={draft} onChange={setDraft} inherited={inherited} cost={cost} rate={rate} priceBox />
      <button className="btn" disabled={busy} onClick={submit}><Ic n="save" /> Save margin</button>
      {margins ? <button className="btn ghost" style={{ marginTop: 8 }} disabled={busy} onClick={() => void save(null)}><Ic n="undo" /> Remove own margin</button> : null}
    </Modal>
  );
}

function DefaultMargins({ info }: { info: PricingInfo }) {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction({ wait: false });
  const [draft, setDraft] = useState<MarginDraft>(() => {
    if (info.default || !info.suggested) return marginDraft(info.default);
    const s = info.suggested;
    return marginDraft({ user: s, reseller: s, pro: s, ...(s.kind === "pct" ? { bot: s, bot_reseller: s } : {}) });
  });
  const [checking, setChecking] = useState(false);
  async function save() {
    const read = readMargins(draft, ["user", "reseller", "pro", ...(info.inrPerUsd > 0 ? (["bot", "bot_reseller"] as const) : [])], info.inrPerUsd);
    if (!read.ok) return toast(read.error, "bad");
    const body = { margins: read.margins };
    setChecking(true);
    try {
      // The server works the change out and undoes it, so this is exactly what saving will do.
      const plan = await call<MarginChange>("PUT", `${PATH}/default`, { body: { ...body, dry: true } });
      openModal(<Confirm title="Save default margin" yes="Save" text={<>{changeText(plan)} Products and plans with their own margin keep it.</>}
        onYes={() => run(() => call("PUT", `${PATH}/default`, { body }), "Default margin saved")} />);
    } catch (error) { toast(error instanceof Error ? error.message : "Could not check the margin", "bad"); }
    setChecking(false);
  }
  return (
    <section className="card" data-testid="default-margin">
      <h3><Ic n="percent" /> Default margin</h3>
      <div className="note">Used for everything that has no margin of its own, new products included. The example is a plan that costs you {both(200, info.inrPerUsd)}.</div>
      <MarginRows draft={draft} onChange={setDraft} cost={200} rate={info.inrPerUsd} />
      <button className="btn" disabled={busy || checking} onClick={() => void save()}>{checking ? "Checking…" : "Save default margin"}</button>
    </section>
  );
}

const ownRoles = (m: Margins | null, rate: number) => MARGIN_ROLES.filter((r) => m?.[r.id]).map((r) => { const own = m?.[r.id]; return own ? `${r.name} ${marginText(r.id, own, rate)}` : ""; }).join(" · ");

function ProductPrices({ product, info }: { product: PricedProduct; info: PricingInfo }) {
  const { openModal, toast } = useAdmin();
  const general = info.default ?? {};
  const inherited = { ...general, ...product.margins };
  const need = () => { if (info.default) return true; toast("Save the default margin first", "bad"); return false; };
  const editProduct = () => { if (need()) openModal(<OwnMargins title={product.name} path={`${PATH}/products/${product.id}`} margins={product.margins} inherited={general} cost={product.plans.length === 1 ? product.plans[0]?.cost_cents ?? null : null} rate={info.inrPerUsd} />); };
  const editPlan = (plan: PricedPlan) => { if (need()) openModal(<OwnMargins title={`${product.name} · ${plan.label}`} path={`${PATH}/plans/${plan.id}`} margins={plan.margins} inherited={inherited} cost={plan.cost_cents} rate={info.inrPerUsd} />); };
  const costs = product.plans.map((p) => p.cost_cents), low = Math.min(...costs), high = Math.max(...costs);
  return (
    <details className="price-item" data-testid={`price-${product.name}`}>
      <summary>
        <span>
          <b>{product.name}</b>
          <span className="note">{SOURCE_NAME[product.source] ?? product.source} · {product.plans.length} plan{product.plans.length === 1 ? "" : "s"} · costs {low === high ? both(low, info.inrPerUsd) : `${both(low, info.inrPerUsd)} to ${both(high, info.inrPerUsd)}`}</span>
          <span style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: product.margins || product.awaiting_margin || product.disabled ? 6 : 0 }}>
            {product.margins ? <span className="tag p">{ownRoles(product.margins, info.inrPerUsd)}</span> : null}
            {product.awaiting_margin ? <span className="tag r">Waiting for a margin</span> : product.disabled ? <span className="tag r">Off at supplier</span> : product.active ? null : <span className="tag r">Not on sale</span>}
          </span>
        </span>
        <ChevronDown className="chev" aria-hidden="true" />
      </summary>
      <div className="price-body">
        <button className="ib o" onClick={editProduct}>{product.margins ? "Change product margin" : "Set product margin"}</button>
        {product.plans.map((plan) => (
          <button type="button" className="price-plan" key={plan.id} aria-label={`Margin for ${product.name} ${plan.label}`} onClick={() => editPlan(plan)}>
            <span className="line"><b>{plan.label}</b><span className="cost">supplier {both(plan.cost_cents, info.inrPerUsd)}</span></span>
            <span className="price-cells">
              {MARGIN_ROLES.slice(0, 3).map((role) => {
                const m = plan.margins?.[role.id] ?? inherited[role.id];
                return <span key={role.id}><small>{role.name}</small><b>{roleMoney(role.id, plan.prices[role.id])}</b><em>{inrText(plan.prices[role.id], info.inrPerUsd)}</em>{m && info.default ? <> <i>{marginText(role.id, m, info.inrPerUsd)}{plan.margins?.[role.id] ? " own" : ""}</i></> : null}</span>;
              })}
            </span>
            {plan.prices.bot !== null || plan.prices.bot_reseller !== null ? <span className="note" style={{ display: "block", marginTop: 6 }}>Bot: user {roleMoney("bot", plan.prices.bot)} · reseller {roleMoney("bot_reseller", plan.prices.bot_reseller)}</span> : null}
          </button>
        ))}
      </div>
    </details>
  );
}

/** Pricing by margin only: the default for everything, then a product's own, then one plan's own. */
export function PricingPage() {
  const { go } = useAdmin();
  const info = usePricing();
  const [search, setSearch] = useState("");
  const [own, setOwn] = useState(false);
  const [page, setPage] = useState(1);
  const term = useSettled(search.trim());
  // Asked together with the margins above, not after them, so the page opens in one wait.
  const products = useAdminQuery<Paged<PricedProduct>>(`${PATH}/products`, { q: term, page: String(page), limit: "20", ...(own ? { own: "yes" } : {}) }, true, true);
  const rows = products.data?.data ?? [];
  const d = info.data;
  if (info.error instanceof ApiError && info.error.status === 404) {
    return <><PageHead page="a-price" /><div className="callout"><b>Your server needs its update</b><span className="note">The new pricing starts working after the server folder is deployed again on Railway. Until then your prices stay as they are.</span></div></>;
  }
  return (
    <>
      <PageHead page="a-price" />
      <ListState query={info} empty={false} emptyTitle="" />
      {d ? (
        <>
          {d.default ? null : <div className="callout"><b>Set your default margin to start</b><span className="note">Until you save it, today's prices stay as they are{d.awaiting ? ` and ${d.awaiting} loaded product${d.awaiting === 1 ? " is" : "s are"} not on sale` : ""}. Nothing is sold below your cost.</span></div>}
          <DefaultMargins key={d.default ? "saved" : "first"} info={d} />
          <BulkPrices info={d} sample={rows[0]} />
          <h2 className="sec">Products</h2>
          <div className="tabs" role="group" aria-label="Which products">
            <button className={own ? "" : "on"} aria-pressed={!own} onClick={() => { setOwn(false); setPage(1); }}>All ({d.products})</button>
            <button className={own ? "on" : ""} aria-pressed={own} onClick={() => { setOwn(true); setPage(1); }}>With their own margin</button>
          </div>
          <div className="inp" style={{ marginBottom: 12 }}><input aria-label="Search products" placeholder="Search products" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
          <ListState query={products} empty={!rows.length} icon="price" emptyTitle={own ? "No product has its own margin" : search.trim() ? "No product found" : "No supplier products yet"} emptyText={own || search.trim() ? undefined : <button className="btn sm" style={{ margin: "12px auto 0" }} onClick={() => go("a-src")}><Ic n="download" /> Load products</button>} />
          {rows.map((p) => <ProductPrices key={p.id} product={p} info={d} />)}
          <Pager page={page} total={products.data?.total ?? 0} limit={20} onPage={setPage} />
          {d.autoLoad.lastRun ? <p className="note">Supplier prices last checked {when(d.autoLoad.lastRun)}{d.autoLoad.on ? "; checked again every 15 minutes." : ". The automatic check is off."}</p> : null}
        </>
      ) : null}
    </>
  );
}
