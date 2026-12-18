import { useEffect, useState } from "react";
import { Modal, useAdmin } from "./core";

type ParentItem = { name: string; plans: number; loaded: boolean; off: boolean };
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
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await call<{ products: ParentItem[] }>("GET", `${base}/catalog`);
        if (live) setItems(list.products);
      } catch (error) {
        // A server without this feature yet answers 404.
        const old = (error as { status?: number } | null)?.status === 404;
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
  const flipAll = () => { const next = new Set(picked); for (const p of shown) { if (allOn) next.delete(p.name); else next.add(p.name); } setPicked(next); };
  async function load() {
    setBusy(true);
    try {
      const r = await call<Synced>("POST", `${base}/sync`, { body: { names: [...picked] } });
      toast(parentLoadedText(picked.size, r), "ok");
      onDone();
      closeModal();
    } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); setBusy(false); }
  }
  return <Modal title={title}>
    <div className="note" style={{ marginBottom: 8 }}>Tick the products to load, or choose Select all. Only the ticked products are added or get new prices; every other product stays as it is.</div>
    <input className="tx" placeholder="Search products" aria-label="Search products to load" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
    <label className="sw" style={{ cursor: "pointer", marginTop: 6 }}><b>Select all{term ? " shown" : ""} ({shown.length})</b>
      <input type="checkbox" aria-label="Select all" style={{ width: 20, height: 20, flex: "none" }} checked={allOn} disabled={!shown.length} onChange={flipAll} /></label>
    <div style={{ maxHeight: "46vh", overflow: "auto" }}>{items.length ? shown.length ? shown.map((p) => <label className="sw" style={{ cursor: "pointer" }} key={p.name}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b style={{ fontSize: 13 }}>{p.name}</b>
        <span className="note" style={{ display: "block" }}>{p.plans} plan{p.plans === 1 ? "" : "s"}{p.loaded ? " · already in your shop" : " · new"}{p.off ? " · under maintenance" : ""}</span></span>
      <input type="checkbox" aria-label={p.name} style={{ width: 20, height: 20, flex: "none" }} checked={picked.has(p.name)} onChange={() => flip(p.name)} /></label>)
      : <div className="note">No product found. Try a different word.</div> : <div className="note">The {shop} has no products right now.</div>}</div>
    <div className="note" style={{ margin: "8px 0" }}>{picked.size} of {items.length} selected</div>
    <div className="row"><button className="btn ghost sm" disabled={busy} onClick={closeModal}>Cancel</button>
      <button className="btn sm" disabled={busy || !picked.size} onClick={() => void load()}>{busy ? "Loading…" : `LOAD ${picked.size || ""} PRODUCT${picked.size === 1 ? "" : "S"}`}</button></div>
  </Modal>;
}
