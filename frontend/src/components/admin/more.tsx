import { Ic } from "@/components/icon";
import { isRecord } from "@/lib/json";
import { useState } from "react";
import { Ei, ListState, Modal, PageHead, Pager, SaveSwitches, Toggle, amountInput, money, sendTogether, useAction, useAdmin, useAdminQuery, useSettled, useSwitches, when, type Paged } from "./core";
import { Confirm } from "./users";
import { DefaultCategories } from "./bot-defaults";
import { BotCreditCodes } from "./bot-credit-codes";
import { DefaultBotDesign } from "./bot-default-design";
import { PremiumEmojis } from "./premium-emojis";
import { ImportUsersModal } from "./bot-import-users";
import { DatabaseCopy } from "./database-copy";
import { AuthenticatorSetup } from "../authenticator-setup";
import { OrderHistory } from "../order-history";
import { PushCard } from "../push-card";

const empty = (v: string) => v.trim();

/** Pick a seller by typing part of their username. */
function UserPicker({ value, onPick }: { value: { id: string; username: string } | null; onPick: (u: { id: string; username: string } | null) => void }) {
  const [q, setQ] = useState("");
  const users = useAdminQuery<Paged<{ id: string; username: string }>>("/users", { q: q.trim(), limit: "6" }, q.trim().length > 0 && !value);
  if (value) return <div className="sw"><b>{value.username}</b><button className="ib" style={{ flex: "none" }} onClick={() => onPick(null)}>Change</button></div>;
  return (
    <>
      <input className="tx" placeholder="Search user…" aria-label="User" value={q} onChange={(e) => setQ(e.target.value)} />
      {(users.data?.data ?? []).map((u) => <button key={u.id} className="ib" style={{ margin: "6px 6px 0 0" }} onClick={() => onPick(u)}>{u.username}</button>)}
    </>
  );
}

type Sale = { id: string; product_name: string; plan_label: string; key_text: string; price_cents: string; via: string; created_at: string; username: string };
export function SalesPage() {
  const { toast } = useAdmin();
  const [f, setF] = useState({ q: "", user: "", from: "", to: "", via: "" });
  const [page, setPage] = useState(1);
  const query: Record<string, string> = { page: String(page), limit: "20" };
  for (const [k, v] of Object.entries(f)) if (v.trim()) query[k] = v.trim();
  const sales = useAdminQuery<Paged<Sale> & { amountCents: string }>("/sales", query);
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const rows = sales.data?.data ?? [];
  return (
    <>
      <PageHead page="a-keys" />
      <OrderHistory admin />
      <div className="card">
        <div className="row"><input className="tx" placeholder="Search key…" value={f.q} onChange={(e) => set("q", e.target.value)} /><input className="tx" placeholder="Seller" value={f.user} onChange={(e) => set("user", e.target.value)} /></div>
        <div className="row" style={{ marginTop: 8 }}><input className="tx" type="date" aria-label="From" value={f.from} onChange={(e) => set("from", e.target.value)} /><input className="tx" type="date" aria-label="To" value={f.to} onChange={(e) => set("to", e.target.value)} /></div>
        <select className="tx" style={{ marginTop: 8 }} aria-label="Bought via" value={f.via} onChange={(e) => set("via", e.target.value)}><option value="">All</option><option value="dashboard">Dashboard</option><option value="api">API</option></select>
        {sales.data ? <div className="note" style={{ marginTop: 8 }}>{sales.data.total} keys · {money(sales.data.amountCents)}</div> : null}
      </div>
      <ListState query={sales} empty={!rows.length} icon="key" emptyTitle="No keys sold" emptyText="Sold keys show up here." />
      {rows.map((s) => (
        <div className="sub" key={s.id}>
          <div className="h"><Ei n="key" /> {s.product_name} · {s.plan_label}<span className="tag p" style={{ marginLeft: "auto" }}>{s.via.toUpperCase()}</span></div>
          <div className="st"><span style={{ wordBreak: "break-all" }}>{s.key_text}</span><button className="ib" style={{ flex: "none" }} onClick={() => void navigator.clipboard?.writeText(s.key_text).then(() => toast("Copied", "ok"))}>Copy</button></div>
          <div className="st"><span><Ei n="user" /> {s.username}</span><span>{money(s.price_cents)}</span><span><Ei n="clock" /> {when(s.created_at)}</span></div>
        </div>
      ))}
      <Pager page={page} total={sales.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}

type Deposit = { id: string; username: string; amount_cents: string; credited_cents: string | null; reference: string; note: string; method: string; status: string; created_at: string };
export function DepositsPage() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const [status, setStatus] = useState("pending");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState({ amount: "", reference: "", method: "manual", note: "" });
  const [user, setUser] = useState<{ id: string; username: string } | null>(null);
  const term = useSettled(q.trim());
  const deposits = useAdminQuery<Paged<Deposit>>("/deposits", { ...(status ? { status } : {}), q: term, page: String(page), limit: "20" }, true, true);
  async function add() {
    if (!user) return toast("Pick a user", "bad");
    const amount = amountInput(form.amount);
    if (!amount || Number(amount) <= 0) return toast("Enter an amount like 10 or 10.50", "bad");
    if (!empty(form.reference)) return toast("Enter a payment reference", "bad");
    const done = await run(() => call("POST", "/deposits", { body: { userId: user.id, amount, reference: form.reference.trim(), method: form.method, note: form.note.trim() } }), "Deposit recorded");
    if (done) { setForm({ amount: "", reference: "", method: "manual", note: "" }); setUser(null); }
  }
  const review = (d: Deposit, next: "approved" | "rejected") => openModal(<Confirm title={next === "approved" ? "Approve deposit" : "Reject deposit"} yes={next === "approved" ? "Approve" : "Reject"} danger={next === "rejected"}
    text={next === "approved" ? <>Credit <b>{d.username}</b> for {money(d.amount_cents)}? Only approve when the payment really arrived.</> : <>Reject {money(d.amount_cents)} from <b>{d.username}</b>?</>}
    onYes={() => run(() => call("POST", `/deposits/${d.id}/review`, { body: { status: next } }), next === "approved" ? "Deposit approved" : "Deposit rejected")} />);
  const rows = deposits.data?.data ?? [];
  return (
    <>
      <PageHead page="a-dep" />
      <details className="card">
        <summary><b>Record a deposit by hand</b></summary>
        <UserPicker value={user} onPick={setUser} />
        <div className="row" style={{ marginTop: 8 }}><input className="tx" inputMode="decimal" placeholder="Amount $" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <select className="tx" aria-label="Method" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}><option value="manual">Manual</option><option value="upi">UPI</option><option value="usdt">USDT</option></select></div>
        <input className="tx" style={{ marginTop: 8 }} placeholder="Reference (UTR / TxID)" maxLength={100} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
        <input className="tx" style={{ marginTop: 8 }} placeholder="Note (optional)" maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        <button className="btn" disabled={busy} onClick={() => void add()}><Ei n="deposit" p /> Record deposit</button>
      </details>
      <div className="tabs" role="group" aria-label="Deposit status">
        {[["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["", "All"]].map(([v, l]) => <button key={l} className={status === v ? "on" : ""} aria-pressed={status === v} onClick={() => { setStatus(v ?? ""); setPage(1); }}>{l}</button>)}
      </div>
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search user or reference…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
      <ListState query={deposits} empty={!rows.length} icon="deposit" emptyTitle="No deposits" />
      {rows.map((d) => (
        <div className="sub" key={d.id}>
          <div className="h"><Ei n="user" /> {d.username}<span className={d.status === "approved" ? "tag g" : d.status === "rejected" ? "tag r" : "tag p"} style={{ marginLeft: "auto" }}>{d.status.toUpperCase()}</span></div>
          <div className="st"><span><Ei n="wallet" /> {money(d.amount_cents)}{d.credited_cents !== null ? <> → credited {money(d.credited_cents)}</> : null}</span><span>{d.method.toUpperCase()}</span></div>
          <div className="st"><span style={{ wordBreak: "break-all" }}>Ref: {d.reference}</span><span><Ei n="clock" /> {when(d.created_at)}</span></div>
          {d.note ? <div className="note">{d.note}</div> : null}
          {d.status === "pending" ? <div className="acts"><button className="ib g" disabled={busy} onClick={() => review(d, "approved")}><Ei n="check" /> Approve</button><button className="ib r" disabled={busy} onClick={() => review(d, "rejected")}><Ei n="cross" /> Reject</button></div> : null}
        </div>
      ))}
      <Pager page={page} total={deposits.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}

type Settings = { shop_name: string; subseller_start_balance: number | null; inr_per_usd: number | null; usdt_to_inr: number | null; pro_inr_per_usd: number | null; add_funds_map: string;
  maintenance_on: boolean; maintenance_message: string; hosting_enabled: boolean; hosting_max_bots: number; hosting_markup_user: number | null; hosting_markup_reseller: number | null; api_default_limit: number;
  /** Missing on a server that does not know the switch yet. */
  auto_load_on?: boolean; push_on?: boolean };
function useSettings() { return useAdminQuery<Settings>("/settings"); }
function NumField({ label, value, onSave, integer }: { label: string; value: number | null; onSave: (v: number | null) => void; integer?: boolean }) {
  const { toast } = useAdmin();
  const [v, setV] = useState(value === null ? "" : String(value));
  function save() {
    const t = v.trim();
    if (t === "") return onSave(null);
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n))) return toast(`${label}: enter a valid number`, "bad");
    onSave(n);
  }
  return (<><span className="lbl">{label}</span><div className="row"><input className="tx" inputMode="decimal" aria-label={label} value={v} onChange={(e) => setV(e.target.value)} /><button className="ib g" style={{ flex: "none" }} onClick={save}><Ic n="save" /> Save</button></div></>);
}

/**
 * Owner's rule: the main admin can stop the 15-minute automatic Load and start it again from the home screen.
 * Mirrors settings.auto_load_on in server/src/settings.js and the check in server/src/auto-load.js; change both together.
 */
export function AutoLoadHomeCard() {
  const { call, role } = useAdmin();
  const { run, busy } = useAction();
  const s = useAdminQuery<Settings>("/settings", undefined, role === "admin").data;
  if (role !== "admin" || typeof s?.auto_load_on !== "boolean") return null;
  const on = s.auto_load_on;
  return (
    <div className="card" data-testid="auto-load-home">
      <div className="h2"><h3><Ic n="refresh" /> Automatic load</h3><span className={on ? "tag g" : "tag r"}>{on ? "ON" : "OFF"}</span></div>
      <div className="note">{on ? "Every 15 minutes: newest supplier prices come in and new products go on sale at your default margin." : "Stopped. Supplier prices and new products come in only when you press Load."}</div>
      <button className={on ? "btn sm ghost" : "btn sm"} style={{ marginTop: 8 }} disabled={busy}
        onClick={() => void run(() => call("PUT", "/settings", { body: { auto_load_on: !on } }), on ? "Auto load turned off" : "Auto load turned on")}>
        {busy ? "Saving…" : on ? "Turn off auto load" : "Turn on auto load"}
      </button>
    </div>
  );
}

/**
 * Owner's rule (2026-12-24): the main admin can stop all push notifications (phones and browsers) from the home screen and start them again.
 * Notifications still appear under the bell. Mirrors settings.push_on in server/src/settings.js and the check in server/src/push.js; change both together.
 */
export function PushHomeCard() {
  const { call, role } = useAdmin();
  const { run, busy } = useAction();
  const s = useAdminQuery<Settings>("/settings", undefined, role === "admin").data;
  if (role !== "admin" || typeof s?.push_on !== "boolean") return null;
  const on = s.push_on;
  return (
    <div className="card" data-testid="push-home">
      <div className="h2"><h3><Ic n="bell" /> Push notifications</h3><span className={on ? "tag g" : "tag r"}>{on ? "ON" : "OFF"}</span></div>
      <div className="note">{on ? "Every notification is also pushed to the phones and browsers that allowed it." : "Stopped. Nothing is pushed to anyone; notifications still show under the bell."}</div>
      <button className={on ? "btn sm ghost" : "btn sm"} style={{ marginTop: 8 }} disabled={busy}
        onClick={() => void run(() => call("PUT", "/settings", { body: { push_on: !on } }), on ? "Push notifications turned off" : "Push notifications turned on")}>
        {busy ? "Saving…" : on ? "Turn off push notifications" : "Turn on push notifications"}
      </button>
    </div>
  );
}

export function SettingsPage() {
  const { call } = useAdmin();
  const { run, busy } = useAction();
  const settings = useSettings();
  const s = settings.data;
  const put = (patch: Partial<Settings>, msg = "Saved") => void run(() => call("PUT", "/settings", { body: patch }), msg);
  const switches = useSwitches(async (changes) => { for (const [, on] of changes) await call("PUT", "/settings", { body: { maintenance_on: on } }); });
  const [text, setText] = useState<{ shop_name?: string; add_funds_map?: string; maintenance_message?: string }>({});
  return (
    <>
      <PageHead page="a-set" />
      <ListState query={settings} empty={false} emptyTitle="" />
      {s ? (
        <>
          <div className="card">
            <h3><Ei n="gear" /> Shop</h3>
            <span className="lbl">Shop name</span>
            <div className="row"><input className="tx" maxLength={80} aria-label="Shop name" value={text.shop_name ?? s.shop_name} onChange={(e) => setText({ ...text, shop_name: e.target.value })} />
              <button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => put({ shop_name: (text.shop_name ?? s.shop_name).trim() })}><Ic n="save" /> Save</button></div>
            <NumField label="Sub-seller starting balance ($)" value={s.subseller_start_balance} onSave={(v) => put({ subseller_start_balance: v })} />
            <NumField label="API calls per minute (default)" integer value={s.api_default_limit} onSave={(v) => v !== null && put({ api_default_limit: v })} />
          </div>
          <div className="card">
            <h3><Ei n="coins" /> Rates</h3>
            <NumField label="₹ for $1 of balance (users) — paying $1 is always ₹100" value={s.inr_per_usd} onSave={(v) => put({ inr_per_usd: v })} />
            <NumField label="₹ for $1 of balance (pro resellers)" value={s.pro_inr_per_usd} onSave={(v) => put({ pro_inr_per_usd: v })} />
            <NumField label="₹ per 1 USDT" value={s.usdt_to_inr} onSave={(v) => put({ usdt_to_inr: v })} />
            <span className="lbl">Add Funds boxes: pay amount = extra % (like 10, 50=0.5)</span>
            <div className="row"><input className="tx" maxLength={500} aria-label="Add Funds bonus" value={text.add_funds_map ?? s.add_funds_map} onChange={(e) => setText({ ...text, add_funds_map: e.target.value })} />
              <button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => put({ add_funds_map: (text.add_funds_map ?? s.add_funds_map).trim() })}><Ic n="save" /> Save</button></div>
          </div>
          <div className="card">
            <div className="sw"><b>Maintenance mode</b><Toggle label="Maintenance mode" {...switches.bind("maintenance_on", s.maintenance_on)} /></div>
            <span className="lbl">Message shown to sellers</span>
            <textarea className="tx" maxLength={500} aria-label="Maintenance message" value={text.maintenance_message ?? s.maintenance_message} onChange={(e) => setText({ ...text, maintenance_message: e.target.value })} />
            <button className="btn sm ghost" style={{ marginTop: 8 }} disabled={busy} onClick={() => put({ maintenance_message: (text.maintenance_message ?? s.maintenance_message).trim() })}>Save message</button>
          </div>
        </>
      ) : null}
      <DatabaseCopy />
      <PushCard />
      <SaveSwitches switches={switches} />
    </>
  );
}

/** One bot's state in the admin's list: why it is off comes first (plan ended, owner banned, the admin's own switch). */
export function adminBotState(b: { running: boolean; expires_at: string; admin_off?: boolean | undefined; owner_banned?: boolean | undefined }, now: number): string {
  if (new Date(b.expires_at).getTime() <= now) return "Expired";
  if (b.owner_banned) return "Off: owner is banned";
  if (b.admin_off) return "Off: switched off by admin";
  return b.running ? "Running" : "Stopped";
}
type HostPlan = { id: string; label: string; days: number; price_cents: string; enabled: boolean };
export function HostingPage() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const settings = useSettings();
  const plans = useAdminQuery<{ data: HostPlan[] }>("/hosting-plans");
  const bots = useAdminQuery<Paged<{ id: string; name: string; bot_username: string; running: boolean; expires_at: string; username: string; direct_api: boolean; notify_allowed?: boolean; alerts_allowed?: boolean; famgateway?: boolean; admin_off?: boolean; owner_banned?: boolean }>>("/hosted-bots", { limit: "100" });
  const [form, setForm] = useState({ label: "", days: "", price: "" });
  // "Expired" is judged against the moment the page was opened; the list is re-read after every change anyway.
  const [openedAt] = useState(() => Date.now());
  // Keys: "set" (bot hosting on/off), "plan|<id>", "bot|<id>|<switch>". Different bots, plans and the hosting switch go side by side;
  // one bot's own switches go one after another: a bot's gateway switch must not race its other switches.
  const switches = useSwitches((changes) => {
    const groups = new Map<string, (() => Promise<unknown>)[]>();
    for (const [key, on] of changes) {
      const [kind, id, what] = key.split("|");
      const job = kind === "set" ? () => call("PUT", "/settings", { body: { hosting_enabled: on } })
        : kind === "plan" && id ? () => call("PATCH", `/hosting-plans/${id}`, { body: { enabled: on } })
        : kind === "bot" && id && what ? () => call("POST", `/hosted-bots/${id}/${what}`, { body: { on } }) : null;
      if (!job) continue;
      const group = kind === "bot" ? `bot|${id}` : key;
      groups.set(group, [...(groups.get(group) ?? []), job]);
    }
    return sendTogether([...groups.values()].map((jobs) => async () => { for (const job of jobs) await job(); }));
  });
  const s = settings.data;
  async function add() {
    const days = Number(form.days); const price = amountInput(form.price);
    if (!form.label.trim()) return toast("Enter a plan name like 30 Days", "bad");
    if (!Number.isInteger(days) || days < 1) return toast("Days must be a whole number", "bad");
    if (price === null) return toast("Enter a price", "bad");
    const done = await run(() => call("POST", "/hosting-plans", { body: { label: form.label.trim(), days, price } }), "Plan added");
    if (done) setForm({ label: "", days: "", price: "" });
  }
  const rows = plans.data?.data ?? [];
  return (
    <>
      <PageHead page="a-host" />
      {s ? (
        <div className="card">
          <div className="sw"><b>Bot hosting</b><Toggle label="Bot hosting" {...switches.bind("set", s.hosting_enabled)} /></div>
          <NumField label="Max bots per user" integer value={s.hosting_max_bots} onSave={(v) => v !== null && void run(() => call("PUT", "/settings", { body: { hosting_max_bots: v } }), "Saved")} />
          <NumField label="Added to each hosting plan for users ($)" value={s.hosting_markup_user} onSave={(v) => void run(() => call("PUT", "/settings", { body: { hosting_markup_user: v } }), "Saved")} />
          <NumField label="Added to each hosting plan for resellers ($)" value={s.hosting_markup_reseller} onSave={(v) => void run(() => call("PUT", "/settings", { body: { hosting_markup_reseller: v } }), "Saved")} />
        </div>
      ) : null}
      <div className="card">
        <h3><Ei n="plus" /> Add plan</h3>
        <div className="row"><input className="tx" placeholder="30 Days" maxLength={40} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          <input className="tx" inputMode="numeric" placeholder="Days" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
          <input className="tx" inputMode="decimal" placeholder="Price $" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></div>
        <button className="btn" disabled={busy} onClick={() => void add()}><Ei n="plus" p /> Add plan</button>
      </div>
      <ListState query={plans} empty={!rows.length} emptyTitle="No hosting plans" />
      {rows.map((p) => (
        <div className="sw" key={p.id}>
          <span><b>{p.label}</b> · {p.days} days · {money(p.price_cents)}</span>
          <span style={{ display: "flex", gap: 6, flex: "none" }}>
            <Toggle label={`Enable ${p.label}`} {...switches.bind(`plan|${p.id}`, p.enabled)} />
            <button className="ib r" aria-label={`Delete ${p.label}`} onClick={() => openModal(<Confirm title="Delete plan" yes="Delete" danger text={<>Delete <b>{p.label}</b>?</>} onYes={() => run(() => call("DELETE", `/hosting-plans/${p.id}`), "Plan deleted")} />)}><Ei n="trash" /></button>
          </span>
        </div>
      ))}
      <BotCreditCodes />
      <DefaultCategories />
      <PremiumEmojis />
      <DefaultBotDesign />
      <h2 className="sec">Hosted bots</h2>
      {bots.data?.data.length ? bots.data.data.map((b) => (
        <div className="card" key={b.id} style={{ margin: "0 0 8px" }}>
          <div style={{ minWidth: 0, overflowWrap: "anywhere", marginBottom: 6 }}><b>{b.name}</b>{b.bot_username ? ` · @${b.bot_username}` : ""} · {b.username}<br />
            <small>{adminBotState(b, openedAt)} · {when(b.expires_at)}</small></div>
          {/* An older server sends no admin_off: then it has no such switch and none is shown. */}
          {b.admin_off === undefined ? null : <div className="sw"><span>Bot active <small>({b.admin_off ? "switched off by you" : b.owner_banned ? "on, but its owner is banned" : "on"})</small></span>
            <Toggle label={`Bot active for ${b.name}`} {...switches.bind(`bot|${b.id}|active`, !b.admin_off)} /></div>}
          <div className="sw"><span>Real Admin Shop API <small>({b.direct_api ? "open" : "closed"})</small></span>
            <Toggle label={`Real Admin Shop API for ${b.name}`} {...switches.bind(`bot|${b.id}|direct`, b.direct_api)} /></div>
          <div className="sw"><span>Purchase notifications <small>({b.notify_allowed ? "open" : "closed"})</small></span>
            <Toggle label={`Purchase notifications for ${b.name}`} {...switches.bind(`bot|${b.id}|notify`, Boolean(b.notify_allowed))} /></div>
          <div className="sw"><span>Admin alerts (second bot) <small>({b.alerts_allowed ? "open" : "closed"})</small></span>
            <Toggle label={`Admin alerts for ${b.name}`} {...switches.bind(`bot|${b.id}|alerts`, Boolean(b.alerts_allowed))} /></div>
          <div className="sw"><span>FamGateway payments <small>({b.famgateway ? "FamGateway only" : "PanelPay only"}; switching erases the other gateway's saved details)</small></span>
            <Toggle label={`FamGateway payments for ${b.name}`} {...switches.bind(`bot|${b.id}|famgateway`, Boolean(b.famgateway))} /></div>
          <button className="ib" style={{ marginTop: 8 }} onClick={() => openModal(<ImportUsersModal bot={b} />)}>Bring users from old bot</button>
        </div>
      )) : <div className="note">No seller has a bot yet.</div>}
      <SaveSwitches switches={switches} />
    </>
  );
}

type Manager = { id: string; username: string; permissions: string[]; disabled: boolean; totp_enabled: boolean; last_login_at: string | null };
const PERM_NAMES: Record<string, string> = { dashboard: "Dashboard", users: "Users", balances: "Balances", products: "Products", sales: "Sales", deposits: "Deposits", settings: "Settings", logs: "Logs", api: "API" };
function ManagerPasswordModal({ manager }: { manager: Manager }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const [pw, setPw] = useState("");
  return (
    <Modal title={<>Password · {manager.username}</>}>
      <input className="tx" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={pw} onChange={(e) => setPw(e.target.value)} />
      <button className="btn" disabled={busy} onClick={() => void (async () => { if (pw.length < 8) return toast("At least 8 characters", "bad"); if (await run(() => call("POST", `/managers/${manager.id}/password`, { body: { password: pw } }), "Password changed")) closeModal(); })()}><Ic n="save" /> Save</button>
    </Modal>
  );
}
export function ManagersPage() {
  const { call, toast, openModal, role } = useAdmin();
  const { run, busy } = useAction();
  const managers = useAdminQuery<{ data: Manager[]; permissions: string[] }>("/managers", undefined, role === "admin");
  const [form, setForm] = useState({ username: "", password: "" });
  // Keys: "<manager id>|<permission>". A manager's permissions are sent as one list, so several switches of one manager cannot overwrite each other.
  const switches = useSwitches((changes) => sendTogether((managers.data?.data ?? []).flatMap((m) => {
      const own = changes.flatMap(([key, on]) => { const [id, perm] = key.split("|"); return id === m.id && perm ? [{ perm, on }] : []; });
      if (!own.length) return [];
      const off = own.filter((c) => !c.on).map((c) => c.perm), on = own.filter((c) => c.on).map((c) => c.perm);
      return [() => call("PATCH", `/managers/${m.id}`, { body: { permissions: [...m.permissions.filter((p) => !off.includes(p) && !on.includes(p)), ...on] } })];
    })), "Access saved");
  if (role !== "admin") return (<><PageHead page="a-mgr" /><div className="note">Only the main admin can manage managers.</div></>);
  async function add() {
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(form.username.trim())) return toast("Username: 3 or more letters, numbers, _ or -", "bad");
    if (form.password.length < 8) return toast("Password needs at least 8 characters", "bad");
    const done = await run(() => call("POST", "/managers", { body: { username: form.username.trim(), password: form.password } }), "Manager created");
    if (done) setForm({ username: "", password: "" });
  }
  const rows = managers.data?.data ?? [];
  const perms = managers.data?.permissions ?? [];
  return (
    <>
      <PageHead page="a-mgr" />
      <div className="card">
        <h3><Ei n="plus" /> New manager</h3>
        <div className="row"><input className="tx" placeholder="Username" autoCapitalize="off" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input className="tx" type="password" placeholder="Password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
        <div className="note" style={{ marginTop: 8 }}>New managers start with no access. Tick what they can see below.</div>
        <button className="btn" disabled={busy} onClick={() => void add()}><Ei n="plus" p /> Create manager</button>
      </div>
      <ListState query={managers} empty={!rows.length} icon="users" emptyTitle="No managers yet" />
      {rows.map((m) => (
        <div className="sub" key={m.id}>
          <div className="h"><Ei n="user" /> {m.username}{m.disabled ? <span className="tag r">Disabled</span> : null}{m.totp_enabled ? <span className="tag g">2FA</span> : null}</div>
          <div className="st"><span><Ei n="clock" /> {m.last_login_at ? `Last sign-in ${when(m.last_login_at)}` : "Never signed in"}</span></div>
          {perms.map((p) => (
            <div className="sw" key={p}><span>{PERM_NAMES[p] ?? p}</span>
              <Toggle label={`${m.username} ${PERM_NAMES[p] ?? p}`} {...switches.bind(`${m.id}|${p}`, m.permissions.includes(p))} /></div>
          ))}
          <div className="acts">
            <button className="ib" onClick={() => void run(() => call("PATCH", `/managers/${m.id}`, { body: { disabled: !m.disabled } }), m.disabled ? "Manager enabled" : "Manager disabled")}>{m.disabled ? "Enable" : "Disable"}</button>
            <button className="ib o" onClick={() => openModal(<ManagerPasswordModal manager={m} />)}><Ei n="key" /> Password</button>
            <button className="ib r" aria-label={`Delete ${m.username}`} onClick={() => openModal(<Confirm title="Delete manager" yes="Delete" danger text={<>Delete <b>{m.username}</b>? They are signed out at once.</>} onYes={() => run(() => call("DELETE", `/managers/${m.id}`), "Manager deleted")} />)}><Ei n="trash" /></button>
          </div>
        </div>
      ))}
      <SaveSwitches switches={switches} />
    </>
  );
}

type ApiRow = { id: string; username: string; status: string; api_rate_limit: number | null; calls: string; limited: string };
export function ApiMonitorPage() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const mon = useAdminQuery<Paged<ApiRow> & { usersWithApi: number; callsToday: number; limitedToday: number; defaultLimit: number }>("/api-monitor", { q: useSettled(q.trim()), page: String(page), limit: "20" }, true, true);
  const rows = mon.data?.data ?? [];
  return (
    <>
      <PageHead page="a-api" />
      {mon.data ? (
        <div className="card">
          <div className="sw"><span className="note">Users with API</span><b>{mon.data.usersWithApi}</b></div>
          <div className="sw"><span className="note">Calls today</span><b>{mon.data.callsToday}</b></div>
          <div className="sw"><span className="note">Blocked by limit today</span><b>{mon.data.limitedToday}</b></div>
          <div className="sw"><span className="note">Default limit</span><b>{mon.data.defaultLimit}/min</b></div>
        </div>
      ) : null}
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search users…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
      <ListState query={mon} empty={!rows.length} icon="api" emptyTitle="No users with API access" emptyText="Turn on API for a user from Users → API." />
      {rows.map((r) => (
        <div className="sw" key={r.id}><span><b>{r.username}</b>{r.status === "banned" ? <span className="tag r">Banned</span> : null}</span>
          <span className="note">{r.calls} calls · {r.limited} blocked · {r.api_rate_limit ?? mon.data?.defaultLimit}/min</span></div>
      ))}
      <Pager page={page} total={mon.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}

type Log = { id: string; actor: string; action: string; target_type: string | null; target_id: string | null; details: unknown; ip: string | null; created_at: string };
/** A saved margin reads as "50%" or "+0.5"; any other list of values as it is stored. */
const logValue = (v: unknown): string => (isRecord(v) && "kind" in v && "value" in v ? (v["kind"] === "pct" ? `${String(v["value"])}%` : `+${String(v["value"])}`) : v !== null && typeof v === "object" ? JSON.stringify(v) : String(v));
export function LogsPage() {
  const [q, setQ] = useState("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const logs = useAdminQuery<Paged<Log> & { actions: string[] }>("/logs", { q: useSettled(q.trim()), ...(action ? { action } : {}), page: String(page), limit: "30" }, true, true);
  const rows = logs.data?.data ?? [];
  return (
    <>
      <PageHead page="a-log" />
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="inp" style={{ flex: 2 }}><input placeholder="Search logs…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <select className="tx" aria-label="Action" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}><option value="">All actions</option>{(logs.data?.actions ?? []).map((a) => <option key={a} value={a}>{a.replaceAll("_", " ")}</option>)}</select>
      </div>
      <ListState query={logs} empty={!rows.length} icon="log" emptyTitle="No activity yet" />
      {rows.map((l) => {
        const details = l.details && typeof l.details === "object" ? Object.entries(l.details).map(([k, v]) => `${k.replaceAll("_", " ")}: ${logValue(v)}`).join(" · ") : "";
        return (
          <div className="sub" key={l.id}>
            <div className="h"><Ei n="log" /> {l.action.replaceAll("_", " ")}<span className="note" style={{ marginLeft: "auto" }}>{when(l.created_at)}</span></div>
            <div className="st"><span><Ei n="user" /> {l.actor}</span>{l.ip ? <span>{l.ip}</span> : null}</div>
            {details ? <div className="note" style={{ wordBreak: "break-all" }}>{details}</div> : null}
          </div>
        );
      })}
      <Pager page={page} total={logs.data?.total ?? 0} limit={30} onPage={setPage} />
    </>
  );
}

type Me = { username: string; role: string; twoFactor?: boolean; totpEnabled?: boolean };
export function AccountPage() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const me = useAdminQuery<Me & Record<string, unknown>>("/account");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [offPw, setOffPw] = useState("");
  const on = Boolean(me.data && (me.data["totpEnabled"] ?? me.data["twoFactor"] ?? me.data["totp_enabled"]));
  async function change() {
    if (!pw.current) return toast("Enter your current password", "bad");
    if (pw.next.length < 8) return toast("New password needs at least 8 characters", "bad");
    if (await run(() => call("POST", "/account/password", { body: pw }), "Password changed. Other devices were signed out.")) setPw({ current: "", next: "" });
  }
  return (
    <>
      <PageHead page="a-acct" />
      <ListState query={me} empty={false} emptyTitle="" />
      {me.data ? (
        <>
          <div className="card"><div className="sw"><span className="note">Signed in as</span><b>{me.data.username} · {me.data.role}</b></div></div>
          <div className="card">
            <h3><Ei n="key" /> Change password</h3>
            <input className="tx" type="password" autoComplete="current-password" placeholder="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
            <input className="tx" style={{ marginTop: 8 }} type="password" autoComplete="new-password" placeholder="New password (8+ characters)" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            <button className="btn" disabled={busy} onClick={() => void change()}><Ei n="save" p /> Save password</button>
          </div>
          <div className="card">
            <div className="h2"><h3><Ic n="shield" /> Two-factor sign-in</h3><span className={on ? "tag g" : "tag r"}>{on ? "ON" : "OFF"}</span></div>
            {on ? (
              <>
                <div className="note">To switch it off, enter your password.</div>
                <input className="tx" type="password" placeholder="Password" value={offPw} onChange={(e) => setOffPw(e.target.value)} />
                <button className="btn sm ghost" style={{ marginTop: 8 }} disabled={busy} onClick={() => void run(() => call("POST", "/account/2fa/disable", { body: { password: offPw } }), "2FA switched off").then((d) => { if (d) setOffPw(""); })}>Switch off 2FA</button>
              </>
            ) : setup ? (
              <>
                <div className="note">Add this key in Google Authenticator (or any authenticator app), then type the 6-digit code.</div>
                <AuthenticatorSetup uri={setup.uri} />
                <div style={{ wordBreak: "break-all", fontSize: 13, margin: "6px 0" }} data-testid="totp-secret">{setup.secret}</div>
                <button className="ib" onClick={() => void navigator.clipboard?.writeText(setup.secret).then(() => toast("Copied", "ok"))}>Copy key</button>
                <input className="tx" style={{ marginTop: 8 }} inputMode="numeric" maxLength={8} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} />
                <button className="btn sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => void run(() => call("POST", "/account/2fa/enable", { body: { code: code.trim() } }), "2FA is on").then((d) => { if (d) { setSetup(null); setCode(""); } })}>Turn on 2FA</button>
              </>
            ) : (
              <button className="btn sm ghost" disabled={busy} onClick={() => void run(() => call<{ secret: string; uri: string }>("POST", "/account/2fa/setup")).then((d) => { if (d) setSetup(d); })}>Set up 2FA</button>
            )}
          </div>
        </>
      ) : null}
    </>
  );
}
