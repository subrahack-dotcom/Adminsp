import { useEffect, useState } from "react";
import { cleanPick, fieldName, loadBody, priceText, samePick, TARGETS, withPick, type PlanPrices, type PriceField, type PricePick } from "@/lib/source-prices";
import { originalCents } from "@/lib/master-presets";
import { ApiError, Modal, useAdmin } from "./core";

// what: "original" = the supplier's original at the last Load against its original now (owner's rule: a margin or a hand-typed price never counts).
// An older server sends "price" (shop price now → price after Load), "cost" or nothing.
type CostChange = { label: string; from: number; to: number; what?: "price" | "cost" | "original" };
const changeWord = (c: CostChange) => (c.what === "price" ? "price" : c.what === "original" ? "original" : "cost");
// up / down / changes come from the server, which compares each loaded plan with what a Load would make of it; an older server sends none.
type ParentItem = { name: string; plans: number; loaded: boolean; off: boolean; up?: number; down?: number; changes?: CostChange[] };
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** Products whose supplier cost went up since the last Load come first, then the ones that only got cheaper; the rest keep their order. */
export function risenFirst<T extends { up?: number; down?: number }>(items: T[]): T[] {
  const up = (p: T) => (p.up ?? 0) > 0, down = (p: T) => !up(p) && (p.down ?? 0) > 0;
  return [...items.filter(up), ...items.filter(down), ...items.filter((p) => !up(p) && !down(p))];
}
// fields / pick / prices come from a server that knows the supplier price picker; an older server sends none and the picker stays hidden.
// cost (US cents) is the supplier's original for the plan; an older server sends only `values`.
type PlanRow = PlanPrices & { cost?: number };
type Catalog = { products: ParentItem[]; fields?: PriceField[]; pick?: unknown; prices?: Record<string, PlanRow[]> };
type Synced = { created: number; updated: number; total: number };

/** What the admin is told after a Load from the parent shop. */
export function parentLoadedText(products: number, r: Synced) {
  return `${products} product${products === 1 ? "" : "s"} loaded · ${r.created} new plan${r.created === 1 ? "" : "s"}, ${r.updated} updated`;
}

/** Admin → Sources: every product a supplier offers (the Parent Admin Shop unless `base` names another); only the ticked ones are loaded, the rest stay as they are. */
export function ParentLoadBox({ onDone, base = "/sources/upstream", shop = "parent shop" }: { onDone: () => void; base?: string; shop?: string }) {
  const { call, closeModal, toast } = useAdmin();
  const [items, setItems] = useState<ParentItem[] | null>(null);
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<PriceField[]>([]);
  const [prices, setPrices] = useState<Record<string, PlanRow[]>>({});
  const [saved, setSaved] = useState<PricePick>({});
  const [pick, setPick] = useState<PricePick>({});
  const [pickOpen, setPickOpen] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await call<Catalog>("GET", `${base}/catalog`);
        if (!live) return;
        const sent = Array.isArray(list.fields) ? list.fields : [], chosen = cleanPick(list.pick, sent);
        setFields(sent); setPrices(list.prices ?? {}); setSaved(chosen); setPick(chosen);
        setItems(risenFirst(list.products));
      } catch (error) {
        // A server without this feature yet answers 404.
        const old = error instanceof ApiError && error.status === 404;
        if (live) setProblem(old ? "Your Railway server doesn't have this feature yet. Redeploy it on Railway, then open Load again." : error instanceof Error ? error.message : `Could not read the ${shop}'s products`);
      }
    })();
    return () => { live = false; };
  }, [call, base, shop]);
  const title = <>📦 Load products</>;
  if (problem) return <Modal title={title}><div className="note" style={{ color: "#fca5a5", marginBottom: 12 }}>{problem}</div><button className="btn ghost sm" onClick={closeModal}>Close</button></Modal>;
  if (!items) return <Modal title={title}>Loading…</Modal>;
  const term = search.trim().toLowerCase();
  const shown = items.filter((p) => !term || p.name.toLowerCase().includes(term));
  const allOn = shown.length > 0 && shown.every((p) => picked.has(p.name));
  const flip = (name: string) => { const next = new Set(picked); if (next.has(name)) next.delete(name); else next.add(name); setPicked(next); };
  const risen = items.filter((p) => (p.up ?? 0) > 0);
  const fallen = items.filter((p) => (p.down ?? 0) > 0);
  const pickAll = (list: ParentItem[]) => { const next = new Set(picked); for (const p of list) next.add(p.name); setPicked(next); };
  const pickRisen = () => pickAll(risen);
  const flipAll = () => { const next = new Set(picked); for (const p of shown) { if (allOn) next.delete(p.name); else next.add(p.name); } setPicked(next); };
  const flipPrices = (name: string) => { const next = new Set(open); if (next.has(name)) next.delete(name); else next.add(name); setOpen(next); };
  const chosen = TARGETS.filter((t) => pick[t.id]).length;
  async function load() {
    setBusy(true);
    try {
      const r = await call<Synced>("POST", `${base}/sync`, { body: loadBody([...picked], pick, saved) });
      toast(parentLoadedText(picked.size, r), "ok");
      onDone();
      closeModal();
    } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); setBusy(false); }
  }
  return <Modal title={title}>
    <div className="note" style={{ marginBottom: 8 }}>Tick the products to load, or choose Select all. Only the ticked products are added or get new prices; every other product stays as it is. <b style={{ color: "#fcd34d" }}>ORIGINAL</b> is what the {shop} charges you for each plan, before your margin.</div>
    {risen.length ? <div className="note" data-testid="price-risen" style={{ marginBottom: 8, padding: 8, border: "1px solid rgba(248,113,113,.45)", borderRadius: 8, color: "#fca5a5" }}>
      🔺 {risen.length} product{risen.length === 1 ? "" : "s"} in your shop {risen.length === 1 ? "has" : "have"} a higher original price at the {shop} now than at your last Load. The lines below show the original at your last Load → the original now; your margin is not counted.
      <button type="button" className="btn ghost sm" style={{ display: "block", marginTop: 6 }} onClick={pickRisen}>SELECT PRICE INCREASED ({risen.length})</button></div> : null}
    {fallen.length ? <div className="note" data-testid="price-fallen" style={{ marginBottom: 8, padding: 8, border: "1px solid rgba(134,239,172,.45)", borderRadius: 8, color: "#86efac" }}>
      🔻 {fallen.length} product{fallen.length === 1 ? "" : "s"} in your shop {fallen.length === 1 ? "has" : "have"} a lower original price at the {shop} now than at your last Load. The lines below show the original at your last Load → the original now; your margin is not counted.
      <button type="button" className="btn ghost sm" style={{ display: "block", marginTop: 6 }} onClick={() => pickAll(fallen)}>SELECT PRICE DECREASED ({fallen.length})</button></div> : null}
    {fields.length ? <div data-testid="price-pick" style={{ marginBottom: 8, padding: 8, border: "1px solid rgba(224,168,103,.45)", borderRadius: 8 }}>
      <button type="button" className="btn ghost sm" aria-expanded={pickOpen} onClick={() => setPickOpen(!pickOpen)}>💲 Supplier prices ({chosen} chosen) {pickOpen ? "▴" : "▾"}</button>
      {pickOpen ? <>
        <div className="note" style={{ marginTop: 6 }}>Choose which of the {shop}'s prices becomes each selling price. A chosen price is used as it is, with no margin added. Where the {shop} sends no such price, or it is below your cost, your margin is used instead.</div>
        {TARGETS.map((t) => <label key={t.id} style={{ display: "block", marginTop: 8 }}><span className="note" style={{ display: "block" }}>{t.name}</span>
          <select className="tx" aria-label={t.name} value={pick[t.id] ?? ""} onChange={(e) => setPick(withPick(pick, t.id, e.target.value))}>
            <option value="">{t.none}</option>{fields.map((f) => <option key={f.id} value={f.id}>{fieldName(f)}</option>)}</select></label>)}
        {samePick(pick, saved) ? null : <div className="note" data-testid="price-pick-changed" style={{ marginTop: 6, color: "#fcd34d" }}>This choice is saved with the Load and also sets the prices of every {shop} product already in your shop again.</div>}
      </> : null}
    </div> : null}
    <input className="tx" placeholder="Search products" aria-label="Search products to load" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
    <label className="sw" style={{ cursor: "pointer", marginTop: 6 }}><b>Select all{term ? " shown" : ""} ({shown.length})</b>
      <input type="checkbox" aria-label="Select all" style={{ width: 20, height: 20, flex: "none" }} checked={allOn} disabled={!shown.length} onChange={flipAll} /></label>
    <div style={{ maxHeight: "46vh", overflow: "auto" }}>{items.length ? shown.length ? shown.map((p) => <label className="sw" style={{ cursor: "pointer" }} key={p.name}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b style={{ fontSize: 13 }}>{(p.up ?? 0) + (p.down ?? 0) > 0 ? <span data-testid="price-dot" title="Price to check" style={{ marginRight: 4 }}>🔴</span> : null}{p.name}</b>
        <span className="note" style={{ display: "block" }}>{p.plans} plan{p.plans === 1 ? "" : "s"}{p.loaded ? " · already in your shop" : " · new"}{p.off ? " · under maintenance" : ""}</span>
        {(prices[p.name] ?? []).some((row) => originalCents(row) !== null) ? <span data-testid="original-costs" style={{ display: "block", fontSize: 12, color: "#fcd34d", fontWeight: 700 }}>ORIGINAL: {(prices[p.name] ?? []).flatMap((row) => { const cents = originalCents(row); return cents === null ? [] : [`${row.label} ${usd(cents)}`]; }).join(" · ")}</span> : null}
        {(p.changes ?? []).slice(0, 4).map((c) => <span key={c.label} style={{ display: "block", fontSize: 12, color: c.to > c.from ? "#fca5a5" : "#86efac" }}>{c.to > c.from ? "🔺" : "🔻"} {c.label}: {changeWord(c)} {usd(c.from)} → {usd(c.to)}</span>)}
        {(p.up ?? 0) + (p.down ?? 0) > 4 ? <span className="note" style={{ display: "block" }}>+{(p.up ?? 0) + (p.down ?? 0) - 4} more plans changed</span> : null}
        {prices[p.name]?.length ? <button type="button" className="btn ghost sm" style={{ display: "block", marginTop: 4 }} aria-expanded={open.has(p.name)} aria-label={`${open.has(p.name) ? "Hide" : "Show"} prices: ${p.name}`}
          onClick={(e) => { e.preventDefault(); flipPrices(p.name); }}>{open.has(p.name) ? "Hide prices ▴" : "Show prices ▾"}</button> : null}
        {open.has(p.name) ? (prices[p.name] ?? []).map((row, i) => <span key={`${row.label}-${i}`} className="note" style={{ display: "block" }}><b>{row.label}</b>: {fields.flatMap((f) => { const v = row.values[f.id]; return v === undefined ? [] : [`${fieldName(f)} ${priceText(f, v)}`]; }).join(" · ") || "no price sent"}</span>) : null}</span>
      <input type="checkbox" aria-label={p.name} style={{ width: 20, height: 20, flex: "none" }} checked={picked.has(p.name)} onChange={() => flip(p.name)} /></label>)
      : <div className="note">No product found. Try a different word.</div> : <div className="note">The {shop} has no products right now.</div>}</div>
    <div className="note" style={{ margin: "8px 0" }}>{picked.size} of {items.length} selected</div>
    <div className="row"><button className="btn ghost sm" disabled={busy} onClick={closeModal}>Cancel</button>
      <button className="btn sm" disabled={busy || !picked.size} onClick={() => void load()}>{busy ? "Loading…" : `LOAD ${picked.size || ""} PRODUCT${picked.size === 1 ? "" : "S"}`}</button></div>
  </Modal>;
}
