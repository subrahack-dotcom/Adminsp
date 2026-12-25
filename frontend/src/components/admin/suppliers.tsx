import { Ic } from "@/components/icon";
import { useState } from "react";
import { BANTI_BASE, BANTI_DEFAULT_URL, bantiSaveBody, creditRateText, readCreditInr } from "@/lib/banti";
import { parentBalanceText, parentRateText, type ParentBalanceReply } from "@/lib/parent-balance";
import { ListState, PageHead, useAction, useAdmin, useAdminQuery } from "./core";
import { LoadBox } from "./load-box";
import { AutoLoadHomeCard } from "./more";
import { usePricing } from "./pricing";

const UPSTREAM_BASE = "/sources/upstream";
const connected = (d: { connected: boolean; plans: number }) => <span className={d.connected ? "tag g" : "tag r"}>{d.connected ? `Connected · ${d.plans} plans` : "Not connected"}</span>;

type Upstream = { url: string; connected: boolean; usdInr?: number; inrPerUsd?: number; plans: number };
/** The parent shop: its address, token and rupee rate. The saved token is never sent back to this screen. */
export function ParentShopCard() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const info = useAdminQuery<Upstream>(UPSTREAM_BASE);
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const [balance, setBalance] = useState("");
  const d = info.data;
  if (!d) return <ListState query={info} empty={false} emptyTitle="" />;
  const typedRate = rate ?? (d.usdInr ? String(d.usdInr) : "");
  const dirty = url !== null || rate !== null || Boolean(token);
  async function save() {
    const usdInr = readCreditInr(rate ?? "");
    if (rate?.trim() && usdInr === null) return toast("₹ for $1 must be a number above 0", "bad");
    const saved = await run(async () => { await call("PUT", UPSTREAM_BASE, { body: { url: (url ?? d?.url ?? "").trim(), ...(token.trim() ? { token: token.trim() } : {}), ...(usdInr !== null ? { usdInr } : {}) } }); return true; }, "Parent shop saved");
    if (saved) { setUrl(null); setToken(""); setRate(null); }
  }
  async function readBalance() {
    const text = await run(async () => {
      const [reply, settings] = await Promise.all([call<ParentBalanceReply>("GET", `${UPSTREAM_BASE}/balance`), call<{ inr_per_usd: number | null }>("GET", "/settings")]);
      return parentBalanceText(reply, settings.inr_per_usd);
    });
    if (text) setBalance(text);
  }
  return (
    <section className="card" data-testid="parent-shop-card">
      <div className="h2"><h3><Ic n="store" /> Parent shop</h3>{connected(d)}</div>
      <div className="acts">
        <button className="btn sm" disabled={busy || !d.connected || dirty} onClick={() => openModal(<LoadBox base={UPSTREAM_BASE} shop="Parent shop" />)}><Ic n="download" /> Load products</button>
        <button className="btn sm ghost" disabled={busy || !d.connected} onClick={() => void readBalance()}><Ic n="wallet" /> Check balance</button>
      </div>
      {balance ? <div className="srcout ok" role="status">Balance: {balance}</div> : null}
      <details className="fold" open={!d.connected}>
        <summary>Connection</summary>
        <label className="lbl" htmlFor="parent-url">API address</label>
        <input id="parent-url" className="tx" aria-label="Parent shop API URL" placeholder="https://…/api/v1" value={url ?? d.url} onChange={(e) => setUrl(e.target.value)} />
        <label className="lbl" htmlFor="parent-token">API token</label>
        <input id="parent-token" className="tx" aria-label="Parent shop token" type="password" autoComplete="off" placeholder={d.connected ? "Saved. Type to replace" : "Paste the token"} value={token} onChange={(e) => setToken(e.target.value)} />
        <label className="lbl" htmlFor="parent-rate">₹ for $1 at the parent shop</label>
        <input id="parent-rate" className="tx" aria-label="Rupees for one parent shop dollar" inputMode="decimal" placeholder="25" value={typedRate} onChange={(e) => setRate(e.target.value)} />
        <div className="note" style={{ marginTop: 6 }}>{parentRateText(readCreditInr(typedRate), d.inrPerUsd)}</div>
        <button className="btn" disabled={busy || !dirty} onClick={() => void save()}><Ic n="save" /> Save connection</button>
      </details>
    </section>
  );
}

type Banti = { url: string; connected: boolean; apiKeyMask: string; masterKeyMask: string; creditInr: number; inrPerUsd: number; plans: number };
/** The second supplier, priced in credits. Its keys are only ever sent to the server; the card shows just their last characters. */
export function BantiShopCard() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const info = useAdminQuery<Banti>(BANTI_BASE);
  const [url, setUrl] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [masterKey, setMasterKey] = useState("");
  const [rate, setRate] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const d = info.data;
  if (!d) return info.error ? null : <ListState query={info} empty={false} emptyTitle="" />;
  const typedRate = rate ?? (d.creditInr > 0 ? String(d.creditInr) : "");
  const dirty = url !== null || rate !== null || Boolean(apiKey) || Boolean(masterKey);
  async function save() {
    if (!d) return;
    const body = bantiSaveBody({ url: url ?? d.url, apiKey, masterKey, creditInr: rate ?? "" }, d);
    if (typeof body === "string") return toast(body, "bad");
    const saved = await run(async () => { await call("PUT", BANTI_BASE, { body }); return true; }, "Bantibhaiya Shop saved");
    if (saved) { setUrl(null); setApiKey(""); setMasterKey(""); setRate(null); }
  }
  async function test() {
    const out = await run(() => call<{ products: number }>("POST", `${BANTI_BASE}/test`));
    if (out) setAnswer(`Connected. It answered with ${out.products} product${out.products === 1 ? "" : "s"}.`);
  }
  return (
    <section className="card" data-testid="banti-shop-card">
      <div className="h2"><h3><Ic n="store" /> Bantibhaiya Shop</h3>{connected(d)}</div>
      <div className="acts">
        <button className="btn sm" disabled={busy || !d.connected || dirty} onClick={() => openModal(<LoadBox base={BANTI_BASE} shop="Bantibhaiya Shop" />)}><Ic n="download" /> Load products</button>
        <button className="btn sm ghost" disabled={busy || !d.connected || dirty} onClick={() => void test()}><Ic n="zap" /> Test connection</button>
      </div>
      {answer ? <div className="srcout ok" role="status">{answer}</div> : null}
      <details className="fold" open={!d.connected}>
        <summary>Connection</summary>
        <label className="lbl" htmlFor="banti-url">Address</label>
        <input id="banti-url" className="tx" aria-label="Bantibhaiya base URL" placeholder={BANTI_DEFAULT_URL} value={url ?? d.url} onChange={(e) => setUrl(e.target.value)} />
        <label className="lbl" htmlFor="banti-api">API key</label>
        <input id="banti-api" className="tx" aria-label="Bantibhaiya API key" type="password" autoComplete="off" placeholder={d.apiKeyMask ? `Saved ${d.apiKeyMask}. Type to replace` : "API key"} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        <label className="lbl" htmlFor="banti-master">Master key</label>
        <input id="banti-master" className="tx" aria-label="Bantibhaiya master key" type="password" autoComplete="off" placeholder={d.masterKeyMask ? `Saved ${d.masterKeyMask}. Type to replace` : "Master key"} value={masterKey} onChange={(e) => setMasterKey(e.target.value)} />
        <label className="lbl" htmlFor="banti-rate">₹ per credit</label>
        <input id="banti-rate" className="tx" aria-label="Rupees per credit" inputMode="decimal" placeholder="15" value={typedRate} onChange={(e) => setRate(e.target.value)} />
        <div className="note" style={{ marginTop: 6 }}>{creditRateText(readCreditInr(typedRate), d.inrPerUsd)}</div>
        <button className="btn" disabled={busy || !dirty} onClick={() => void save()}><Ic n="save" /> Save connection</button>
      </details>
    </section>
  );
}

export function SuppliersPage() {
  const { go } = useAdmin();
  const pricing = usePricing();
  return (
    <>
      <PageHead page="a-src" />
      {pricing.data && !pricing.data.default ? <div className="callout"><b>Set your default margin</b><span className="note">New products go on sale once a margin prices them.</span><button className="btn sm" onClick={() => go("a-price")}><Ic n="tag" /> Open pricing</button></div> : null}
      <ParentShopCard />
      <BantiShopCard />
      <AutoLoadHomeCard />
    </>
  );
}
