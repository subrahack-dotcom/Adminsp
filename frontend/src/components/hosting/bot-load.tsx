import { Ic } from "@/components/icon";
import { em } from "./emoji";
import { useEffect, useState } from "react";
import { botLoadSource, noApiKeyMessage } from "@/lib/bot-load-source";
import { useAdmin } from "@/components/admin/core";
import { Busy, Loading, PriceMoveTag, useShopAction } from "./shared";

type LoadItem = { pid: string; name: string; plans: number; loaded: boolean; category: string; change?: string };
type Loaded = { products: number; added: number; categories_added?: number };

/** What the bot owner is told after a Load. */
export function loadedText(r: Loaded) {
  const parts = [`${r.products} product${r.products === 1 ? "" : "s"} loaded`, r.added ? `${r.added} plan price${r.added === 1 ? "" : "s"} updated` : "your prices kept"];
  if (r.categories_added) parts.push(`${r.categories_added} categor${r.categories_added === 1 ? "y" : "ies"} added`);
  return parts.join(" · ");
}

/** Load products pop-up: every product of the API in use; the bot owner ticks the ones to load, or all of them. */
export function LoadBox({ base }: { base: string }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [items, setItems] = useState<LoadItem[] | null>(null);
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  // Off: the margins the bot owner set stay. On: the chosen products go back to the shop's default price.
  const [reset, setReset] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        // Products come only from an API whose key is set; with none set the owner is told instead.
        const connection = await call<{ api_auto: boolean; direct_on: boolean; direct_allowed: boolean }>("GET", `${base}/ctl/settings`);
        if (!botLoadSource(connection)) throw new Error(noApiKeyMessage(connection.direct_allowed));
        const list = await call<{ products: LoadItem[] }>("POST", `${base}/ctl/products/load/preview`);
        if (live) setItems(list.products);
      } catch (error) { if (live) setProblem(error instanceof Error ? error.message : "Could not read the products"); }
    })();
    return () => { live = false; };
  }, [base, call]);
  if (problem) return <><h3><Ic n="download" /> Load products</h3><div className="note" style={{ color: "var(--bad)", marginBottom: 12 }}>{problem}</div><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Close</button></>;
  if (!items) return <><h3><Ic n="download" /> Load products</h3><Loading /></>;
  const term = search.trim().toLowerCase();
  const shown = items.filter((p) => !term || p.name.toLowerCase().includes(term));
  const allOn = shown.length > 0 && shown.every((p) => picked.has(p.pid));
  // NEW marks a product that came after the bot's first Load; with nothing loaded yet every product would be new, so no tag then.
  const someLoaded = items.some((p) => p.loaded);
  const flip = (pid: string) => { const next = new Set(picked); if (next.has(pid)) next.delete(pid); else next.add(pid); setPicked(next); };
  const flipAll = () => { const next = new Set(picked); for (const p of shown) { if (allOn) next.delete(p.pid); else next.add(p.pid); } setPicked(next); };
  async function load() {
    let result: Loaded = { products: 0, added: 0 };
    const ok = await act("load", async () => { result = await call<Loaded>("POST", `${base}/ctl/products/load`, { body: reset ? { pids: [...picked], reset: true } : { pids: [...picked] } }); });
    if (!ok) return;
    toast(loadedText(result), "ok");
    closeModal();
  }
  return <>
    <h3><Ic n="download" /> Load products</h3>
    <div className="note" style={{ marginBottom: 8 }}>Tick the products to load, or choose Select all. A plan that is new to your bot is set to the shop's default price, and the product goes into the shop's default category by itself. <b>The margins you set are not changed, and a price you removed stays removed</b>, unless you tick the box at the bottom.</div>
    <input className="tx" placeholder="Search products" aria-label="Search products to load" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
    <label className="sw" style={{ cursor: "pointer", marginTop: 6 }}><b>Select all{term ? " shown" : ""} ({shown.length})</b>
      <input type="checkbox" aria-label="Select all" style={{ width: 20, height: 20, flex: "none" }} checked={allOn} disabled={!shown.length} onChange={flipAll} /></label>
    <div style={{ maxHeight: "46vh", overflow: "auto" }}>{items.length ? shown.length ? shown.map((p) => <label className="sw" style={{ cursor: "pointer" }} key={p.pid}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b style={{ fontSize: 13 }}>{p.name}</b>{someLoaded && !p.loaded ? <> <span className="tag g" data-testid="new-product">NEW</span></> : null}{p.loaded && p.change ? <> <PriceMoveTag change={p.change} /></> : null}
        <span className="note" style={{ display: "block" }}>{p.plans} plan{p.plans === 1 ? "" : "s"}{p.category ? em(` · 📁 ${p.category}`) : ""}{p.loaded ? " · already in your bot" : ""}</span></span>
      <input type="checkbox" aria-label={p.name} style={{ width: 20, height: 20, flex: "none" }} checked={picked.has(p.pid)} onChange={() => flip(p.pid)} /></label>)
      : <div className="note">No product found. Try a different word.</div> : <div className="note">The shop has no products for you right now.</div>}</div>
    <div className="note" style={{ margin: "8px 0" }}>{picked.size} of {items.length} selected</div>
    <label className="loadreset"><input type="checkbox" aria-label="Update prices to the shop's default" checked={reset} onChange={(e) => setReset(e.target.checked)} />
      <span><b>Update prices to the shop's default</b><span className="note" style={{ display: "block" }}>{reset ? "The margins you set on the selected products will be replaced by the default price." : "Leave this off to keep the margins you set. Tick it only if you want the default price again."}</span></span></label>
    <div className="row"><button className="btn ghost" style={{ margin: 0 }} disabled={busy !== null} onClick={closeModal}>Cancel</button>
      <button className="btn" style={{ margin: 0 }} disabled={busy !== null || !picked.size} onClick={() => void load()}><Busy on={busy === "load"} text="Loading">Load {picked.size || ""} product{picked.size === 1 ? "" : "s"}</Busy></button></div>
  </>;
}
