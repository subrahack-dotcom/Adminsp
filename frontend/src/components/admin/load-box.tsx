import { useEffect, useState } from "react";
import { ApiError, Modal, money, useAction, useAdmin } from "./core";

// The supplier's price at the last load against its price now. up / down / changes are worked out by the server; a margin never counts.
type CostChange = { label: string; from: number; to: number };
type Item = { name: string; plans: number; loaded: boolean; off: boolean; up?: number; down?: number; changes?: CostChange[] };
type Catalog = { products: Item[]; prices?: Record<string, { label: string; cost?: number }[]> };
// skipped / skippedWhy: the plans the server left out and why (skipList in server/src/upstream.js). renamed: products the supplier renamed.
type Synced = { created: number; updated: number; total: number; waiting?: number; hidden?: string[]; back?: string[]; skipped?: number; skippedWhy?: Record<string, number>; renamed?: { from: string; to: string }[] };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const SKIP_WORDS: Record<string, string> = { no_price: "the supplier sent no price (0)", no_margin: "no default margin to price a new plan", incomplete: "the supplier's line has no id or name" };
/** "3 plans skipped: 2 the supplier sent no price (0), 1 no default margin to price a new plan". Empty when nothing was skipped. */
export function skippedText(r: Pick<Synced, "skipped" | "skippedWhy">) {
  if (!r.skipped) return "";
  const why = Object.entries(r.skippedWhy ?? {}).filter(([, n]) => n > 0).map(([reason, n]) => `${n} ${SKIP_WORDS[reason] ?? reason}`).join(", ");
  return `${plural(r.skipped, "plan")} skipped${why ? `: ${why}` : ""}`;
}
type View = "all" | "new" | "moved";

const moved = (p: Item) => (p.up ?? 0) + (p.down ?? 0) > 0;
/** What the admin is told after a load. */
export function loadedText(products: number, r: Synced) {
  return `${plural(products, "product")} loaded: ${plural(r.created, "new plan")}, ${r.updated} updated${r.waiting ? ". Set your default margin to put them on sale." : ""}${r.hidden?.length ? `. ${plural(r.hidden.length, "product")} no longer at the supplier hidden, margins kept.` : ""}${r.back?.length ? `. ${plural(r.back.length, "product")} back on sale.` : ""}${r.renamed?.length ? `. ${plural(r.renamed.length, "product")} renamed by the supplier, plans and margins kept.` : ""}${r.skipped ? `. ${skippedText(r)}.` : ""}`;
}

/** Suppliers: every product a supplier offers. Only the ticked ones are loaded; the rest, and every margin, stay as they are. */
export function LoadBox({ base, shop }: { base: string; shop: string }) {
  const { call, closeModal, toast, go } = useAdmin();
  const { run, busy } = useAction();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("all");
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await call<Catalog>("GET", `${base}/catalog`);
        if (live) setCatalog(list);
      } catch (error) {
        const old = error instanceof ApiError && error.status === 404;
        if (live) setProblem(old ? "Your server needs its update first. Deploy the server folder on Railway, then try again." : error instanceof Error ? error.message : `Could not read the products of ${shop}`);
      }
    })();
    return () => { live = false; };
  }, [call, base, shop]);
  const title = `Load from ${shop}`;
  if (problem) return <Modal title={title}><p className="note bad" role="alert">{problem}</p><button className="btn ghost" onClick={closeModal}>Close</button></Modal>;
  if (!catalog) return <Modal title={title}><div className="skeleton" role="status" aria-label="Loading"><i /><i /><i /></div></Modal>;
  const items = catalog.products;
  const fresh = items.filter((p) => !p.loaded), changed = items.filter(moved);
  const term = search.trim().toLowerCase();
  const shown = (view === "new" ? fresh : view === "moved" ? changed : items).filter((p) => !term || p.name.toLowerCase().includes(term));
  const allOn = shown.length > 0 && shown.every((p) => picked.has(p.name));
  const set = (names: string[], on: boolean) => setPicked((old) => { const next = new Set(old); for (const name of names) if (on) next.add(name); else next.delete(name); return next; });
  async function load() {
    const done = await run(() => call<Synced>("POST", `${base}/sync`, { body: { names: [...picked] } }));
    if (!done) return;
    toast(loadedText(picked.size, done), "ok");
    closeModal();
    if (done.waiting) go("a-price");
  }
  const costs = (name: string) => (catalog.prices?.[name] ?? []).flatMap((row) => (typeof row.cost === "number" ? [`${row.label} ${money(row.cost)}`] : [])).join(" · ");
  const tab = (id: View, label: string, n: number) => <button className={view === id ? "on" : ""} aria-pressed={view === id} onClick={() => setView(id)}>{label} ({n})</button>;
  return (
    <Modal title={title}>
      <div className="tabs" role="group" aria-label="Which products">{tab("all", "All", items.length)}{tab("new", "New", fresh.length)}{tab("moved", "Price changed", changed.length)}</div>
      <div className="inp"><input aria-label="Search products to load" placeholder="Search products" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <label className="sw" style={{ cursor: "pointer" }}><b>Select all shown ({shown.length})</b>
        <input type="checkbox" aria-label="Select all" checked={allOn} disabled={!shown.length} onChange={() => set(shown.map((p) => p.name), !allOn)} /></label>
      <div style={{ maxHeight: "46vh", overflow: "auto" }}>
        {shown.map((p) => (
          <label className="sw" style={{ cursor: "pointer" }} key={p.name}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              <b>{p.name}</b> {p.loaded ? null : <span className="tag p">New</span>} {p.off ? <span className="tag r">Off at supplier</span> : null}
              <span className="note" style={{ display: "block" }}>{costs(p.name) || plural(p.plans, "plan")}</span>
              {(p.changes ?? []).slice(0, 4).map((c) => <span key={c.label} className={c.to > c.from ? "bad" : "ok"} style={{ display: "block", fontSize: 13 }}>{c.label}: {money(c.from)} → {money(c.to)}</span>)}
            </span>
            <input type="checkbox" aria-label={p.name} checked={picked.has(p.name)} onChange={() => set([p.name], !picked.has(p.name))} />
          </label>
        ))}
        {shown.length ? null : <p className="note">{term ? "No product found." : view === "new" ? "Everything here is already in your shop." : view === "moved" ? "No supplier price changed since your last load." : `${shop} has no products right now.`}</p>}
      </div>
      <button className="btn" disabled={busy || !picked.size} onClick={() => void load()}>{busy ? "Loading…" : picked.size ? `Load ${plural(picked.size, "product")}` : "Choose products"}</button>
    </Modal>
  );
}
