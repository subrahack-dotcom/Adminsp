import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState, type ReactNode } from "react";
import { openSecureAccess } from "@/lib/admin-auth.functions";
import { BAN_REASON_MAX, banDraft } from "@/lib/ban";
import { Ei, ListState, Modal, PageHead, Pager, SaveSwitches, Toggle, amountInput, money, newKey, sendTogether, useAction, useAdmin, useAdminQuery, useSwitches, when, type Paged } from "./core";

export type User = {
  id: string; username: string; status: "active" | "banned"; ban_reason?: string | null; balance_cents: string; bot_credit_cents?: string; parent_id: string | null; parent_username: string | null;
  tier: "user" | "reseller" | "pro"; can_add_funds: boolean; can_sub_sellers: boolean; sub_famgateway?: boolean; sub_own_rate?: boolean; api_enabled: boolean; api_rate_limit: number | null;
  deposit_rate_bp: number; at_cost?: boolean; sub_count: string; deposited_cents: string; created_at: string;
};
const rate = (bp: number) => String(Number((bp / 10000).toFixed(4)));

/** Ban with a reason: the user reads the reason on the sign-in page after entering the right password. */
function BanModal({ user }: { user: User }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const [reason, setReason] = useState("");
  async function ban() {
    const draft = banDraft(reason);
    if (!draft.ok) return toast(draft.error, "bad");
    if (await run(async () => { await call("PATCH", `/users/${user.id}`, { body: { status: "banned", banReason: draft.reason } }); return true; }, "User banned")) closeModal();
  }
  return (
    <Modal title="Ban user">
      <div className="note" style={{ fontSize: 13, marginBottom: 10 }}><b>{user.username}</b> will not be able to sign in, buy keys or use the API. Their balance and history are kept.</div>
      <textarea className="tx" aria-label="Ban reason" style={{ height: 80, padding: "10px 12px" }} maxLength={BAN_REASON_MAX} placeholder="Reason (the user sees this on the sign-in page)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn ghost sm" onClick={closeModal}>Cancel</button>
        <button className="btn red sm" disabled={busy} onClick={() => void ban()}>Ban</button>
      </div>
    </Modal>
  );
}

export function Confirm({ title, text, yes, danger, onYes }: { title: string; text: ReactNode; yes: string; danger?: boolean; onYes: () => Promise<unknown> }) {
  const { closeModal } = useAdmin();
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title}>
      <div className="note" style={{ fontSize: 13, marginBottom: 12 }}>{text}</div>
      <div className="row">
        <button className="btn ghost sm" onClick={closeModal}>Cancel</button>
        <button className={danger ? "btn red sm" : "btn sm"} disabled={busy} onClick={async () => { setBusy(true); await onYes(); setBusy(false); closeModal(); }}>{yes}</button>
      </div>
    </Modal>
  );
}

/** Wallet balance, or (bot) the separate bot credit that only the admin gives and that only buys bot hosting. */
function BalanceModal({ user, bot = false }: { user: User; bot?: boolean }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  // One key per change: pressing again after a slow or failed answer can never add the money twice.
  const key = useRef({ change: "", id: newKey() });
  const live = useAdminQuery<User>(`/users/${user.id}`);
  const history = useAdminQuery<Paged<{ id: string; delta_cents: string; balance_after_cents: string; note: string; created_at: string }>>(bot ? `/users/${user.id}/bot-credit` : `/users/${user.id}/transactions`, { limit: "5" });
  const what = bot ? "bot credit" : "balance";
  const now = bot ? live.data?.bot_credit_cents ?? user.bot_credit_cents ?? "0" : live.data?.balance_cents ?? user.balance_cents;
  async function change(direction: "credit" | "debit") {
    const value = amountInput(amount);
    if (!value || Number(value) <= 0) return toast("Enter an amount like 10 or 10.50", "bad");
    const change = `${direction}:${value}`;
    if (key.current.change !== change) key.current = { change, id: newKey() };   // a different amount is a different change
    const done = await run(() => call("POST", `/users/${user.id}/${bot ? "bot-credit" : "balance"}`, { body: { amount: value, direction, note: note.trim() || (bot ? (direction === "credit" ? "Bot credit given by admin" : "Bot credit removed by admin") : direction === "credit" ? "Balance added by admin" : "Balance removed by admin"), idempotencyKey: key.current.id } }),
      direction === "credit" ? `Added $${value} ${what} to ${user.username}` : `Removed $${value} ${what} from ${user.username}`);
    if (done) { setAmount(""); key.current = { change: "", id: newKey() }; }
  }
  return (
    <Modal title={<>{bot ? "🤖 Bot credit" : "Balance"} · {user.username}</>}>
      {bot ? <div className="note" style={{ marginBottom: 8 }}>Bot credit is separate from the wallet. Only you can give it, and it can only pay for bot hosting (a new bot or a renewal).</div> : null}
      <div className="note">Current {what}</div>
      <b style={{ fontSize: 20 }}>{money(now)}</b>
      <span className="lbl">Amount ($)</span>
      <input className="tx" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <span className="lbl">Note (optional)</span>
      <input className="tx" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn sm" disabled={busy} onClick={() => void change("credit")}>+ Add</button>
        <button className="btn red sm" disabled={busy} onClick={() => void change("debit")}>− Deduct</button>
      </div>
      <span className="lbl">Recent changes</span>
      {history.data?.data.length ? history.data.data.map((t) => (
        <div className="sw" key={t.id}>
          <span className="note" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{when(t.created_at)} · {t.note}</span>
          <b style={{ color: Number(t.delta_cents) < 0 ? "#fca5a5" : "#4ade80", flex: "none" }}>{Number(t.delta_cents) < 0 ? "−" : "+"}{money(Math.abs(Number(t.delta_cents)))}</b>
        </div>
      )) : <div className="note">{history.isLoading ? "Loading…" : `No ${what} changes yet.`}</div>}
    </Modal>
  );
}

const SWITCH_KEYS = ["atCost", "canAddFunds", "canSubSellers", "subFamgateway", "subOwnRate", "apiEnabled"];
function AccessModal({ user }: { user: User }) {
  const { call } = useAdmin();
  const { run, busy } = useAction();
  const [state, setState] = useState({ tier: user.tier, canAddFunds: user.can_add_funds, canSubSellers: user.can_sub_sellers, apiEnabled: user.api_enabled, subFamgateway: Boolean(user.sub_famgateway), subOwnRate: Boolean(user.sub_own_rate), atCost: Boolean(user.at_cost) });
  const save = (patch: Partial<typeof state>) => { setState((s) => ({ ...s, ...patch })); void run(() => call("PATCH", `/users/${user.id}`, { body: patch }), "Saved"); };
  // All changed switches of this user go to the server as one change.
  const switches = useSwitches(async (changes) => {
    const patch = Object.fromEntries(changes.filter(([key]) => SWITCH_KEYS.includes(key)));
    await call("PATCH", `/users/${user.id}`, { body: patch });
    setState((s) => ({ ...s, ...patch }));
  });
  return (
    <Modal title={<>Access · {user.username}</>}>
      <span className="lbl" style={{ marginTop: 0 }}>Account type</span>
      <div className="row">
        {(["user", "reseller", "pro"] as const).map((tier) => (
          <button key={tier} className={state.tier === tier ? "chip on" : "chip"} disabled={busy} onClick={() => save({ tier })}>{tier === "user" ? "User" : tier === "reseller" ? "Reseller" : "👑 Pro"}</button>
        ))}
      </div>
      <div className="note" style={{ margin: "8px 0" }}>Resellers and Pro Resellers pay the 👑 price of a plan when it has one.</div>
      {user.parent_id ? null : <div className="sw"><span><b style={{ fontSize: 13 }}>Original price</b><div className="note">{state.atCost ? "Pays the price loaded from the supplier, with no margin" : "Pays the price of their account type"}. A special price you set for a plan is still used. Own-stock products keep their normal price.</div></span><Toggle label="Original price" {...switches.bind("atCost", state.atCost)} /></div>}
      <div className="sw"><b style={{ fontSize: 13 }}>Add Funds</b><Toggle label="Add Funds" {...switches.bind("canAddFunds", state.canAddFunds)} /></div>
      <div className="sw"><b style={{ fontSize: 13 }}>Sub-Sellers</b><Toggle label="Sub-Sellers" {...switches.bind("canSubSellers", state.canSubSellers)} /></div>
      {user.parent_id ? null : <div className="sw"><span><b style={{ fontSize: 13 }}>Sub-seller FamGateway</b><div className="note">{state.subFamgateway ? "FamGateway only" : "PanelPay only"} for this seller's sub-seller payments. Switching erases the other gateway's saved key.</div></span><Toggle label="Sub-seller FamGateway" {...switches.bind("subFamgateway", state.subFamgateway)} /></div>}
      {user.parent_id ? null : <div className="sw"><span><b style={{ fontSize: 13 }}>Sub-seller own ₹ rate</b><div className="note">{state.subOwnRate ? "This seller sets their own rupees for $1" : "Rate box hidden - your own rupee rate is charged"} for sub-seller payments</div></span><Toggle label="Sub-seller own ₹ rate" {...switches.bind("subOwnRate", state.subOwnRate)} /></div>}
      <div className="sw"><b style={{ fontSize: 13 }}>API Access</b><Toggle label="API Access" {...switches.bind("apiEnabled", state.apiEnabled)} /></div>
      <SaveSwitches switches={switches} />
    </Modal>
  );
}

type PriceRow = { plan_id: string; product_id: string; product_name: string; label: string; price_cents: string; reseller_price_cents: string | null; pro_price_cents?: string | null; custom_price_cents: string | null };
export function PricesModal({ user }: { user: Pick<User, "id" | "username"> }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const prices = useAdminQuery<{ data: PriceRow[] }>(`/users/${user.id}/prices`);
  const [draft, setDraft] = useState<Record<string, string>>({});
  // A choice for the next Save, not a setting: nothing is sent when it is flipped.
  const [silent, setSilent] = useState(false);
  async function save(row: PriceRow) {
    const raw = (draft[row.plan_id] ?? "").trim();
    const price = raw === "" ? null : amountInput(raw);
    if (raw !== "" && price === null) return toast("Enter a price like 4 or 4.50", "bad");
    await run(() => call("PUT", `/users/${user.id}/prices`, { body: { planId: row.plan_id, price, ...(silent ? { silent: true } : {}) } }), price === null ? "Special price removed" : "Special price saved");
  }
  const rows = prices.data?.data ?? [];
  return (
    <Modal title={<>Prices · {user.username}</>}>
      <div className="note" style={{ marginBottom: 8 }}>Set a special price for this user. It is used on every account type, also while Original price is on. Leave a box empty and save to go back to the normal price.</div>
      <div className="sw" style={{ marginBottom: 8 }}><span><b style={{ fontSize: 13 }}>Silent update (Do not send notification)</b><div className="note">{silent ? "Nobody is told about the prices you save now." : "Only this user is told, as a normal price update."}</div></span><Toggle label="Silent update (Do not send notification)" on={silent} disabled={busy} onChange={setSilent} /></div>
      {prices.isLoading ? <div className="note">Loading…</div> : null}
      {!prices.isLoading && !rows.length ? <div className="note">No products yet. Add one in Products first.</div> : null}
      {rows.map((row, index) => (
        <div key={row.plan_id}>
          {rows[index - 1]?.product_id !== row.product_id ? <span className="lbl">{row.product_name}</span> : null}
          <div className="row" style={{ marginBottom: 6 }}>
            <div className="note" style={{ flex: 2 }}>{row.label} · {money(row.price_cents)}{row.reseller_price_cents !== null ? ` · 👑${money(row.reseller_price_cents)}` : ""}{row.pro_price_cents != null ? ` · ⭐${money(row.pro_price_cents)}` : ""}</div>
            <input className="tx" inputMode="decimal" aria-label={`Special price for ${row.product_name} ${row.label}`} placeholder={row.custom_price_cents !== null ? (Number(row.custom_price_cents) / 100).toFixed(2) : "normal"}
              value={draft[row.plan_id] ?? (row.custom_price_cents !== null ? (Number(row.custom_price_cents) / 100).toFixed(2) : "")} onChange={(e) => setDraft((d) => ({ ...d, [row.plan_id]: e.target.value }))} />
            <button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => void save(row)}>Save</button>
          </div>
        </div>
      ))}
    </Modal>
  );
}

function VisibilityModal({ user }: { user: User }) {
  const { call } = useAdmin();
  // Keys are product ids; each product is its own row on the server, so they are sent together.
  const switches = useSwitches((changes) => sendTogether(changes.map(([productId, visible]) => () => call("PUT", `/users/${user.id}/visibility`, { body: { productId, hidden: !visible } }))));
  const list = useAdminQuery<{ data: { id: string; name: string; active: boolean; hidden: boolean }[] }>(`/users/${user.id}/visibility`);
  const rows = list.data?.data ?? [];
  return (
    <Modal title={<>Products · {user.username}</>}>
      <div className="note" style={{ marginBottom: 8 }}>Switch a product OFF to hide it from this user.</div>
      {list.isLoading ? <div className="note">Loading…</div> : null}
      {!list.isLoading && !rows.length ? <div className="note">No products yet.</div> : null}
      {rows.map((row) => (
        <div className="sw" key={row.id}>
          <b style={{ fontSize: 13, minWidth: 0, overflowWrap: "anywhere" }}>{row.name}{row.active ? "" : " (disabled)"}</b>
          <Toggle label={`Show ${row.name}`} {...switches.bind(row.id, !row.hidden)} />
        </div>
      ))}
      <SaveSwitches switches={switches} />
    </Modal>
  );
}

function DepositRateModal({ user }: { user: User }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const [value, setValue] = useState(rate(user.deposit_rate_bp));
  async function save() {
    if (!/^\d{1,2}(\.\d{1,4})?$/.test(value.trim()) || Number(value) <= 0) return toast("Enter a number like 1 or 1.25", "bad");
    if (await run(() => call("PATCH", `/users/${user.id}`, { body: { depositRate: value.trim() } }), "Deposit rate saved")) closeModal();
  }
  return (
    <Modal title={<>💱 Deposit Rate · {user.username}</>}>
      <div className="note">How much balance this user gets for every $1 paid. 1 means $1 paid → $1 balance.</div>
      <span className="lbl">Balance per $1 paid</span>
      <input className="tx" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}>SAVE</button>
    </Modal>
  );
}

type Token = { id: string; name: string; prefix: string; expires_at: string; revoked_at: string | null; created_at: string };
export function ApiModal({ user }: { user: Pick<User, "id" | "username" | "api_enabled" | "api_rate_limit"> }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [enabled, setEnabled] = useState(user.api_enabled);
  const switches = useSwitches(async (changes) => {
    for (const [, on] of changes) { await call("PATCH", `/users/${user.id}`, { body: { apiEnabled: on } }); setEnabled(on); }
  });
  const [limit, setLimit] = useState(user.api_rate_limit === null ? "" : String(user.api_rate_limit));
  const [fresh, setFresh] = useState<string | null>(null);
  const tokens = useAdminQuery<Paged<Token>>("/keys", { userId: user.id, limit: "20" });
  async function saveLimit() {
    const value = limit.trim();
    if (value !== "" && (!/^\d{1,4}$/.test(value) || Number(value) < 1 || Number(value) > 6000)) return toast("Enter calls per minute between 1 and 6000", "bad");
    await run(() => call("PATCH", `/users/${user.id}`, { body: { apiRateLimit: value === "" ? null : Number(value) } }), "Limit saved");
  }
  async function create() {
    const made = await run(() => call<{ token: string }>("POST", "/keys", { body: { userId: user.id, name: "API token" } }));
    if (made) setFresh(made.token);
  }
  const active = (tokens.data?.data ?? []).filter((t) => !t.revoked_at && new Date(t.expires_at) > new Date());
  return (
    <Modal title={<>API · {user.username}</>}>
      <div className="sw"><b style={{ fontSize: 13 }}>API Access</b><Toggle label="API Access" {...switches.bind("apiEnabled", enabled)} /></div>
      <SaveSwitches switches={switches} />
      <span className="lbl">Calls per minute (empty = default)</span>
      <div className="row"><input className="tx" inputMode="numeric" placeholder="default" value={limit} onChange={(e) => setLimit(e.target.value)} /><button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => void saveLimit()}>Save</button></div>
      <span className="lbl">API tokens</span>
      {fresh ? (
        <div className="card" style={{ margin: "0 0 8px", padding: 10 }}>
          <div className="note">Copy this token now. It is shown only once.</div>
          <div style={{ wordBreak: "break-all", fontSize: 12, margin: "6px 0" }} data-testid="new-token">{fresh}</div>
          <button className="ib" onClick={() => void navigator.clipboard?.writeText(fresh).then(() => toast("Copied", "ok"))}>Copy</button>
        </div>
      ) : null}
      {active.map((t) => (
        <div className="sw" key={t.id}>
          <span className="note" style={{ minWidth: 0 }}>{t.prefix}… · until {when(t.expires_at).split(" ")[0]}</span>
          <button className="ib r" style={{ flex: "none" }} disabled={busy} onClick={() => void run(() => call("DELETE", `/keys/${t.id}`), "Token revoked")}>Revoke</button>
        </div>
      ))}
      {!active.length && !tokens.isLoading ? <div className="note">No active tokens.</div> : null}
      <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => void create()}>Generate token</button>
    </Modal>
  );
}

function PasswordModal({ title, onSave, min }: { title: ReactNode; onSave: (password: string) => Promise<unknown>; min: number }) {
  const { toast, closeModal } = useAdmin();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (value.length < min) return toast(`Password needs at least ${min} characters`, "bad");
    setBusy(true);
    const done = await onSave(value);
    setBusy(false);
    if (done) closeModal();
  }
  return (
    <Modal title={title}>
      <span className="lbl" style={{ marginTop: 0 }}>New password</span>
      <input className="tx" type="password" autoComplete="new-password" placeholder={`At least ${min} characters`} value={value} onChange={(e) => setValue(e.target.value)} />
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}>SAVE PASSWORD</button>
    </Modal>
  );
}
export { PasswordModal };

function SubsModal({ user }: { user: User }) {
  const subs = useAdminQuery<Paged<User>>("/users", { parent: user.id, limit: "100" });
  return (
    <Modal title={<>Sub-sellers · {user.username}</>}>
      {subs.isLoading ? <div className="note">Loading…</div> : null}
      {(subs.data?.data ?? []).map((sub) => (
        <div className="sw" key={sub.id}><b style={{ fontSize: 13 }}>{sub.username}{sub.status === "banned" ? " (banned)" : ""}</b><span>{money(sub.balance_cents)}</span></div>
      ))}
      {subs.data && !subs.data.data.length ? <div className="note">No sub-sellers.</div> : null}
    </Modal>
  );
}

/** Secure Access: the main admin opens this account's dashboard without its password; the server makes a one-time, short-lived session for it. */
function SecureAccessButton({ user }: { user: User }) {
  const { toast } = useAdmin();
  const open = useServerFn(openSecureAccess);
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function enter() {
    setBusy(true);
    try {
      const result = await open({ data: { userId: user.id } });
      if (!result.ok) return toast(result.error, "bad");
      // The session now belongs to that account: nothing read as the admin may stay on screen.
      await queryClient.cancelQueries();
      queryClient.clear();
      await router.invalidate();
    } catch {
      toast("The account could not be opened. Try again.", "bad");
    } finally { setBusy(false); }
  }
  return <button className="ib g" disabled={busy} onClick={() => void enter()}>🔐 {busy ? "Opening…" : "Secure Access"}</button>;
}

const flag = (on: boolean, label: string) => <span><Ei n={on ? "check" : "cross"} /> {label}</span>;
function UserCard({ user }: { user: User }) {
  const { call, openModal, role } = useAdmin();
  const { run } = useAction();
  const banned = user.status === "banned";
  return (
    <div className="sub" data-testid={`user-${user.username}`}>
      <div className="h">
        <Ei n="user" /> {user.username}{" "}
        {user.tier === "pro" ? <span className="tag g">👑 PRO RESELLER</span> : user.tier === "reseller" ? <span className="tag g">RESELLER</span> : null}
        {user.at_cost ? <span className="tag g">ORIGINAL PRICE</span> : null}
        {user.parent_id ? <span className="tag p">SUB</span> : null}
        {banned ? <span className="tag r">BANNED</span> : null}
      </div>
      {banned && user.ban_reason ? <div className="st"><span style={{ overflowWrap: "anywhere" }}>🚫 Ban reason: <b>{user.ban_reason}</b></span></div> : null}
      {Number(user.sub_count) > 0 ? (
        <div className="st"><span><Ei n="users" /> {user.sub_count} sub-seller{Number(user.sub_count) === 1 ? "" : "s"}</span>
          <button className="ib" style={{ height: 30, flex: "none", padding: "0 10px" }} onClick={() => openModal(<SubsModal user={user} />)}>View</button></div>
      ) : null}
      {user.parent_username ? <div className="st"><span>🔗 Sub-seller of <b>{user.parent_username}</b></span></div> : null}
      <div className="st"><span>💱 Deposit rate: every $1 paid → <b>${rate(user.deposit_rate_bp)}</b> balance</span></div>
      <div className="st"><span><Ei n="wallet" /> {money(user.balance_cents)}</span><span><Ei n="bank" /> deposited {money(user.deposited_cents)}</span></div>
      {user.bot_credit_cents !== undefined ? <div className="st"><span>🤖 Bot credit: <b>{money(user.bot_credit_cents)}</b></span></div> : null}
      <div className="st">{flag(user.can_add_funds, "Add Funds")}{flag(user.can_sub_sellers, "Sub-Sellers")}{flag(user.api_enabled, "API")}</div>
      <div className="acts">
        <button className="ib g" onClick={() => openModal(<BalanceModal user={user} />)}><Ei n="coins" /> Balance</button>
        {user.bot_credit_cents !== undefined ? <button className="ib g" onClick={() => openModal(<BalanceModal user={user} bot />)}>🤖 Bot Credit</button> : null}
        {role === "admin" ? <SecureAccessButton user={user} /> : null}
        <button className="ib" onClick={() => openModal(<AccessModal user={user} />)}><Ei n="gear" /> Access</button>
        <button className="ib" onClick={() => openModal(<PricesModal user={user} />)}><Ei n="price" /> Prices</button>
        <button className="ib" onClick={() => openModal(<VisibilityModal user={user} />)}><Ei n="box" /> Products</button>
        <button className="ib" onClick={() => openModal(<DepositRateModal user={user} />)}>💱 Deposit Rate</button>
        <button className="ib" onClick={() => openModal(<ApiModal user={user} />)}><Ei n="api" /> API</button>
        <button className="ib o" onClick={() => openModal(<PasswordModal min={6} title={<>Password · {user.username}</>} onSave={(password) => run(() => call("POST", `/users/${user.id}/password`, { body: { password } }), "Password changed")} />)}><Ei n="key" /> Password</button>
        <button className="ib r" onClick={() => openModal(banned
          ? <Confirm title="Unban user" yes="Unban" text={<>Let <b>{user.username}</b> use the shop again?</>}
              onYes={() => run(() => call("PATCH", `/users/${user.id}`, { body: { status: "active" } }), "User unbanned")} />
          : <BanModal user={user} />)}>{banned ? "✅ Unban" : "🚫 Ban"}</button>
        <button className="ib r" aria-label={`Delete ${user.username}`} onClick={() => openModal(<Confirm title="Delete user" yes="Delete" danger text={<>Delete <b>{user.username}</b> forever? Users with a balance, sales or payments cannot be deleted — ban them instead.</>}
          onYes={() => run(() => call("DELETE", `/users/${user.id}`), "User deleted")} />)}><Ei n="trash" /></button>
      </div>
    </div>
  );
}

export function UsersPage() {
  const { call, toast, connected } = useAdmin();
  const { run, busy } = useAction();
  const [form, setForm] = useState({ username: "", password: "", balance: "" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const users = useAdminQuery<Paged<User>>("/users", { q: search.trim(), page: String(page), limit: "20" });
  async function create() {
    const username = form.username.trim();
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(username)) return toast("Username: 3 or more letters, numbers, _ or -", "bad");
    if (form.password.length < 6) return toast("Password needs at least 6 characters", "bad");
    const start = form.balance.trim() === "" ? undefined : amountInput(form.balance);
    if (start === null) return toast("Starting balance must be a number like 10 or 10.50", "bad");
    const made = await run(() => call("POST", "/users", { body: { username, password: form.password, ...(start && Number(start) > 0 ? { startingBalance: start } : {}) } }), `User ${username} created`);
    if (made) setForm({ username: "", password: "", balance: "" });
  }
  const rows = users.data?.data ?? [];
  return (
    <>
      <PageHead page="a-users" />
      <div className="card">
        <h3><Ei n="plus" /> Create user</h3>
        <div className="row">
          <input className="tx" placeholder="Username" autoCapitalize="off" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input className="tx" placeholder="Password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <input className="tx" type="number" min="0" step="any" inputMode="decimal" placeholder="Starting balance ($) - optional" value={form.balance} onChange={(e) => setForm({ ...form, balance: e.target.value })} />
        </div>
        <div className="note" style={{ marginTop: 8 }}>Users you create here get <b>Add Funds, Sub-Sellers and API Access all ON</b>. You can turn any of them off from the <Ei n="gear" /> Access button.</div>
        <button className="btn" disabled={busy || !connected} onClick={() => void create()}><Ei n="plus" p /> CREATE USER</button>
      </div>
      <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search users…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
      <ListState query={users} empty={!rows.length} icon="users" emptyTitle={search.trim() ? "No users found" : "No users yet"} emptyText={search.trim() ? "Try another name." : "Create your first user above."} />
      {rows.map((user) => <UserCard key={user.id} user={user} />)}
      <Pager page={page} total={users.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}
