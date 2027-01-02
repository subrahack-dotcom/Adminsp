import { Ic } from "@/components/icon";
import { Ban, Check, CircleDollarSign, KeyRound, Lock, Plus, RectangleHorizontal, Settings, Trash2, TrendingUp, User, Wallet, type LucideIcon } from "lucide-react";
import { BAN_REASON_MAX, banDraft } from "@/lib/ban";
import { useEffect, useState, type ReactNode } from "react";
import { ListState, Pager, SaveSwitches, Toggle, amountInput, money, useAction, useAdmin, useAdminQuery, useSwitches, type Paged } from "@/components/admin/core";
import { takeBackLimit } from "@/lib/sub-payment";
import { PRESET_NAME_MAX, changedFromPreset, fillPrices, lowPlans, lowWarning, matchesPlan, presetName, presetPrices, shareCode, type Preset, type SavedPrice } from "@/lib/price-presets";
import { UserPageHead } from "./user-portal-shared";
import { SubPaymentCard } from "./user-sub-funds";
import { SubMarginCard } from "./user-sub-margin";
import { SubProductsCard } from "./user-sub-products";

export type SubSeller = {
  id: string; username: string; status: string; ban_reason?: string | null; balance_cents: string; locked_start_cents?: string;
  api_enabled?: boolean; can_add_funds?: boolean; use_parent_price?: boolean; keys?: number; spent_cents?: string; special_prices?: number;
};
export type SubSellerList = Paged<SubSeller> & { max?: number; bonus_cents?: string; sub_keys?: number };
export type PriceRow = { plan_id: string; product: string; label: string; own_cents: number; price_cents: number | null };
type Owner = { balance_cents: string; can_sub_sellers: boolean; parent_id: string | null; settings: { subSellerStartBalance?: number } };
export const SUB_SELLER_LIMIT = 50;

const I = ({ icon: Icon, plain }: { icon: LucideIcon; plain?: boolean }) => <span className={plain ? "ei p" : "ei"}><Icon aria-hidden="true" /></span>;
/** "0.3" for 30 cents: the shortest way to write a price in an input. */
export const shortPrice = (cents: number) => String(cents / 100);
/** Which price a sub-seller is charged, in the seller's words. */
export function pricingLabel(sub: Pick<SubSeller, "use_parent_price" | "special_prices">) {
  if (sub.use_parent_price) return "Your price";
  return sub.special_prices ? "Special price" : "Default price";
}
/** Rows whose price changed, as the server expects them; null when a price is invalid or below the seller's own price. */
export function changedPrices(rows: PriceRow[], typed: Record<string, string>): { planId: string; price: string | null }[] | string {
  const out: { planId: string; price: string | null }[] = [];
  for (const row of rows) {
    const text = (typed[row.plan_id] ?? "").trim();
    const before = row.price_cents === null ? "" : shortPrice(row.price_cents);
    if (text === before) continue;
    if (!text) { out.push({ planId: row.plan_id, price: null }); continue; }
    const price = amountInput(text);
    if (!price) return `${row.product} ${row.label}: enter a price like 1.50`;
    if (Math.round(Number(price) * 100) < row.own_cents) return `${row.product} ${row.label}: not lower than your price ${money(row.own_cents)}`;
    out.push({ planId: row.plan_id, price });
  }
  return out;
}

/** One list of plans with a price box each; used for the default prices and for one sub-seller's special prices. */
export function PricesModal({ title, intro, path, others = [] }: { title: string; intro: string; path: string; others?: Pick<SubSeller, "id" | "username">[] }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const prices = useAdminQuery<{ data: PriceRow[] }>(path);
  const presets = useAdminQuery<{ data: Preset[] }>("/sub-sellers/presets");
  const rows = prices.data?.data;
  const [typed, setTyped] = useState<Record<string, string> | null>(null);
  const [picked, setPicked] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  // The preset whose prices are in the boxes now, with exactly what it filled in.
  const [used, setUsed] = useState<{ name: string; filled: Record<string, string> } | null>(null);
  // Set by a blocked SAVE ALL: from then on every price below the seller's own is marked, and the mark goes as it is raised.
  const [blocked, setBlocked] = useState(false);
  // After a save: offer to store the adjusted prices in the preset they came from.
  const [ask, setAsk] = useState<{ name: string; prices: { planId: string; price: string }[] } | null>(null);
  const saved = presets.data?.data ?? [];
  const low = new Set(blocked && rows && typed ? lowPlans(rows, typed) : []);
  /** Puts saved prices into the boxes at once; nothing is checked or changed for anyone until SAVE ALL. */
  async function fill(load: () => Promise<SavedPrice[]>, from: string, preset: string | null) {
    if (!rows) return;
    setLoading(true);
    try {
      const next = fillPrices(rows, await load());
      if (!next.filled) return toast(`${from} has no prices for these plans`, "bad");
      setTyped(next.typed); setBlocked(false); setSearch("");
      setUsed(preset ? { name: preset, filled: next.typed } : null);
      toast(`${from} filled in. Press SAVE ALL to use it`, "ok");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Something went wrong", "bad");
    } finally { setLoading(false); }
  }
  function applyPreset(id: string) {
    setPicked(id);
    const preset = saved.find((item) => item.id === id);
    if (preset) void fill(async () => (await call<{ prices: SavedPrice[] }>("GET", `/sub-sellers/presets/${id}`)).prices, `Preset “${preset.name}”`, preset.name);
  }
  function copyFrom(id: string) {
    const sub = others.find((item) => item.id === id);
    if (sub) void fill(async () => (await call<{ data: PriceRow[] }>("GET", `/sub-sellers/${id}/prices`)).data, sub.username, null);
  }
  async function savePreset() {
    if (!rows || !typed) return;
    const named = presetName(name);
    if (!named.ok) return toast(named.error, "bad");
    const list = presetPrices(rows, typed);
    if (typeof list === "string") return toast(list, "bad");
    const done = await run(() => call<Preset>("POST", "/sub-sellers/presets", { body: { name: named.name, prices: list } }), `Preset “${named.name}” saved`);
    if (done) { setName(""); setPicked(done.id); setUsed({ name: named.name, filled: typed }); }
  }
  // Every preset has a code: pasted under "Preset code" by any seller, it adds a copy of the preset there.
  const pickedPreset = saved.find((item) => item.id === picked);
  const copyCode = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast("Code copied", "ok"), () => toast("Could not copy. Select the code and copy it.", "bad"));
  async function addShared() {
    const checked = shareCode(code, "sub");
    if (!checked.ok) return toast(checked.error, "bad");
    const made = await run(() => call<Preset>("POST", "/sub-sellers/presets/import", { body: { code: checked.code } }));
    if (made) { setCode(""); toast(`Preset “${made.name}” added. Pick it in the list to use it`, "ok"); }
  }
  async function removePreset() {
    const preset = saved.find((item) => item.id === picked);
    if (!preset) return;
    if (await run(async () => { await call("DELETE", `/sub-sellers/presets/${preset.id}`); return true; }, `Preset “${preset.name}” deleted`)) { setPicked(""); setUsed(null); }
  }
  useEffect(() => {
    if (rows && !typed) setTyped(Object.fromEntries(rows.map((row) => [row.plan_id, row.price_cents === null ? "" : shortPrice(row.price_cents)])));
  }, [rows, typed]);
  async function save() {
    if (!rows || !typed) return;
    // Any price below the seller's own price blocks the save: the warning shows and each such plan gets its red dot.
    if (lowPlans(rows, typed).length) { setBlocked(true); setSearch(""); return; }
    const changed = changedPrices(rows, typed);
    if (typeof changed === "string") return toast(changed, "bad");
    if (changed.length && !(await run(() => call("PUT", path, { body: { prices: changed } }), "Prices saved"))) return;
    // The prices were adjusted after the preset filled them in: offer to keep the preset in step.
    const list = used && changedFromPreset(used.filled, typed) ? presetPrices(rows, typed) : null;
    if (used && Array.isArray(list)) return setAsk({ name: used.name, prices: list });
    closeModal();
  }
  async function updatePreset() {
    if (!ask) return;
    if (await run(() => call<Preset>("POST", "/sub-sellers/presets", { body: { name: ask.name, prices: ask.prices } }), `Preset “${ask.name}” updated`)) closeModal();
  }
  if (ask) {
    return (
      <div className="ss-modal" data-testid="preset-update-prompt">
        <h3><Ic n="refresh" /> Update preset?</h3>
        <p className="ss-intro">Prices saved. Do you also want to update the preset “{ask.name}” with these new prices?</p>
        <div className="ss-foot"><button type="button" className="ss-line" disabled={busy} onClick={closeModal}>NO</button><button type="button" className="btn" disabled={busy} onClick={() => void updatePreset()}><Ic n="check" /> Yes, update</button></div>
      </div>
    );
  }
  const shown = (rows ?? []).filter((row) => matchesPlan(row, search));
  return (
    <div className="ss-modal">
      <h3>{title}</h3>
      <p className="ss-intro">{intro}</p>
      <ListState query={prices} empty={!rows?.length} icon="price" emptyTitle="No plans to price yet" />
      {rows?.length && typed ? (
        <div className="ss-preset" data-testid="price-presets">
          <div className="ss-preset-row">
            <select className="tx" aria-label="Saved preset" value={picked} disabled={loading} onChange={(event) => applyPreset(event.target.value)}>
              <option value="">{saved.length ? "Use a saved preset…" : "No saved presets yet"}</option>
              {saved.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.plans} {item.plans === 1 ? "price" : "prices"})</option>)}
            </select>
            {picked ? <button type="button" className="ss-line" disabled={busy} onClick={() => void removePreset()}><Ic n="trash" /> Delete</button> : null}
          </div>
          {pickedPreset?.share_code ? (
            <div className="ss-preset-row" data-testid="preset-code">
              <p className="ss-intro" style={{ alignSelf: "center" }}>Code: <b style={{ userSelect: "all", overflowWrap: "anywhere" }}>{pickedPreset.share_code}</b></p>
              <button type="button" className="ss-line" onClick={() => copyCode(pickedPreset.share_code ?? "")}>Copy code</button>
            </div>
          ) : null}
          {others.length ? (
            <select className="tx" aria-label="Copy prices from a sub-seller" value="" disabled={loading} onChange={(event) => copyFrom(event.target.value)}>
              <option value="">Copy prices from a sub-seller…</option>
              {others.map((item) => <option key={item.id} value={item.id}>{item.username}</option>)}
            </select>
          ) : null}
          <div className="ss-preset-row">
            <input className="tx" aria-label="Preset name" placeholder="Preset name, like VIP Rates" maxLength={PRESET_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} />
            <button type="button" className="ss-line" disabled={busy} onClick={() => void savePreset()}>Save preset</button>
          </div>
          <p className="ss-intro">A preset stays saved even when you delete a sub-seller. The same name again replaces it.</p>
          <div className="ss-preset-row">
            <input className="tx" aria-label="Preset code" placeholder="Paste a preset code, like SP-ABCDE23456" maxLength={40} autoComplete="off" autoCapitalize="characters" value={code} onChange={(event) => setCode(event.target.value)} />
            <button type="button" className="ss-line" disabled={busy} onClick={() => void addShared()}>Add preset</button>
          </div>
          <p className="ss-intro">Every preset has its own code. Copy it and paste it here to get that preset. Nobody's price changes until you press SAVE ALL.</p>
        </div>
      ) : null}
      {rows?.length && typed ? (
        <>
          <input className="tx ss-search" type="search" aria-label="Search products and plans" placeholder="Search product or plan…" value={search} onChange={(event) => setSearch(event.target.value)} />
          {low.size ? <div className="ss-warn" role="alert" data-testid="low-price-warning">{lowWarning(low.size, used?.name)}</div> : null}
          <div className="ss-prices">
            {shown.map((row) => (
              <label className={low.has(row.plan_id) ? "ss-price low" : "ss-price"} key={row.plan_id} data-testid={low.has(row.plan_id) ? "low-price" : undefined}>
                <span><b>{low.has(row.plan_id) ? <span role="img" aria-label="Below your price">🔴 </span> : null}{row.product}</b><small>{row.label} · your price {money(row.own_cents)}</small></span>
                <input className="tx" inputMode="decimal" aria-label={`${row.product} ${row.label}`} placeholder={shortPrice(row.own_cents)} value={typed[row.plan_id] ?? ""} onChange={(event) => setTyped({ ...typed, [row.plan_id]: event.target.value })} />
              </label>
            ))}
            {shown.length ? null : <p className="ss-intro" style={{ margin: "12px 0" }}>No product or plan matches “{search.trim()}”.</p>}
          </div>
        </>
      ) : null}
      <div className="ss-foot"><button type="button" className="ss-line" onClick={closeModal}>Close</button><button type="button" className="btn" disabled={busy || !rows?.length} onClick={() => void save()}><Ic n="save" /> Save all</button></div>
    </div>
  );
}

/** The most a seller can move in one go: their own balance when sending; when taking back, what the sub-seller has above their first (locked) balance. */
export const balanceLimit = (direction: "give" | "take", mine: string, theirs: string, locked: string | number = 0) =>
  (direction === "give" ? Math.max(0, Number(mine) || 0) : takeBackLimit(theirs, locked));

function BalanceModal({ sub, mine }: { sub: SubSeller; mine: string }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<"give" | "take">("give");
  const give = direction === "give";
  const limit = balanceLimit(direction, mine, sub.balance_cents, sub.locked_start_cents);
  const locked = Number(sub.locked_start_cents ?? 0);
  async function send() {
    const value = amountInput(amount);
    if (!value || Number(value) <= 0) return toast("Enter an amount like 5 or 2.50", "bad");
    if (Math.round(Number(value) * 100) > limit) return toast(give ? `You only have ${money(limit)}` : `You can take back at most ${money(limit)}`, "bad");
    if (await run(() => call("POST", `/sub-sellers/${sub.id}/balance`, { body: { amount: value, direction } }), give ? "Balance sent" : "Balance taken back")) closeModal();
  }
  return (
    <div className="ss-modal ss-bal">
      <h3><Ic n="wallet" /> Balance - {sub.username}</h3>
      <div className="ss-tabs" role="group" aria-label="Direction">
        <button type="button" className={give ? "on g" : ""} aria-pressed={give} onClick={() => setDirection("give")}><Plus aria-hidden="true" /> Send</button>
        <button type="button" className={give ? "" : "on r"} aria-pressed={!give} onClick={() => setDirection("take")}>− Take back</button>
      </div>
      <p className="ss-intro">{give ? "Your balance" : "You can take back"}: <b>{money(limit)}</b> - you can't {give ? "send" : "take back"} more than this.{!give && locked > 0 ? ` Their first ${money(locked)} stays with them.` : ""}</p>
      <label className="ss-lbl" htmlFor="ss-amount">Amount ($)</label>
      <div className="ss-amt">
        <input id="ss-amount" className="tx" inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <button type="button" className="ss-max" onClick={() => setAmount((limit / 100).toFixed(2))}>MAX</button>
      </div>
      <div className="ss-foot"><button type="button" className="ss-line" onClick={closeModal}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => void send()}>{give ? "Send" : "Take back"}</button></div>
    </div>
  );
}

function AccessModal({ sub }: { sub: SubSeller }) {
  const { call, closeModal } = useAdmin();
  const [state, setState] = useState({ apiEnabled: Boolean(sub.api_enabled), canAddFunds: Boolean(sub.can_add_funds) });
  // Both switches go to the server as one change.
  const switches = useSwitches(async (changes) => {
    const patch = Object.fromEntries(changes.filter(([key]) => key === "apiEnabled" || key === "canAddFunds"));
    await call("PATCH", `/sub-sellers/${sub.id}`, { body: patch });
    setState((now) => ({ ...now, ...patch }));
  }, "Access saved");
  return (
    <div className="ss-modal">
      <h3><Ic n="shield" /> Access for {sub.username}</h3>
      <p className="ss-intro">Choose what this sub-seller may use on their own.</p>
      <div className="sw"><span>API</span><Toggle label="API" {...switches.bind("apiEnabled", state.apiEnabled)} /></div>
      <div className="sw"><span>Add Funds</span><Toggle label="Add Funds" {...switches.bind("canAddFunds", state.canAddFunds)} /></div>
      <SaveSwitches switches={switches} />
      <div className="ss-foot one"><button type="button" className="ss-line" onClick={closeModal}>Close</button></div>
    </div>
  );
}

function PasswordModal({ sub }: { sub: SubSeller }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const [password, setPassword] = useState("");
  async function save() {
    if (password.length < 6) return toast("Password needs at least 6 characters", "bad");
    if (await run(() => call("POST", `/sub-sellers/${sub.id}/password`, { body: { password } }), "Password changed")) closeModal();
  }
  return (
    <div className="ss-modal">
      <h3><Ic n="key" /> New password for {sub.username}</h3>
      <p className="ss-intro">They are signed out everywhere and must use the new password. Their old API token stops working too.</p>
      <input className="tx" type="password" autoComplete="new-password" aria-label="New password" placeholder="New password" value={password} onChange={(event) => setPassword(event.target.value)} />
      <div className="ss-foot"><button type="button" className="ss-line" onClick={closeModal}>Close</button><button type="button" className="btn" disabled={busy} onClick={() => void save()}><Ic n="save" /> Save</button></div>
    </div>
  );
}

function DeleteModal({ sub }: { sub: SubSeller }) {
  const { call, closeModal } = useAdmin();
  const { run, busy } = useAction();
  async function remove() {
    if (await run(async () => { await call("DELETE", `/sub-sellers/${sub.id}`); return true; }, "Sub-seller deleted")) closeModal();
  }
  return (
    <div className="ss-modal">
      <h3><Ic n="trash" /> Delete {sub.username}?</h3>
      <p className="ss-intro">Their remaining balance ({money(sub.balance_cents)}) returns to you. A sub-seller who has bought keys or made payments cannot be deleted; ban them instead.</p>
      <div className="ss-foot"><button type="button" className="ss-line" onClick={closeModal}>Keep</button><button type="button" className="ss-danger" disabled={busy} onClick={() => void remove()}>Yes, delete</button></div>
    </div>
  );
}

/** Ban with a reason: the sub-seller reads it on the sign-in page after entering the right password. */
function BanModal({ sub }: { sub: SubSeller }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const [reason, setReason] = useState("");
  async function ban() {
    const draft = banDraft(reason);
    if (!draft.ok) return toast(draft.error, "bad");
    if (await run(async () => { await call("PATCH", `/sub-sellers/${sub.id}`, { body: { status: "banned", banReason: draft.reason } }); return true; }, "Sub-seller banned")) closeModal();
  }
  return (
    <div className="ss-modal">
      <h3><Ic n="ban" /> Ban {sub.username}?</h3>
      <p className="ss-intro">They cannot sign in or buy until you unban them. Their balance and history are kept.</p>
      <textarea className="tx" aria-label="Ban reason" style={{ height: 80, padding: "10px 12px" }} maxLength={BAN_REASON_MAX} placeholder="Reason (they see this on the sign-in page)" value={reason} onChange={(event) => setReason(event.target.value)} />
      <div className="ss-foot"><button type="button" className="ss-line" onClick={closeModal}>Cancel</button><button type="button" className="ss-danger" disabled={busy} onClick={() => void ban()}>BAN</button></div>
    </div>
  );
}
export type SubActions = Record<"balance" | "prices" | "yourPrice" | "ban" | "access" | "password" | "remove", (sub: SubSeller) => void>;
export function SubSellerCard({ sub, busy, on }: { sub: SubSeller; busy?: boolean | undefined; on: SubActions }) {
  const banned = sub.status === "banned";
  return (
    <div className="sub ss-sub" data-testid="sub-seller">
      <div className="h"><I icon={User} /> <b>{sub.username}</b>{banned ? <span className="tag r">Banned</span> : null}</div>
      {banned && sub.ban_reason ? <div className="ss-facts"><span style={{ overflowWrap: "anywhere" }}><I icon={Ban} /> Reason: {sub.ban_reason}</span></div> : null}
      <div className="ss-facts"><span><I icon={Wallet} /> {money(sub.balance_cents)}</span><span><I icon={KeyRound} /> {sub.keys ?? 0} keys</span><span><I icon={TrendingUp} /> spent {money(sub.spent_cents ?? 0)}</span></div>
      <div className="ss-facts"><span><I icon={sub.api_enabled ? Check : Ban} /> API</span><span><I icon={sub.can_add_funds ? Check : Ban} /> Add Funds</span><span><I icon={CircleDollarSign} /> {pricingLabel(sub)}</span></div>
      <div className="ss-btns">
        <button type="button" className="ib g" onClick={() => on.balance(sub)}><I icon={Wallet} /> Balance</button>
        <button type="button" className="ib" onClick={() => on.prices(sub)}><I icon={CircleDollarSign} /> Prices</button>
        <button type="button" className="ib w" disabled={busy} aria-pressed={Boolean(sub.use_parent_price)} onClick={() => on.yourPrice(sub)}><I icon={RectangleHorizontal} plain /> Your price: {sub.use_parent_price ? "ON" : "OFF"}</button>
      </div>
      <div className="ss-btns">
        <button type="button" className="ib r" disabled={busy} onClick={() => on.ban(sub)}><I icon={Ban} plain /> {banned ? "Unban" : "Ban"}</button>
        <button type="button" className="ib" onClick={() => on.access(sub)}><I icon={Settings} /> Access</button>
        <button type="button" className="ib o" onClick={() => on.password(sub)}><I icon={Lock} /> Password</button>
        <button type="button" className="ib r" onClick={() => on.remove(sub)}><I icon={Trash2} /> Delete</button>
      </div>
    </div>
  );
}

type ViewProps = {
  allowed: boolean | undefined; list: SubSellerList | undefined; start: number; mine: string; busy?: boolean | undefined;
  form: { username: string; password: string }; onForm: (form: { username: string; password: string }) => void;
  onCreate: () => void; onDefaults: () => void; on: SubActions; payment?: ReactNode; margin?: ReactNode; products?: ReactNode;
};
export function SubSellersView({ allowed, list, start, mine, busy, form, onForm, onCreate, onDefaults, on, payment, margin, products }: ViewProps) {
  const earned = Number(list?.bonus_cents ?? 0);
  return (
    <>
      <UserPageHead page="subs" />
      {allowed ? (
        <>
          <div className="card ss-card">
            <h3><I icon={Wallet} /> Bonus from sub-sellers</h3>
            <p className="ss-text">Every time a sub-seller buys a key you earn the difference between their price and yours. It is added to your balance straight away.</p>
            <div className="ss-tiles">
              <div className="card ss-tile"><span>Total earned</span><b className="g" data-testid="sub-bonus">{money(earned)}</b></div>
              <div className="card ss-tile"><span>Keys sold by them</span><b>{list?.sub_keys ?? 0}</b></div>
            </div>
            {earned ? null : <p className="ss-text">No bonus yet. It shows up here when a sub-seller buys at a price above yours.</p>}
          </div>
          {margin}
          <div className="card ss-card">
            <h3><I icon={CircleDollarSign} /> Default price for all sub-sellers</h3>
            <p className="ss-text">Set one price per plan and every sub-seller pays it, unless you give someone a special price. It can't be lower than your own price.</p>
            <button type="button" className="ss-line wide" onClick={onDefaults}>Set default prices</button>
          </div>
          {products}
          <div className="card ss-card">
            <h3><I icon={Plus} /> Create Sub-Seller ({list?.total ?? 0}/{list?.max ?? SUB_SELLER_LIMIT})</h3>
            <div className="ss-pair">
              <input className="tx" aria-label="Sub-seller username" placeholder="Username" autoComplete="off" value={form.username} onChange={(event) => onForm({ ...form, username: event.target.value })} />
              <input className="tx" aria-label="Sub-seller password" type="password" placeholder="Password" autoComplete="new-password" value={form.password} onChange={(event) => onForm({ ...form, password: event.target.value })} />
            </div>
            <p className="ss-text">The new seller starts with <b className="g">${start}</b>, taken from your balance ({money(mine)}). You cannot take this first amount back later.</p>
            <button type="button" className="btn" disabled={busy} onClick={onCreate}><I icon={Plus} plain /> Create</button>
          </div>
          {payment}
        </>
      ) : allowed === false ? <div className="note">Sub-sellers are switched off for your account.</div> : null}
      {(list?.data ?? []).map((sub) => <SubSellerCard key={sub.id} sub={sub} busy={busy} on={on} />)}
    </>
  );
}

export function SubSellersPage() {
  const { call, toast, openModal } = useAdmin();
  const { run, busy } = useAction();
  const overview = useAdminQuery<Owner>("/overview");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState({ username: "", password: "" });
  const subs = useAdminQuery<SubSellerList>("/sub-sellers", { page: String(page), limit: "20" });
  const mine = overview.data?.balance_cents ?? "0";
  async function create() {
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(form.username.trim())) return toast("Username: 3 or more letters, numbers, _ or -", "bad");
    if (form.password.length < 6) return toast("Password needs at least 6 characters", "bad");
    if (await run(() => call("POST", "/sub-sellers", { body: { username: form.username.trim(), password: form.password } }), "Sub-seller created")) setForm({ username: "", password: "" });
  }
  const patch = (sub: SubSeller, body: Record<string, unknown>, done: string) => void run(() => call("PATCH", `/sub-sellers/${sub.id}`, { body }), done);
  const on: SubActions = {
    balance: (sub) => openModal(<BalanceModal sub={sub} mine={mine} />),
    prices: (sub) => openModal(<PricesModal title={`Special prices for ${sub.username}`} intro="Only this sub-seller pays these prices. Not lower than your own price. Empty = default price or default margin." path={`/sub-sellers/${sub.id}/prices`} others={(subs.data?.data ?? []).filter((other) => other.id !== sub.id && (other.special_prices ?? 0) > 0)} />),
    yourPrice: (sub) => patch(sub, { useParentPrice: !sub.use_parent_price }, sub.use_parent_price ? "Your price switched off" : "They now pay your price"),
    ban: (sub) => (sub.status === "banned" ? patch(sub, { status: "active" }, "Sub-seller unbanned") : openModal(<BanModal sub={sub} />)),
    access: (sub) => openModal(<AccessModal sub={sub} />),
    password: (sub) => openModal(<PasswordModal sub={sub} />),
    remove: (sub) => openModal(<DeleteModal sub={sub} />),
  };
  return (
    <>
      <SubSellersView
        allowed={overview.data ? overview.data.can_sub_sellers && !overview.data.parent_id : undefined} list={subs.data} mine={mine} busy={busy}
        start={overview.data?.settings.subSellerStartBalance ?? 0} form={form} payment={<SubPaymentCard />} margin={<SubMarginCard />} products={<SubProductsCard />} onForm={setForm} onCreate={() => void create()} on={on}
        onDefaults={() => openModal(<PricesModal title="Default price for sub-sellers" intro="Every sub-seller pays this price, unless you give them a special price or switch “Your price” on for them. Not lower than your own price. Empty = your default margin, or the normal price when you set none." path="/sub-sellers/default-prices" others={(subs.data?.data ?? []).filter((other) => (other.special_prices ?? 0) > 0)} />)}
      />
      <ListState query={subs} empty={!subs.data?.data.length} icon="users" emptyTitle="No sub-sellers yet" />
      <Pager page={page} total={subs.data?.total ?? 0} limit={20} onPage={setPage} />
    </>
  );
}
