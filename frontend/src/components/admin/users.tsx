import { Ic } from "@/components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState, type ReactNode } from "react";
import { openSecureAccess } from "@/lib/admin-auth.functions";
import { BAN_REASON_MAX, banDraft } from "@/lib/ban";
import { Ei, ListState, Modal, PageHead, Pager, SaveSwitches, Toggle, amountInput, money, newKey, sendTogether, useAction, useAdmin, useAdminQuery, useSettled, useSwitches, when, type Paged } from "./core";
import { UserOrders } from "../order-history";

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
        <button className="btn red sm" disabled={busy} onClick={() => void ban()}><Ic n="ban" /> Ban</button>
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
    <Modal title={<>{bot ? "Bot credit" : "Balance"} · {user.username}</>}>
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
          <b style={{ color: Number(t.delta_cents) < 0 ? "var(--bad)" : "var(--ok)", flex: "none" }}>{Number(t.delta_cents) < 0 ? "−" : "+"}{money(Math.abs(Number(t.delta_cents)))}</b>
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
    <Modal title={<>Account type · {user.username}</>}>
            <div className="row">
        {(["user", "reseller", "pro"] as const).map((tier) => (
          <button key={tier} className={state.tier === tier ? "chip on" : "chip"} disabled={busy} onClick={() => save({ tier })}>{tier === "user" ? "User" : tier === "reseller" ? "Reseller" : "Pro Reseller"}</button>
        ))}
      </div>
      <div className="note" style={{ margin: "8px 0" }}>The account type decides which margin this user pays.</div>
      {user.parent_id ? null : <div className="sw"><span><b>Original price</b><div className="note">{state.atCost ? "Pays the price loaded from the supplier, with no margin" : "Pays the price of their account type"}. A special price you set for a plan is still used. Own-stock products keep their normal price.</div></span><Toggle label="Original price" {...switches.bind("atCost", state.atCost)} /></div>}
      <div className="sw"><b>Add Funds</b><Toggle label="Add Funds" {...switches.bind("canAddFunds", state.canAddFunds)} /></div>
      <div className="sw"><b>Sub-Sellers</b><Toggle label="Sub-Sellers" {...switches.bind("canSubSellers", state.canSubSellers)} /></div>
      {user.parent_id ? null : <div className="sw"><span><b>Sub-seller FamGateway</b><div className="note">{state.subFamgateway ? "FamGateway only" : "PanelPay only"} for this seller's sub-seller payments. Switching erases the other gateway's saved key.</div></span><Toggle label="Sub-seller FamGateway" {...switches.bind("subFamgateway", state.subFamgateway)} /></div>}
      {user.parent_id ? null : <div className="sw"><span><b>Sub-seller own ₹ rate</b><div className="note">{state.subOwnRate ? "This seller sets their own rupees for $1" : "Rate box hidden - your own rupee rate is charged"} for sub-seller payments</div></span><Toggle label="Sub-seller own ₹ rate" {...switches.bind("subOwnRate", state.subOwnRate)} /></div>}
      <div className="sw"><b>API Access</b><Toggle label="API Access" {...switches.bind("apiEnabled", state.apiEnabled)} /></div>
      <SaveSwitches switches={switches} />
    </Modal>
  );
}

type PriceRow = { plan_id: string; product_id: string; product_name: string; label: string; price_cents: string; reseller_price_cents: string | null; pro_price_cents?: string | null; cost_cents?: string | null; custom_price_cents: string | null };
export function PricesModal({ user }: { user: Pick<User, "id" | "username"> }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const prices = useAdminQuery<{ data: PriceRow[] }>(`/users/${user.id}/prices`);
  const [draft, setDraft] = useState<Record<string, string>>({});
  // A choice for the next Save, not a setting: nothing is sent when it is flipped.
  const [silent, setSilent] = useState(false);
  const shown = (row: PriceRow) => draft[row.plan_id] ?? (row.custom_price_cents !== null ? (Number(row.custom_price_cents) / 100).toFixed(2) : "");
  async function save(row: PriceRow) {
    const raw = shown(row).trim();   // what the box shows: pressing Save on an untouched box keeps its price
    const price = raw === "" ? null : amountInput(raw);
    if (raw !== "" && price === null) return toast("Enter a price like 4 or 4.50", "bad");
    if (price !== null && Number(price) * 100 < Number(row.cost_cents ?? 0)) return toast(`This is below your cost of ${money(row.cost_cents)}. You would lose money.`, "bad");
    await run(() => call("PUT", `/users/${user.id}/prices`, { body: { planId: row.plan_id, price, ...(silent ? { silent: true } : {}) } }), price === null ? "Special price removed" : "Special price saved");
  }
  const rows = prices.data?.data ?? [];
  return (
    <Modal title={<>Prices · {user.username}</>}>
      <div className="note" style={{ marginBottom: 8 }}>A special price replaces the normal one for this user. It cannot be below your cost. Empty the box and save to remove it.</div>
      <div className="sw" style={{ marginBottom: 8 }}><span><b>Silent update</b><div className="note">{silent ? "Nobody is told about the prices you save now." : "Only this user is told, as a normal price update."}</div></span><Toggle label="Silent update" on={silent} disabled={busy} onChange={setSilent} /></div>
      {prices.isLoading ? <div className="note">Loading…</div> : null}
      {!prices.isLoading && !rows.length ? <div className="note">No products yet. Add one in Products first.</div> : null}
      {rows.map((row, index) => (
        <div key={row.plan_id}>
          {rows[index - 1]?.product_id !== row.product_id ? <span className="lbl">{row.product_name}</span> : null}
          <div className="row" style={{ marginBottom: 6 }}>
            <div className="note" style={{ flex: 2 }}><b>{row.label}</b> {money(row.price_cents)}{Number(row.cost_cents ?? 0) > 0 ? ` · your cost ${money(row.cost_cents)}` : ""}</div>
            <input className="tx" inputMode="decimal" aria-label={`Special price for ${row.product_name} ${row.label}`} placeholder={row.custom_price_cents !== null ? (Number(row.custom_price_cents) / 100).toFixed(2) : "normal"}
              value={shown(row)} onChange={(e) => setDraft((d) => ({ ...d, [row.plan_id]: e.target.value }))} />
            <button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => void save(row)}><Ic n="save" /> Save</button>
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
    <Modal title={<>Deposit rate · {user.username}</>}>
      <div className="note">How much balance this user gets for every $1 paid. 1 means $1 paid → $1 balance.</div>
      <span className="lbl">Balance per $1 paid</span>
      <input className="tx" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}><Ic n="save" /> Save</button>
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
      <div className="sw"><b>API Access</b><Toggle label="API Access" {...switches.bind("apiEnabled", enabled)} /></div>
      <SaveSwitches switches={switches} />
      <span className="lbl">Calls per minute (empty = default)</span>
      <div className="row"><input className="tx" inputMode="numeric" placeholder="default" value={limit} onChange={(e) => setLimit(e.target.value)} /><button className="ib g" style={{ flex: "none" }} disabled={busy} onClick={() => void saveLimit()}><Ic n="save" /> Save</button></div>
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
      <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => void create()}><Ic n="spark" /> Generate token</button>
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
      <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => void save()}><Ic n="save" /> Save password</button>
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
        <div className="sw" key={sub.id}><b>{sub.username}{sub.status === "banned" ? " (banned)" : ""}</b><span>{money(sub.balance_cents)}</span></div>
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
  return <button className="ib" disabled={busy} onClick={() => void enter()}>{busy ? "Opening…" : "Secure Access"}</button>;
}

const TIER = { user: "User", reseller: "Reseller", pro: "Pro Reseller" } as const;
function UserCard({ user }: { user: User }) {
  const { call, openModal, role } = useAdmin();
  const { run } = useAction();
  const [more, setMore] = useState(false);
  const banned = user.status === "banned";
  const can = [user.can_add_funds ? "Add funds" : "", user.can_sub_sellers ? "Sub-sellers" : "", user.api_enabled ? "API" : ""].filter(Boolean).join(", ");
  return (
    <div className="sub" data-testid={`user-${user.username}`}>
      <div className="h">
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{user.username}</span>
        <span className={user.tier === "user" ? "tag" : "tag p"}>{TIER[user.tier]}</span>
        {user.at_cost ? <span className="tag p">Original price</span> : null}
        {user.parent_id ? <span className="tag">Sub-seller</span> : null}
        {banned ? <span className="tag r">Banned</span> : null}
        <b className="user-money">{money(user.balance_cents)}</b>
      </div>
      {banned && user.ban_reason ? <div className="note bad" style={{ overflowWrap: "anywhere" }}>Ban reason: {user.ban_reason}</div> : null}
      <div className="st">
        <span>Deposited {money(user.deposited_cents)}</span>
        {Number(user.bot_credit_cents ?? 0) > 0 ? <span>Bot credit {money(user.bot_credit_cents)}</span> : null}
        {user.deposit_rate_bp === 10000 ? null : <span>$1 paid adds ${rate(user.deposit_rate_bp)}</span>}
        {user.parent_username ? <span>Seller: <b>{user.parent_username}</b></span> : null}
        {Number(user.sub_count) > 0 ? <span>{user.sub_count} sub-seller{Number(user.sub_count) === 1 ? "" : "s"}</span> : null}
      </div>
      <div className="acts">
        <button className="ib g" onClick={() => openModal(<BalanceModal user={user} />)}>Balance</button>
        <button className="ib" onClick={() => openModal(<AccessModal user={user} />)}>Account type</button>
        <button className="ib" onClick={() => openModal(<PricesModal user={user} />)}>Prices</button>
        {role === "admin" ? <button className="ib" onClick={() => openModal(<UserOrders user={user} />)}>Orders</button> : null}
        <button className="ib" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Less" : "More"}</button>
      </div>
      {more ? <>
        <div className="note" style={{ margin: "12px 0 8px" }}>{can ? `Can use: ${can}` : "Add funds, sub-sellers and API are off"}</div>
        <div className="acts">
          {role === "admin" ? <SecureAccessButton user={user} /> : null}
          {user.bot_credit_cents !== undefined ? <button className="ib" onClick={() => openModal(<BalanceModal user={user} bot />)}>Bot credit</button> : null}
          {Number(user.sub_count) > 0 ? <button className="ib" onClick={() => openModal(<SubsModal user={user} />)}>Sub-sellers</button> : null}
          <button className="ib" onClick={() => openModal(<VisibilityModal user={user} />)}>Hide products</button>
          <button className="ib" onClick={() => openModal(<DepositRateModal user={user} />)}>Deposit rate</button>
          <button className="ib" onClick={() => openModal(<ApiModal user={user} />)}>API</button>
          <button className="ib" onClick={() => openModal(<PasswordModal min={6} title={<>Password · {user.username}</>} onSave={(password) => run(() => call("POST", `/users/${user.id}/password`, { body: { password } }), "Password changed. Old API tokens stopped.")} />)}>Password</button>
          <button className="ib r" onClick={() => openModal(banned
            ? <Confirm title="Unban user" yes="Unban" text={<>Let <b>{user.username}</b> use the shop again?</>}
                onYes={() => run(() => call("PATCH", `/users/${user.id}`, { body: { status: "active" } }), "User unbanned")} />
            : <BanModal user={user} />)}>{banned ? "Unban" : "Ban"}</button>
          <button className="ib r" aria-label={`Delete ${user.username}`} onClick={() => openModal(<Confirm title="Delete user" yes="Delete" danger text={<>Delete <b>{user.username}</b> forever? Users with a balance, sales or payments cannot be deleted. Ban them instead.</>}
            onYes={() => run(() => call("DELETE", `/users/${user.id}`), "User deleted")} />)}><Ic n="trash" /> Delete</button>
        </div>
      </> : null}
    </div>
  );
}

export function UsersPage() {
  const { call, toast, connected } = useAdmin();
  const { run, busy } = useAction();
  const [form, setForm] = useState({ username: "", password: "", balance: "" });
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [page, setPage] = useState(1);
  const term = useSettled(search.trim());
  const users = useAdminQuery<Paged<User>>("/users", { q: term, page: String(page), limit: "20" }, true, true);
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
      <details className="card" open={creating} onToggle={(e) => setCreating(e.currentTarget.open)}>
        <summary><b>Create user</b></summary>
        <div className="row" style={{ marginTop: 12 }}>
          <input className="tx" placeholder="Username" autoCapitalize="off" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input className="tx" placeholder="Password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <input className="tx" type="number" min="0" step="any" inputMode="decimal" placeholder="Starting balance ($) - optional" value={form.balance} onChange={(e) => setForm({ ...form, balance: e.target.value })} />
        </div>
        <div className="note" style={{ marginTop: 8 }}>New users can add funds, have sub-sellers and use the API. Change that under Account type.</div>
        <button className="btn" disabled={busy || !connected} onClick={() => void create()}><Ei n="plus" p /> Create user</button>
      </details>
      <div className="inp" style={{ marginBottom: 12 }}><input aria-label="Search users" placeholder="Search users" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
      <ListState query={users} empty={!rows.length} icon="users" emptyTitle={search.trim() ? "No users found" : "No users yet"} emptyText={search.trim() ? "Try another name." : <button className="btn sm" style={{ margin: "12px auto 0" }} onClick={() => setCreating(true)}><Ic n="user-plus" /> Create user</button>} />
      {rows.map((user) => <UserCard key={user.id} user={user} />)}
      <Pager page={page} total={users.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}
