import { Ic } from "@/components/icon";
import { useRef, useState } from "react";
import { money, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { UserPageHead } from "./user-portal-shared";
import { BotPanel } from "./hosting/bot-panel";
import { em } from "./hosting/emoji";
import { Busy, EmptyBox, LoadError, Loading, botTag, leftText, secondsLeft, useShopAction, type HostedBot, type Hosting, type Plan } from "./hosting/shared";

const planOptions = (plans: Plan[]) => plans.map((p) => <option key={p.id} value={p.id}>{p.label} — {money(p.price_cents)}</option>);
const newKey = () => `host_${crypto.randomUUID().replaceAll("-", "")}`;

function RenewBox({ bot, plans }: { bot: HostedBot; plans: Plan[] }) {
  const { call, closeModal } = useAdmin();
  const { act, busy } = useShopAction();
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const key = useRef(newKey());
  return <>
    <h3 style={{ margin: "0 0 10px" }}><Ic n="refresh" /> Renew {bot.name}</h3><div className="note">Days are added on top of what is left.</div>
    <span className="lbl">Plan</span><select className="sel" value={planId} onChange={(e) => setPlanId(e.target.value)}>{planOptions(plans)}</select>
    <button className="btn" disabled={busy !== null} onClick={async () => {
      if (await act("go", () => call("POST", `/hosting/bots/${bot.id}/renew`, { body: { planId, idempotencyKey: key.current } }), "Renewed")) closeModal();
    }}><Busy on={busy === "go"} text="Paying">Pay and renew</Busy></button><button className="btn ghost" onClick={closeModal}>Cancel</button>
  </>;
}
function TokenBox({ bot }: { bot: HostedBot }) {
  const { call, closeModal } = useAdmin();
  const { act, busy } = useShopAction();
  const [token, setToken] = useState("");
  return <>
    <h3 style={{ margin: "0 0 10px" }}><Ic n="key" /> Change bot token</h3><div className="note">Moves this hosting to another bot. No extra payment.</div>
    <span className="lbl">New bot token</span><input className="tx" autoComplete="off" spellCheck={false} aria-label="New bot token" value={token} onChange={(e) => setToken(e.target.value)} />
    <button className="btn" disabled={busy !== null} onClick={async () => {
      if (await act("go", () => call("POST", `/hosting/bots/${bot.id}/token`, { body: { token: token.trim() } }), "Token updated")) closeModal();
    }}><Busy on={busy === "go"} text="Checking">Save</Busy></button><button className="btn ghost" onClick={closeModal}>Cancel</button>
  </>;
}
function DeleteBox({ bot }: { bot: HostedBot }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [typed, setTyped] = useState("");
  return <>
    <h3 style={{ margin: "0 0 10px" }}><Ic n="trash" /> Delete {bot.name}?</h3>
    <div className="note" style={{ color: "var(--bad)" }}>Your bot will be stopped and its whole database (users, orders, settings, backups) will be erased. This cannot be undone and the days left on your plan are <b>not refunded</b>.</div>
    <span className="lbl">Type <b>Delete</b> to confirm</span><input className="tx" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Type DELETE to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} />
    <button className="btn red" disabled={busy !== null} onClick={async () => {
      if (typed.trim().toUpperCase() !== "DELETE") return toast("Type DELETE to confirm", "bad");
      if (await act("go", () => call("DELETE", `/hosting/bots/${bot.id}`, { query: { confirm: "yes" } }), "Bot deleted")) closeModal();
    }}><Busy on={busy === "go"} text="Deleting">Delete my bot</Busy></button><button className="btn ghost" onClick={closeModal}>Cancel</button>
  </>;
}
function LogBox({ log }: { log: string }) {
  const { closeModal } = useAdmin();
  return <>
    <h3 style={{ margin: "0 0 10px" }}><Ic n="log" /> Bot log</h3>
    <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 11, maxHeight: "55vh", overflow: "auto", background: "var(--field)", borderRadius: 10, padding: 10, margin: 0 }}>{log || "No log yet."}</pre>
    <button className="btn ghost" onClick={closeModal}>Close</button>
  </>;
}

function BotCard({ bot, plans, onManage }: { bot: HostedBot; plans: Plan[]; onManage: () => void }) {
  const { call, toast, openModal } = useAdmin();
  const { act, busy } = useShopAction();
  const tag = botTag(bot);
  return <div className="card">
    <div className="row" style={{ alignItems: "flex-start" }}><div style={{ minWidth: 0 }}><b style={{ fontSize: 15 }}>{bot.name}</b><div className="note">@{bot.bot_username || "-"} · admin ID {bot.admin_telegram_id}</div></div>
      <div style={{ flex: "none", textAlign: "right" }}><span className={`tag ${tag.kind}`}>{tag.text}</span><div className="note" style={{ marginTop: 4 }}>{leftText(secondsLeft(bot.expires_at))}</div></div></div>
    <div className="note" style={{ marginTop: 6 }}>Valid till {when(bot.expires_at)}</div>
    {bot.admin_off ? <div className="note" style={{ color: "var(--bad)", marginTop: 6 }}>{em("⚠")} The admin switched this bot off. It stays offline until the admin switches it on again.</div> : null}
    {bot.last_error ? <div className="note" style={{ color: "var(--bad)", marginTop: 6 }}>{em("⚠")} {bot.last_error}</div> : null}
    <div className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
      <button className="btn sm" style={{ flex: "1 1 100%", margin: "0 0 6px" }} onClick={onManage}><Ic n="store" /> Manage my shop</button>
      <button className="ib g" onClick={() => (plans.length ? openModal(<RenewBox bot={bot} plans={plans} />) : toast("No plans available", "bad"))}>Renew</button>
      <button className="ib" disabled={busy === "restart"} onClick={() => void act("restart", () => call("POST", `/hosting/bots/${bot.id}/restart`), "Bot restarted")}><Busy on={busy === "restart"}>{em("🔄")} Restart</Busy></button>
      <button className="ib" onClick={() => openModal(<TokenBox bot={bot} />)}>Token</button>
      <button className="ib" onClick={async () => {
        try { const r = await call<{ log: string }>("GET", `/hosting/bots/${bot.id}/log`); openModal(<LogBox log={r.log} />); }
        catch (error) { toast(error instanceof Error ? error.message : "Could not load", "bad"); }
      }}>Logs</button>
      <button className="ib r" onClick={() => openModal(<DeleteBox bot={bot} />)}><Ic n="trash" /> Delete</button></div>
  </div>;
}

/** The seller's bot credit: what they have, and the box to redeem a code the admin gave them. */
export function BotCreditCard({ credit }: { credit: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [code, setCode] = useState("");
  async function redeem() {
    const typed = code.trim();
    if (!typed) return toast("Enter the redeem code", "bad");
    let added = "0";
    const done = await act("redeem", async () => { added = (await call<{ added_cents: string }>("POST", "/hosting/redeem", { body: { code: typed } })).added_cents; });
    if (done) { toast(`${money(added)} bot credit added`, "ok"); setCode(""); }
  }
  return <div className="card" data-testid="bot-credit"><h3><Ic n="coins" /> Bot credit: {money(credit)}</h3>
    <div className="note">Bot credit pays only for bot hosting (a new bot or a renewal) and is used before your wallet balance. It comes from the admin: by a redeem code, or added to your account directly.</div>
    <span className="lbl">Redeem code</span><input className="tx" autoComplete="off" spellCheck={false} aria-label="Redeem code" placeholder="BOT-XXXX-XXXX-XXXX" maxLength={60} value={code} onChange={(e) => setCode(e.target.value)} />
    <button className="btn" disabled={busy !== null} onClick={() => void redeem()}><Busy on={busy === "redeem"} text="Redeeming">Redeem</Busy></button></div>;
}

export function HostingPage() {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const hosting = useAdminQuery<Hosting>("/hosting");
  const [manage, setManage] = useState<string | null>(null);
  const [form, setForm] = useState({ token: "", admin: "", shop: "", planId: "" });
  const key = useRef(newKey());
  const d = hosting.data;

  if (manage) return <BotPanel botId={manage} onBack={() => setManage(null)} />;
  if (!d) return <><UserPageHead page="hosting" />{hosting.error ? <LoadError error={hosting.error} /> : <Loading />}</>;
  const off = !d.enabled, plans = d.plans;
  const planId = form.planId || plans[0]?.id || "";

  async function start() {
    const token = form.token.trim(), shop = form.shop.trim(), admin = form.admin.trim();
    if (!token) return toast("Enter the bot token", "bad");
    if (!(Number.parseInt(admin, 10) > 0)) return toast("Enter the admin Telegram ID", "bad");
    if (shop.length < 2) return toast("Enter your shop name", "bad");
    const plan = plans.find((p) => p.id === planId);
    if (!plan) return toast("No plans available", "bad");
    if (!window.confirm(`Pay ${money(plan.price_cents)} for ${plan.label}?`)) return;
    const done = await act("go", () => call("POST", "/hosting/bots", { body: { planId, name: shop, token, adminId: admin, idempotencyKey: key.current } }), "Your bot is live!");
    if (done) { setForm({ token: "", admin: "", shop: "", planId: "" }); key.current = newKey(); }
  }

  return <>
    <UserPageHead page="hosting" />
    <div className="note" style={{ textAlign: "center", marginBottom: 12 }}>Get your own shop bot, running on our server. Send your bot token, admin ID and shop name — your bot starts instantly. Products and durations are added automatically; open your bot and send /admin to set your prices. The hosting fee and the keys your bot sells are paid from your wallet balance.</div>
    {off ? <div className="card" style={{ borderColor: "var(--bad)" }}><b>Bot hosting is switched off right now.</b><div className="note">Please check again later.</div></div> : null}
    {d.bot_credit_cents !== undefined ? <BotCreditCard credit={d.bot_credit_cents} /> : null}
    <div>{d.bots.map((bot) => <BotCard key={bot.id} bot={bot} plans={plans} onManage={() => setManage(bot.id)} />)}</div>
    {off ? null : plans.length ? <div className="card"><h3><Ic n="bot" /> Host a new bot</h3>
      <span className="lbl">Bot token (from @BotFather)</span><input className="tx" autoComplete="off" spellCheck={false} aria-label="Bot token (from @BotFather)" placeholder="123456789:AAxxxxxxxxxxxxxxxx" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
      <span className="lbl">Bot admin Telegram ID</span><input className="tx" type="number" min={1} inputMode="numeric" aria-label="Bot admin Telegram ID" placeholder="Numeric Telegram ID of the bot admin" value={form.admin} onChange={(e) => setForm({ ...form, admin: e.target.value })} />
      <span className="lbl">Shop name</span><input className="tx" maxLength={40} aria-label="Shop name" placeholder="My Store" value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value })} />
      <span className="lbl">Plan</span><select className="sel" aria-label="Plan" value={planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>{planOptions(plans)}</select>
      <button className="btn" disabled={busy !== null} onClick={() => void start()}><Busy on={busy === "go"} text="Starting">Pay and start bot</Busy></button></div>
      : <div className="card"><EmptyBox title="No plans yet">The admin has not added any hosting plan yet.</EmptyBox></div>}
    {d.payments.length ? <><div className="sec">Hosting payments</div><div className="card">{d.payments.map((o) => <div className="sw" key={o.id}><div style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{o.kind === "renew" ? "Renewed" : "New bot"} · {o.plan_label}</b><div className="note">{o.bot_name} · {when(o.created_at)}{Number(o.credit_cents ?? 0) > 0 ? ` · ${money(o.credit_cents ?? "0")} from bot credit` : ""}</div></div><b>{money(o.price_cents)}</b></div>)}</div></> : null}
  </>;
}
