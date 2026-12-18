import { useState } from "react";
import { BANTI_BASE, BANTI_DEFAULT_URL, bantiSaveBody, creditRateText, readCreditInr } from "@/lib/banti";
import { marginDraft, marginText, readMarginDraft, saveMarginAndApply, type Margin, type MarginDraft } from "@/lib/source-margins";
import { Ei, useAdmin, useAdminQuery } from "./core";
import { IndividualMargins, MarginEditor, TierFields } from "./margins";
import { ParentLoadBox } from "./parent-load";
import { Confirm } from "./users";

type Banti = { url: string; connected: boolean; apiKeyMask: string; masterKeyMask: string; creditInr: number; inrPerUsd: number; markupPct: number; markupFixed: number;
  markupTiers?: Pick<Margin, "reseller" | "pro">; individualMargins: number; plans: number; durations: { key: string; label: string; count: number }[]; durationMargins: Record<string, Margin> };
const COST = "cost in $ (credits × ₹ per credit ÷ ₹ for $1)";

/** Admin → Sources: the second supplier. Its keys are only ever sent to the server; the card shows just their last characters. */
export function BantiShopCard() {
  const { call, toast, openModal } = useAdmin();
  const info = useAdminQuery<Banti>(BANTI_BASE);
  const [url, setUrl] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [masterKey, setMasterKey] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const [draft, setDraft] = useState<MarginDraft | null>(null);
  const [durationMargins, setDurationMargins] = useState<Record<string, Margin> | null>(null);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const d = info.data;
  // A server without this feature answers 404: say so instead of showing a card that cannot save.
  if (info.error) return <div className="card parent-shop-card">
    <div className="h2"><h3><Ei n="key" /> Bantibhaiya Shop</h3><span className="tag r">NOT CONNECTED</span></div>
    <div className="srcout bad">Your Railway server doesn't have this feature yet. Redeploy it on Railway, then refresh this page.</div>
  </div>;
  if (!d) return null;
  const dirty = durationMargins !== null || draft !== null || url !== null || rate !== null || !!apiKey || !!masterKey;
  const defaultMargin: Margin = { pct: d.markupPct, fixed: d.markupFixed, ...(d.markupTiers ?? {}) };
  const saved = marginDraft(defaultMargin);
  const typedRate = rate ?? (d.creditInr > 0 ? String(d.creditInr) : "");
  const clear = () => { setUrl(null); setApiKey(""); setMasterKey(""); setRate(null); setDraft(null); setDurationMargins(null); };
  async function act(name: string, work: () => Promise<void>) {
    setBusy(name);
    try { await work(); } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); }
    setBusy("");
  }
  const save = () => act("save", async () => {
    const connection = bantiSaveBody({ url: url ?? d.url, apiKey, masterKey, creditInr: rate ?? "" }, d);
    if (typeof connection === "string") throw new Error(connection);
    const margin = readMarginDraft(draft ?? saved);
    if (!margin) throw new Error("Fill every margin box: 0–1000% and $0–1000000");
    let updated = 0;
    try {
      updated = await saveMarginAndApply(call, BANTI_BASE, { ...connection, markupPct: margin.pct, markupFixed: margin.fixed, markupTiers: { reseller: margin.reseller, pro: margin.pro }, ...(durationMargins ? { durationMargins } : {}) }, `${BANTI_BASE}/apply-margins`);
    } catch (error) {
      // The settings were saved even when only the price update failed, so show the saved values.
      if (error instanceof Error && error.message.startsWith("Margin saved")) { clear(); await info.refetch(); }
      throw error;
    }
    clear();
    toast(`Bantibhaiya Shop saved. Updated ${updated} plan prices.`, "ok"); await info.refetch();
  });
  const test = () => act("test", async () => {
    setResult(null);
    try { const out = await call<{ products: number }>("POST", `${BANTI_BASE}/test`); setResult({ ok: true, text: `Connected. The shop answered with ${out.products} product${out.products === 1 ? "" : "s"}.` }); }
    catch (error) { setResult({ ok: false, text: error instanceof Error ? error.message : "Test failed" }); }
  });
  return <div className="card parent-shop-card" data-testid="banti-shop-card">
    <div className="h2"><h3><Ei n="key" /> Bantibhaiya Shop</h3><span className={d.connected ? "tag g" : "tag r"}>{d.connected ? `CONNECTED · ${d.plans} PLANS` : "NOT CONNECTED"}</span></div>
    <div className="note">A second supplier beside the Parent Admin Shop. Its prices are in credits: a plan's cost = credits × ₹ per credit ÷ your "₹ for $1" rate, and your margin is added to that cost. A paid order buys the key from it at once.</div>
    <span className="lbl">Base URL</span>
    <div className="inp"><input aria-label="Bantibhaiya base URL" placeholder={BANTI_DEFAULT_URL} value={url ?? d.url} onChange={e => setUrl(e.target.value)} /></div>
    <span className="lbl">API Key</span>
    <div className="inp"><input aria-label="Bantibhaiya API key" type="password" autoComplete="off" placeholder={d.apiKeyMask ? `Saved ${d.apiKeyMask} — type to replace` : "API key"} value={apiKey} onChange={e => setApiKey(e.target.value)} /></div>
    <span className="lbl">Master Key</span>
    <div className="inp"><input aria-label="Bantibhaiya master key" type="password" autoComplete="off" placeholder={d.masterKeyMask ? `Saved ${d.masterKeyMask} — type to replace` : "Master key"} value={masterKey} onChange={e => setMasterKey(e.target.value)} /></div>
    <span className="lbl">₹ per credit</span>
    <div className="inp"><input aria-label="Rupees per credit" inputMode="decimal" placeholder="15" value={typedRate} onChange={e => setRate(e.target.value)} /></div>
    <div className="note" style={{ marginTop: 6 }}>{creditRateText(readCreditInr(typedRate), d.inrPerUsd)} After changing ₹ per credit, press Load products again so the costs follow the new rate.</div>
    <h4>Default margin (all products)</h4>
    <TierFields draft={draft ?? saved} onChange={setDraft} />
    <div className="note" style={{ marginTop: 6 }}>Three prices per plan: User, 👑 Reseller, ⭐ Pro Reseller. Priority: individual plan → duration → default. Save puts the margins on all Bantibhaiya prices right away, replacing prices edited directly in Products.</div>
    <h4>Margins by duration</h4>
    {!d.durations.length ? <div className="note">Load products first to see all hours and days together.</div> : d.durations.map(duration => {
      const m = (durationMargins ?? d.durationMargins)[duration.key];
      return <div className="source-margin-row" key={duration.key}><div><b>{duration.label}</b><div className="note">{duration.count} plans · {m ? marginText(m) : "Default margin"}</div></div>
        <button className="ib" disabled={!!busy} onClick={() => openModal(<MarginEditor title={`Margin · ${duration.label}`} margin={m ?? defaultMargin} cost={COST} onSave={async margin => {
          const next = { ...(durationMargins ?? d.durationMargins) }; if (margin) next[duration.key] = margin; else delete next[duration.key]; setDurationMargins(next);
          toast("Duration margin ready. Save Bantibhaiya Shop to keep it.", "ok");
        }} />)}>Edit margin</button></div>;
    })}
    {dirty ? <div className="note">Unsaved settings — press Save before Test, Apply or Load.</div> : null}
    <IndividualMargins count={d.individualMargins} stamp={info.dataUpdatedAt} onChange={() => void info.refetch()} base={BANTI_BASE} cost={COST} />
    <div className="acts" style={{ marginTop: 12 }}>
      <button className="btn sm" disabled={!!busy} onClick={() => void save()}>{busy === "save" ? "Saving…" : "Save"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.connected || dirty} onClick={() => void test()}><Ei n="test" /> {busy === "test" ? "Testing…" : "Test connection"}</button>
      <button className="btn sm ghost" disabled={!!busy || !d.connected || dirty} onClick={() => openModal(<ParentLoadBox base={BANTI_BASE} shop="Bantibhaiya Shop" onDone={() => void info.refetch()} />)}>Load products</button>
      <button className="btn sm ghost" disabled={!!busy || !d.plans || dirty} onClick={() => openModal(<Confirm title="Apply saved margins" yes="Apply prices" text="Recalculate all Bantibhaiya Shop prices from the last loaded costs? Individual margin exceptions are respected. Direct price edits in Products will be replaced; other products and past orders stay unchanged." onYes={() => act("apply", async () => { const out = await call<{ updated: number }>("POST", `${BANTI_BASE}/apply-margins`); toast(`Updated ${out.updated} plan prices`, "ok"); await info.refetch(); })} />)}>{busy === "apply" ? "Applying…" : "Apply saved margins"}</button>
    </div>
    {result ? <div className={`srcout ${result.ok ? "ok" : "bad"}`}>{result.text}</div> : null}
  </div>;
}
