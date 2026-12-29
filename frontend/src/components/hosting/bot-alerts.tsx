import { Ic } from "@/components/icon";
import { useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { alertsProblem, lastSaleLine, sendState, tidyIds, type AlertsData, type AlertsForm, type RecentSend } from "@/lib/admin-alerts";
import { em, Ei } from "./emoji";
import { Busy, LoadError, Loading, useShopAction } from "./shared";

type TestResult = { sent: number; failed: { id: string; reason: string }[]; warning?: string; premium?: { used: string[]; missing: string[] } };

/** The last real events and how each ended, so the owner can tell "nothing happened yet" from "it was sent" and "it failed". */
export function RecentSends({ title, empty, rows, label, problem }: { title: string; empty: string; rows: RecentSend[]; label: (kind: string) => string; problem?: string | null }) {
  return <div className="card"><h3>{title}</h3>
    {problem ? <div className="note" role="alert" style={{ color: "var(--bad)", marginBottom: 8, overflowWrap: "anywhere" }}>{problem}</div> : null}
    {rows.length ? rows.map((r, i) => <div className="sw" key={i}><div style={{ minWidth: 0 }}><b>{label(r.kind)}</b><div className="note">{new Date(r.created_at).toLocaleString()}</div></div>
      <span className="note" style={r.state === "failed" ? { color: "var(--bad)" } : undefined}>{sendState(r.state)}</span></div>)
      : <div className="note">{empty}</div>}
    <div className="note" style={{ marginTop: 6 }}>Test messages are not listed here.</div>
  </div>;
}

function Switch({ label, note, on, onChange }: { label: string; note?: string; on: boolean; onChange: (next: boolean) => void }) {
  return <div className="sw"><div style={{ minWidth: 0 }}><b>{label}</b>{note ? <div className="note">{note}</div> : null}</div>
    <button className={on ? "tog on" : "tog"} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} /></div>;
}

function AlertsFormView({ base, data }: { base: string; data: AlertsData }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [f, setF] = useState<AlertsForm>({ on: data.on, token: "", send_admin: data.send_admin, extra_ids: data.extra_ids, events: data.events });
  const [newId, setNewId] = useState("");
  const [saved, setSaved] = useState(true);
  const [missed, setMissed] = useState<TestResult["failed"]>([]);
  const [warning, setWarning] = useState("");
  const [premium, setPremium] = useState<TestResult["premium"]>();
  const set = (patch: Partial<AlertsForm>) => { setF({ ...f, ...patch }); setSaved(false); };
  const hasToken = Boolean(data.token_hint);
  function addId() {
    const id = newId.trim();
    if (!/^[1-9]\d{4,14}$/.test(id)) return toast("Enter a numeric Telegram ID, like 5400113187", "bad");
    if (f.extra_ids.includes(id)) return toast("This ID is already in the list", "bad");
    if (f.extra_ids.length >= data.max_ids) return toast(`At most ${data.max_ids} extra Telegram IDs`, "bad");
    set({ extra_ids: [...f.extra_ids, id] }); setNewId("");
  }
  async function save() {
    const problem = alertsProblem(f, hasToken, data.max_ids);
    if (problem) return toast(problem, "bad");
    const body: AlertsForm = { ...f, token: f.token.trim(), extra_ids: tidyIds(f.extra_ids) };
    if (await act("save", () => call("POST", `${base}/ctl/alerts`, { body }), "Admin alerts saved")) { setSaved(true); setF((now) => ({ ...now, token: "" })); }
  }
  async function test() {
    let result: TestResult | null = null;
    const ok = await act("test", async () => { result = await call<TestResult>("POST", `${base}/ctl/alerts/test`); });
    const got = result as TestResult | null;
    if (!ok || !got) return;
    setMissed(got.failed);
    setWarning(got.warning ?? "");
    setPremium(got.premium);
    if (got.warning) return toast(got.warning, "bad");
    toast(got.failed.length ? `Test sent to ${got.sent}, but ${got.failed.length} did not get it` : "Test alert sent", got.failed.length ? "bad" : "ok");
  }
  return <>
    <div className="card"><h3><Ic n="bell" /> Admin alerts</h3>
      <div className="note" style={{ marginBottom: 8 }}>A second bot of your own sends you a private message for every deposit, top-up, new user, payment and purchase in your shop bot. Only the bot admin and the Telegram IDs you add below get them. Your customers never see them.</div>
      <Switch label="Send admin alerts" note={f.on ? "On" : "Off: real events are not reported (a test still arrives)"} on={f.on} onChange={(on) => set({ on })} />
      {!saved ? <div className="note" style={{ color: "var(--warn)", marginTop: 6 }}>Not saved yet. Press Save admin alerts below, or nothing changes.</div> : null}
    </div>
    <div className="card"><h3><Ic n="bot" /> Alert bot</h3>
      <div className="note" style={{ marginBottom: 8 }}>Make a new bot in @BotFather (not your shop bot) and paste its token here.{hasToken ? <> Saved: <b>{data.bot_username ? `@${data.bot_username}` : "alert bot"}</b> ({data.token_hint}). Leave the box empty to keep it.</> : null}</div>
      <input className="tx" aria-label="Alert bot token" autoCapitalize="off" autoComplete="off" spellCheck={false} maxLength={120} placeholder={hasToken ? "Paste a new token to change it" : "123456789:AA…"} value={f.token} onChange={(e) => set({ token: e.target.value })} />
      <div className="note" style={{ marginTop: 8 }}>Important: every receiver must open the alert bot in Telegram and press <b>Start</b> once. Telegram does not let a bot message someone who never started it.</div>
    </div>
    <div className="card"><h3><Ic n="users" /> Who gets the alerts</h3>
      <Switch label={`Bot admin (${data.admin_tg_id})`} note="The Telegram ID you set as this bot's admin." on={f.send_admin} onChange={(on) => set({ send_admin: on })} />
      <span className="lbl" style={{ marginTop: 10 }}>Extra Telegram IDs ({f.extra_ids.length} / {data.max_ids})</span>
      {f.extra_ids.map((id) => <div className="sw" key={id}><b>{id}</b><button className="ib r" aria-label={`Remove ${id}`} onClick={() => set({ extra_ids: f.extra_ids.filter((x) => x !== id) })}><Ei of="✕" plain /></button></div>)}
      <div className="row"><input className="tx" aria-label="Telegram ID" inputMode="numeric" maxLength={15} placeholder="5400113187" value={newId} onChange={(e) => setNewId(e.target.value)} />
        <button className="ib" style={{ height: 42, padding: "0 14px", flex: "none" }} disabled={f.extra_ids.length >= data.max_ids} onClick={addId}>Add</button></div>
    </div>
    <div className="card"><h3><Ic n="sliders" /> Which alerts</h3>
      {data.kinds.map((k) => <Switch key={k.id} label={k.label} on={f.events[k.id] !== false} onChange={(on) => set({ events: { ...f.events, [k.id]: on } })} />)}
    </div>
    <button className="btn" disabled={busy !== null} onClick={() => void save()}><Busy on={busy === "save"} text="Saving">{em("💾 Save admin alerts")}</Busy></button>
    <div className="card" style={{ marginTop: 10 }}>
      <button className="ib" style={{ height: 38, padding: "0 12px" }} disabled={busy !== null || !saved || !hasToken} onClick={() => void test()}><Busy on={busy === "test"} text="Sending">Send a test alert</Busy></button>
      <div className="note" style={{ marginTop: 6 }}>{!saved ? "Save first, then you can send a test." : !hasToken ? "Save the alert bot token first." : "Sends a sample alert to every receiver now."}</div>
      {warning ? <div className="note" role="alert" style={{ color: "var(--bad)", marginTop: 6 }}>{warning}</div> : null}
      {premium ? <div className="note" style={{ marginTop: 8, overflowWrap: "anywhere" }}><b>Premium emojis in alerts</b>
        <div>{premium.used.length ? `Sent as premium (${premium.used.length}): ${premium.used.join(" ")}` : "No alert emoji has a premium one saved yet, so every alert emoji stays normal."}</div>
        {premium.missing.length ? <div>No premium one saved, so these stay normal ({premium.missing.length}): {premium.missing.join(" ")}. Save a premium emoji that stands for each of them in your premium emojis and it changes by itself.</div> : null}
        {premium.used.length ? <div>If the ones sent as premium still look normal in Telegram, the account that made the alert bot in @BotFather has no Telegram Premium. Telegram decides this by the bot's maker, not by who reads the alert.</div> : null}
      </div> : null}
      {missed.map((m) => <div className="note" key={m.id} style={{ color: "var(--bad)", marginTop: 4, overflowWrap: "anywhere" }}>{m.id}: {m.reason}. This account must open the alert bot and press Start.</div>)}
    </div>
    <RecentSends title="Last real alerts" rows={data.recent ?? []} problem={lastSaleLine(data.last_sale, "alert")} label={(kind) => data.kinds.find((k) => k.id === kind)?.label ?? kind}
      empty={data.on ? "No real event yet since alerts were switched on. An alert is made only for something that happens in your shop bot after you saved: a new user, a deposit, a payment or a purchase." : "Alerts are switched off, so no real event is reported."} />
  </>;
}

/** Manage My Shop → Alerts: the owner's second bot, who it reports to, and which events it reports. */
export function AlertsTab({ base }: { base: string }) {
  const q = useAdminQuery<AlertsData | { allowed: false }>(`${base}/ctl/alerts`);
  if (!q.data) return q.error ? <LoadError error={q.error} /> : <Loading />;
  if (!q.data.allowed) return <div className="card"><h3><Ic n="bell" /> Admin alerts</h3><div className="note">This is not open for your bot yet. Ask the admin to turn it on.</div></div>;
  // Remounted after each save, so the form starts again from what the server kept (the token box empties, the hint updates).
  return <AlertsFormView key={`${q.data.token_hint}|${q.data.bot_username}`} base={base} data={q.data} />;
}
