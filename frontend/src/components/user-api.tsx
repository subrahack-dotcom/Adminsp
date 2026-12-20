
import { getRouteApi } from "@tanstack/react-router";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";

import { PortalIcon as Ei } from "./user-portal-icons";

import { money, useAction, useAdmin, useAdminQuery } from "@/components/admin/core";

import { UserPageHead, copy, useOverview, useStats, type Product } from "./user-portal-shared";
const dashboardRoute = getRouteApi("/dashboard");
export type ApiToken = { id: string; name: string; prefix: string; expires_at: string; revoked_at: string | null; created_at: string };
export function apiCallTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true }).replace(",", "").toLowerCase();
}
export function ApiPage() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const overview = useOverview();
  const stats = useStats();
  const tokens = useAdminQuery<{ data: ApiToken[] }>("/keys");
  const [fresh, setFresh] = useState<string | null>(null);
  const active = (tokens.data?.data ?? []).find((t) => !t.revoked_at && new Date(t.expires_at) > new Date());
  async function regenerate() {
    const made = await run(async () => {
      const made = await call<{ token: string }>("POST", "/keys");
      if (active) await call("DELETE", `/keys/${active.id}`);
      return made;
    }, "New API token created");
    if (made) setFresh(made.token);
  }
  const usage = stats.data?.usage ?? [];
  // The week shown is the one of the moment the page was opened.
  const [opened] = useState(() => new Date());
  const today = opened.toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(opened); d.setDate(d.getDate() - 6 + i); const key = d.toISOString().slice(0, 10); return { key, label: d.toLocaleDateString("en-GB", { weekday: "short" }), calls: usage.find((u) => u.day === key)?.calls ?? 0 }; });
  const peak = Math.max(1, ...days.map((d) => d.calls));
  const limit = overview.data ? overview.data.api_rate_limit ?? overview.data.settings.apiDefaultLimit : null;
  const base = dashboardRoute.useLoaderData().apiBase;
  const lastCall = stats.data?.lastCall;
  return (
    <>
      <UserPageHead page="api" />
      {overview.data && !overview.data.api_enabled ? <div className="note">API Access is switched off for your account.</div> : (
        <>
          <div className="card generator-card">
            <div className="wmk" aria-hidden="true" />
            <h3 className="left"><Ei n="check" /> {active ? "API Access Active" : "No active token"}</h3>
            <div className="note">Your token</div>
            <div className={fresh ? "kb" : "kb single"}><code data-testid="user-api-token">{fresh ?? (active ? `••••••••${active.prefix.slice(-4)}` : "—")}</code>{fresh ? <button className="ib" aria-label="Copy token" onClick={() => copy(fresh, toast)}><Ei n="copy" /></button> : null}</div>
            <button className="btn ghost" disabled={busy} onClick={() => void regenerate()}><Ei n="reset" /> {active ? "REGENERATE" : "GENERATE TOKEN"}</button>
            <div className="note">A token is shown in full only right after you generate it. Regenerating stops the old token immediately.</div>
          </div>
          <div className="card generator-card">
            <div className="wmk" aria-hidden="true" />
            <h3 className="left"><Ei n="statistics" /> API Usage</h3>
            <div className="stat api-usage">
              <div><span><Ei n="phone" p /> Total calls</span><b>{usage.reduce((n, u) => n + u.calls, 0).toLocaleString("en-US")}</b></div>
              <div><span><Ei n="calendar" p /> Today</span><b>{usage.find((u) => u.day === today)?.calls ?? 0}</b></div>
              <div className="last-call"><span><Ei n="clock" p /> Last call</span><b className="sm">{apiCallTime(lastCall?.at)}</b>{lastCall?.ip ? <small>from {lastCall.ip}</small> : null}</div>
              <div><span><Ei n="gauge" p /> Rate limit</span><b>{limit ?? "…"} <small>/min</small></b></div>
              <div><span><Ei n="shield" p /> Rate limited</span><b>{usage.reduce((n, u) => n + u.limited, 0)}</b></div>
              <div><span><Ei n="shield" p /> Rate limited today</span><b>{usage.find((u) => u.day === today)?.limited ?? 0}</b></div>
            </div>
            <div className="lbl">LAST 7 DAYS</div>
            <div className="bars">{days.map((d) => <div key={d.key}><i style={{ height: `${d.calls ? Math.max(3, (d.calls / peak) * 70) : 0}px` }} /><span>{d.calls}</span><small>{d.label}</small></div>)}</div>
          </div>
          <div className="card generator-card">
            <div className="wmk" aria-hidden="true" />
            <h3 className="left"><Ei n="log" /> API Documentation</h3>
            <div className="stat"><div><span>Base URL</span><b className="sm">{base}</b></div><div><span>Auth</span><b className="sm">Authorization: Bearer &lt;token&gt;</b></div></div>
            <div className="note" style={{ margin: "0 0 10px" }}>Limit: <b>{limit ?? "…"} calls per minute (all endpoints together)</b>. Over the limit returns HTTP 429 - wait a few seconds and retry. Prices and balance come in INR with matching *_usd fields ($1 = 50 INR). product_id is the id from /catalog.</div>
            <QuickGenerate base={base} />
            {ENDPOINTS.map((e) => <Endpoint key={e.path + e.method} base={base} e={e} />)}
            <div className="note" style={{ marginTop: 8 }}>Errors: HTTP 401 = bad or revoked token, 429 = slow down. Purchase failures come back as ok: false with a message.</div>
          </div>
        </>
      )}
    </>
  );
}

/** What stops a password change, in the user's words; null when it can be sent. */
export const ENDPOINTS = [
  { method: "GET", path: "/balance", title: "Your balance", info: "", res: '{"ok": true, "data": {"balance": 2500.0, "currency": "INR", "balance_usd": 50.0}}' },
  { method: "GET", path: "/catalog", title: "Products & prices", info: "Fetch once and cache the ids. Add ?include=glory to also list Guild Glory plans - they carry needs_guild_id: true.", res: '{"ok": true, "data": {"currency": "INR", "usd_to_inr": 50, "products": [\n  {"product_id": 62, "product_name": "...", "plans": [{"id": 12, "duration": "1 Day"}]}\n]}}' },
  { method: "POST", path: "/generate", title: "Buy keys", info: "Body: product_id, quantity, idempotency_key (optional but recommended - a retry with the same key never charges twice). For a Guild Glory plan also send guild_id (numbers): you get a launch instead of keys, quantity is always 1.", res: '{"ok": true, "data": {"keys": ["XXXX-XXXX-XXXX"]}}\n{"ok": true, "data": {"launch": {"id": 12, "state": "pending"}}}\n{"ok": false, "error": {"message": "..."}}' },
  { method: "GET", path: "/glory", title: "Guild Glory launches", info: "?guild_id=... checks a guild before you buy (free). ?id=<launch id> shows one launch. No parameter lists your launches. State is pending, running, done or failed. A failed launch is refunded automatically (refunded: true).", res: 'curl -s "{base}/glory?guild_id=123456789"\n{"ok": true, "data": {"guild_id": "123456789"}}\n\ncurl -s "{base}/glory"\n{"ok": true, "launches": [{"id": 12, "state": "done"}]}' },
] as const;
export function Endpoint({ base, e }: { base: string; e: (typeof ENDPOINTS)[number] }) {
  const { toast } = useAdmin();
  const [open, setOpen] = useState(true);
  return <div className={open ? "ep-box on" : "ep-box"}>
    <button className="ep" aria-expanded={open} onClick={() => setOpen(!open)}><span className={e.method === "GET" ? "m g" : "m p"}>{e.method}</span><code>{e.path}</code><small>{e.title}</small></button>
    {open ? <div className="ep-body">{e.info ? <div className="note">{e.info}</div> : null}<div className="code"><pre>{e.res.replaceAll("{base}", base)}</pre><button className="ib" aria-label={`Copy ${e.path} example`} onClick={() => copy(e.res.replaceAll("{base}", base), toast)}><Ei n="copy" /></button></div></div> : null}
  </div>;
}
export type Lang = "curl" | "php" | "python" | "node";
/** Ready-to-run purchase call for one plan number. */
export function snippet(lang: Lang, base: string, number: number | string, guildId?: string, requestId = "order-1001") {
  const body = JSON.stringify({product_id:number, quantity:1, idempotency_key:requestId, ...(guildId !== undefined ? {guild_id:guildId || "YOUR_GUILD_ID"} : {})}).replace(/":/g, '": ').replace(/,"/g, ', "');
  const url = `${base}/generate`;
  if (lang === "curl") return [`curl -X POST "${url}"`, '-H "Authorization: Bearer <your-token>"', '-H "Content-Type: application/json"', `-d '${body}'`].join(` ${String.fromCharCode(92,10)}  `);
  if (lang === "php") return `$ch = curl_init("${url}");
curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Authorization: Bearer <your-token>", "Content-Type: application/json"],
  CURLOPT_POSTFIELDS => '${body}']);
echo curl_exec($ch);`;
  if (lang === "python") return `# Install first: python -m pip install requests
import requests

API_TOKEN = "YOUR_API_TOKEN"

response = requests.post(
    "${url}",
    headers={"Authorization": f"Bearer {API_TOKEN}"},
    json=${body},
    timeout=30,
)

result = response.json()
if result.get("status") == "pending":
    print("Pending admin review:", result["order_id"])
else:
    print("Key:", result.get("key", ""))
    print("Balance (cents):", result.get("balance_cents"))
# Reuse the same idempotency_key for retries, never for a new order.
# After a timeout, check /orders. Never assume a refund.
`;
  return `const r = await fetch("${url}", { method: "POST",
  headers: { Authorization: "Bearer <your-token>", "Content-Type": "application/json" },
  body: JSON.stringify(${body}) });
console.log(await r.json());`;
}
export function QuickGenerate({ base }: { base: string }) {
  const { toast } = useAdmin();
  const catalog = useAdminQuery<{ data: Product[] }>("/catalog");
  const [q, setQ] = useState(""); const [pick, setPick] = useState(""); const [lang, setLang] = useState<Lang>("curl");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [guildId, setGuildId] = useState("");
  const all = (catalog.data?.data ?? []).flatMap((p) => p.plans.map((pl) => ({ key: pl.id, needsGuild: Boolean(pl.needs_guild_id), number: (pl.number ?? pl.id), text: `${pl.number ? `#${pl.number} · ` : ""}${p.name} ${pl.label} (${money(pl.price_cents)})` })));
  const n = q.trim().toLowerCase();
  const list = all.filter((o) => !n || o.text.toLowerCase().includes(n));
  const chosen = list.find((o) => o.key === pick) ?? list[0];
  const code = snippet(lang, base, chosen ? chosen.number : "YOUR_PRODUCT_ID", chosen?.needsGuild ? guildId : undefined);
  return <>
    <div className="lbl"><Ei n="bolt" /> QUICK GENERATE</div>
    <input className="tx" aria-label="Search product, duration or ID" placeholder="🔍 Search product, duration or ID (e.g. abcd, 7 days, 19)" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="qg">
      <Dialog.Root open={pickerOpen} onOpenChange={setPickerOpen}>
        <Dialog.Trigger asChild><button type="button" className="sel api-plan-trigger" aria-label="Plan for the example" disabled={!list.length}><span>{chosen?.text ?? "No matching plans"}</span><span aria-hidden="true">▾</span></button></Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="api-plan-veil" />
          <Dialog.Content className="api-plan-popup" aria-describedby={undefined}>
            <Dialog.Title className="api-plan-title">Plan for the example</Dialog.Title>
            <div className="api-plan-options" role="listbox" aria-label="Product plans">
              {list.map((o) => <button type="button" role="option" aria-selected={o.key === chosen?.key} key={o.key} onClick={() => { setPick(o.key); setPickerOpen(false); }} onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const options = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button") ?? []);
                const index = options.indexOf(event.currentTarget);
                const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
                options[next]?.focus();
              }}><span>{o.text}</span><i aria-hidden="true" /></button>)}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <input className="tx" aria-label="Quantity" value="1" readOnly title="One key per purchase" />
    </div>
    {chosen?.needsGuild ? <><label className="lbl" htmlFor="api-guild-id">GUILD ID</label><input id="api-guild-id" className="tx" inputMode="numeric" value={guildId} onChange={e=>setGuildId(e.target.value.replace(/\D/g,""))} maxLength={30}/></> : null}
    <div className="langs">{(["curl", "php", "python", "node"] as const).map((l) => <button key={l} className={lang === l ? "on" : ""} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}</div>
    <div className="code generate" role="region" aria-label="Generate API code"><pre>{code}</pre><button className="ib" aria-label="Copy code" onClick={() => copy(code, toast)}><Ei n="copy" /></button></div>
  </>;
}

