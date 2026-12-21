import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";

import capturedCSS from "../../.site-import/captured.css?raw";
import portalCSS from "./user-portal.css?raw";
import { PortalIcon as Ei, type PortalIconName } from "./user-portal-icons";
import { PaymentScreen, type PayOrder } from "./user-payment";
import { SubSellersPage } from "./user-subsellers";
import { SubFundsPage } from "./user-sub-funds";
import { HostingPage } from "./user-hosting";
import { ComplaintsPage, useMyComplaints } from "./user-complaints";
import { NotificationBell, NotificationPopups } from "./user-notifications";
import { PushCard } from "./push-card";
import { AuthenticatorSetup } from "./authenticator-setup";
import { OrderHistory } from "./order-history";
import { closeSecureAccess, lockAdmin } from "@/lib/admin-auth.functions";
import { DevicesCard } from "./user-devices";
import {
  AdminProvider,
  ApiError,
  ListState,
  Modal,
  Pager,
  amountInput,
  money,
  useAction,
  useAdmin,
  useAdminQuery,
  when,
  type Paged,
} from "@/components/admin/core";
import { ApiPage } from "./user-api";
import { UserPageHead, copy, isUserPage, pressable, useOverview, useStats, type Plan, type Product, type UserPageId } from "./user-portal-shared";

export { snippet } from "./user-api";

function UserHome() {
  const overview = useOverview();
  const stats = useStats();
  const s = stats.data;
  return (
    <>
      <UserPageHead page="home" />
      {overview.data?.settings.maintenanceOn ? <div className="card"><b>Shop maintenance</b><div className="note" style={{ marginTop: 6 }}>{overview.data.settings.maintenanceMessage || "Purchases are temporarily unavailable."}</div></div> : null}
      <div className="stat"><div><span>Total keys</span><b>{s?.totalKeys ?? "…"}</b></div><div><span>Products</span><b>{s?.products.length ?? "…"}</b></div></div>
      <ListState query={stats} empty={false} emptyTitle="" />
      {s ? <div className="ptab" role="table" aria-label="Keys per product">
        <div className="ph" role="row"><span role="columnheader">PRODUCT</span><span role="columnheader">KEYS</span></div>
        {s.products.map((p) => <div className="pr" role="row" key={p.id}><span role="cell">{p.name}</span><b role="cell">{p.keys}</b></div>)}
      </div> : null}
    </>
  );
}

type Purchase = { saleId: string; key: string; product: string; plan: string; price_cents: number | string; balance_cents: string; status?: string; launch?: {id: number}; message?: string };

/** Most keys one Generate click may buy; each key is still its own purchase on the server. */
export const MAX_KEYS_PER_ORDER = 20;
export function maxQuantity(plan?: Pick<Plan, "stock">) {
  if (!plan) return 1;
  return Math.max(1, plan.stock === null ? MAX_KEYS_PER_ORDER : Math.min(MAX_KEYS_PER_ORDER, plan.stock));
}

export const OUT_OF_STOCK = "Out of stock. Tell your admin to add more stock.";
const stockError = (error: unknown) => (error instanceof Error && /out of stock/i.test(error.message) ? new Error(OUT_OF_STOCK) : error);

function PurchaseModal({ product, plan, quantity, onDone }: { product: Product; plan: Plan; quantity: number; onDone: (purchases: Purchase[]) => void }) {
  const { call, closeModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const attempts = useRef<string[]>([]);
  const [guildId, setGuildId] = useState("");
  async function buy() {
    if (plan.needs_guild_id && !/^\d{1,30}$/.test(guildId)) return toast("Enter a numeric Guild ID", "bad");
    // Stable IDs survive a retry in this dialog. An uncertain response must not trigger a new upstream purchase.
    const made: Purchase[] = [];
    await run(async () => {
      for (let i = 0; i < quantity; i += 1) {
        try {
          attempts.current[i] ??= crypto.randomUUID();
          const result = await call<Purchase>("POST", "/purchase", { body: { planId: plan.id, idempotency_key: attempts.current[i], ...(plan.needs_guild_id ? {guild_id:guildId} : {}) } });
          // The shop could not deliver and gave the money back at once: nothing was bought, and a new try is a new order.
          if (result.status === "refunded") { attempts.current.splice(i); toast(`${made.length ? `Only ${made.length} of ${quantity} keys were bought. ` : ""}${result.message || "This order was not delivered. The amount was returned to your balance."}`, "bad"); break; }
          made.push(result);
          if (result.status === "pending") break;
        }
        catch (raw) {
          const error = stockError(raw);
          if (!made.length) throw new Error(`Check Your orders before placing another order. ${error instanceof Error ? error.message : "Response uncertain"}`, { cause: raw });
          toast(`Only ${made.length} of ${quantity} keys were bought: ${error instanceof Error ? error.message : "the purchase stopped"}`, "bad");
          break;
        }
      }
      return made;
    });
    if (made.length) {
      closeModal();
      onDone(made);
    }
  }
  return (
    <Modal title={<>Buy {product.name}</>}>
      <div className="note">Plan: <b>{plan.label}</b></div>
      <div className="sw"><span>Your price</span><b>{money(plan.price_cents)}</b></div>
      {quantity > 1 ? <><div className="sw"><span>Quantity</span><b>{quantity}</b></div><div className="sw"><span>Total</span><b>{money(plan.price_cents * quantity)}</b></div></> : null}
      {plan.needs_guild_id ? <><label className="lbl" htmlFor="purchase-guild">Guild ID</label><input id="purchase-guild" className="tx" inputMode="numeric" value={guildId} onChange={e=>setGuildId(e.target.value.replace(/\D/g,""))}/></> : null}
      <div className="note" style={{ margin: "10px 0" }}>Your balance is charged when the order is reserved. If the shop answers out of stock, the amount is returned at once. Uncertain orders remain pending for admin review; no automatic refund. Check Your orders if the response is interrupted.</div>
      <div className="row"><button className="btn ghost sm" onClick={closeModal}>Cancel</button><button className="btn sm" disabled={busy} onClick={() => void buy()}>CONFIRM PURCHASE</button></div>
    </Modal>
  );
}

function ShopPage() {
  const { openModal, toast } = useAdmin();
  const catalog = useAdminQuery<{ data: Product[] }>("/catalog");
  const [fresh, setFresh] = useState<Purchase[]>([]);
  const [qty, setQty] = useState(1);
  const [productId, setProductId] = useState("");
  const [planId, setPlanId] = useState("");
  const [plansOpen, setPlansOpen] = useState(false);
  const [productsOpen, setProductsOpen] = useState(false);
  const rows = catalog.data?.data ?? [];
  const product = rows.find((row) => row.id === productId) ?? rows[0];
  const plan = product?.plans.find((row) => row.id === planId) ?? product?.plans[0];
  const most = plan?.needs_guild_id ? 1 : maxQuantity(plan);
  const count = Math.min(Math.max(1, qty), most);
  const last = fresh[fresh.length - 1];
  return (
    <>
      <div className="card generator-card">
        <div className="wmk" aria-hidden="true" />
        <h3><Ei n="bolt" /> Key Generator</h3>
        <label className="lbl" htmlFor="generator-product"><Ei n="catalog" /> PRODUCT TYPE:</label>
        <div className="plan-pick">
          <button type="button" id="generator-product" className="sel plan-pick-btn" aria-haspopup="listbox" aria-expanded={productsOpen} disabled={!rows.length} onClick={() => { setProductsOpen((open) => !open); setPlansOpen(false); }}>
            <span className="pick-text">{product ? <>{product.name}{product.disabled ? " (disabled)" : ""}</> : "No products available"}</span><span aria-hidden="true">{productsOpen ? "▴" : "▾"}</span>
          </button>
          {productsOpen ? (
            <div className="pick-veil" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setProductsOpen(false); }}>
              <div className="pick-sheet" role="listbox" aria-label="Product type">
                {rows.map((row) => (
                  <div key={row.id} role="option" tabIndex={0} aria-selected={row.id === product?.id} {...pressable(() => { setProductId(row.id); setPlanId(""); setProductsOpen(false); })}>
                    <span>{row.name}{row.disabled ? " (disabled)" : ""}</span><i className={row.id === product?.id ? "radio on" : "radio"} aria-hidden="true" />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        {product?.disabled ? (
          <div className="product-off" role="status">🚫 This product has been disabled</div>
        ) : (
          <>
        <div className="lbl" id="generator-plan-label"><Ei n="validity" /> VALIDITY:</div>
        <div className="plan-pick">
          <button type="button" id="generator-plan" className="sel plan-pick-btn" aria-haspopup="listbox" aria-expanded={plansOpen} aria-labelledby="generator-plan-label" disabled={!product?.plans.length} onClick={() => { setPlansOpen((open) => !open); setProductsOpen(false); }}>
            <span>{plan ? <>{plan.label} <b>{money(plan.price_cents)}</b></> : "No plans available"}</span><span aria-hidden="true">{plansOpen ? "▴" : "▾"}</span>
          </button>
          {plansOpen && product ? (
            <div className="plan-list" role="listbox" aria-labelledby="generator-plan-label">
              {product.plans.map((row) => (
                <div key={row.id} role="option" tabIndex={0} aria-selected={row.id === plan?.id} className={row.id === plan?.id ? "on" : undefined} {...pressable(() => { setPlanId(row.id); setPlansOpen(false); })}>
                  <span>{row.label}</span><b>{money(row.price_cents)}</b>
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <label className="lbl" htmlFor="generator-quantity"><Ei n="quantity" /> QUANTITY:</label>
        <div className="qty">
          <button type="button" aria-label="Decrease quantity" disabled={count <= 1} onClick={() => setQty(count - 1)}>−</button>
          <input id="generator-quantity" className="tx" inputMode="numeric" value={String(count)} onChange={(event) => setQty(Number(event.target.value.replace(/\D/g, "")) || 1)} />
          <button type="button" aria-label="Increase quantity" disabled={count >= most} title={count >= most ? `At most ${most} at a time` : undefined} onClick={() => setQty(count + 1)}>+</button>
        </div>
        <div className="generator-total"><span>Total</span><b>{plan ? money(plan.price_cents * count) : "—"}</b></div>
        <button className="btn" disabled={!product || product.disabled || !plan} onClick={() => { if (product && plan?.stock === 0) toast(OUT_OF_STOCK, "bad"); else if (product && plan) openModal(<PurchaseModal product={product} plan={plan} quantity={count} onDone={(made) => { setFresh(made); setQty(1); }} />); }}><Ei n="bolt" /> GENERATE KEYS</button>
          </>
        )}
      </div>
      <ListState query={catalog} empty={!rows.length} icon="catalog" emptyTitle="No products available" emptyText="Products assigned by the admin will appear here." />
      {last ? (
        <div className="card keys-card" data-testid="purchase-success">
          <div className="wmk" aria-hidden="true" />
          <h3><Ei n="check" /> <span>Order results · <b>{money(fresh.reduce((sum, row) => sum + Number(row.price_cents), 0))}</b></span></h3>
          <div className="keys-box" aria-label={`${last.product} ${last.plan}`}>{fresh.map((row) => <div key={row.saleId} style={{overflowWrap:"anywhere"}}>{row.status === "pending" ? `PENDING · ${row.saleId} · Awaiting admin review. No automatic refund.` : row.key}</div>)}</div>
          {fresh.some(row=>row.key) ? <button type="button" className="keys-copy" onClick={() => void navigator.clipboard?.writeText(fresh.filter(row=>row.key).map((row) => row.key).join("\n")).then(() => toast("Keys copied", "ok"))}><Ei n="copy" /> COPY ALL</button> : null}
        </div>
      ) : null}
    </>
  );
}

type Sale = { id: string; product_name: string; plan_label: string; key_text: string; price_cents: string; via?: string; created_at: string };
function dayLabel(value: string) {
  const d = new Date(value); const t = new Date(); const y = new Date(); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return "TODAY";
  if (d.toDateString() === y.toDateString()) return "YESTERDAY";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase();
}
const timeOf = (value: string) => when(value).split(" ").slice(1).join(" ");
function PurchasesPage() {
  const { toast } = useAdmin();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [by, setBy] = useState<"date" | "product">("date");
  const sales = useAdminQuery<Paged<Sale>>("/sales", { page: String(page), limit: "100" });
  const stats = useStats();
  const needle = q.trim().toLowerCase();
  const rows = (sales.data?.data ?? []).filter((s) => !needle || `${s.product_name} ${s.plan_label} ${s.key_text}`.toLowerCase().includes(needle));
  const groups = new Map<string, Sale[]>();
  for (const s of rows) { const k = by === "date" ? dayLabel(s.created_at) : s.product_name.toUpperCase(); groups.set(k, [...(groups.get(k) ?? []), s]); }
  const sum = (list: Sale[]) => list.reduce((n, s) => n + Number(s.price_cents), 0);
  function download() {
    const csv = ["product,plan,key,price,via,date", ...rows.map((s) => [s.product_name, s.plan_label, s.key_text, money(s.price_cents), s.via ?? "", when(s.created_at)].map((v) => `"${v.replace(/"/g, '""')}"`).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "key-history.csv"; a.click(); URL.revokeObjectURL(a.href);
  }
  return (
    <>
      <UserPageHead page="purchases" />
      <OrderHistory collapsible />
      <p className="note">Every key you generated, newest first</p>
      <div className="stat three"><div><span>Keys</span><b>{stats.data?.totalKeys ?? "…"}</b></div><div><span><Ei n="api" /> API</span><b>{stats.data?.apiKeys ?? "…"}</b></div><div><span><Ei n="monitor" /> Dashboard</span><b>{stats.data?.dashboardKeys ?? "…"}</b></div></div>
      <div className="hist-tools"><input className="tx" aria-label="Search key or product" placeholder="Search key or product..." value={q} onChange={(e) => setQ(e.target.value)} /><button className="ib" aria-label="Clear search" onClick={() => setQ("")}><Ei n="sun" /></button><button className="ib" aria-label="Download key history" onClick={download}><Ei n="download" /></button></div>
      <div className="seg"><button className={by === "date" ? "on" : ""} onClick={() => setBy("date")}>By date</button><button className={by === "product" ? "on" : ""} onClick={() => setBy("product")}>By product</button></div>
      <div className="note">{rows.length} keys · {money(sum(rows))}</div>
      <ListState query={sales} empty={!rows.length} icon="key" emptyTitle={needle ? "No matching keys" : "No keys yet"} emptyText="Keys you generate from the shop or API will appear here." />
      {[...groups].map(([label, list]) => (
        <section key={label}>
          <div className="grp"><span>{label} · {list.length} KEYS</span><span>{money(sum(list))}</span></div>
          {list.map((sale) => (
            <div className="sub hist" key={sale.id}>
              <div className="hh"><b>{sale.product_name}</b><span>{sale.plan_label}</span></div>
              <div className="kb"><code>{sale.key_text}</code><button className="ib" aria-label="Copy key" onClick={() => copy(sale.key_text, toast)}><Ei n="copy" /></button></div>
              <div className="hf"><span>{timeOf(sale.created_at)}</span>{sale.via === "api" ? <span className="via api"><Ei n="api" /> API</span> : <span className="via dash"><Ei n="monitor" /> DASHBOARD</span>}<b>{money(sale.price_cents)}</b></div>
            </div>
          ))}
        </section>
      ))}
      <Pager page={page} total={sales.data?.total ?? 0} limit={100} onPage={setPage} />
    </>
  );
}

/** Dollar amounts on the Add Balance boxes: whole dollars without cents ("$20"), otherwise two decimals. */
export function boxAmount(cents: string | number | null | undefined) {
  const value = Number(cents ?? 0) / 100;
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}
/** The box already selected when Add Balance opens: pay $3, when that amount is offered. */
export const preselectedPay = (offers: { pay: number }[]) => (offers.some((o) => o.pay === 3) ? "3" : "");
/** True when the server cannot open a gateway order yet (not deployed, no gateway key, or no rupee rate). */
export const gatewayUnavailable = (error: unknown) => error instanceof ApiError && [404, 409, 503].includes(error.status);
/** Shown until the admin saves an Add Funds map of their own. */
export const DEFAULT_OFFERS = "1, 3, 5, 10, 20, 30, 50=0.5, 100=0.5";
/** Paying $1 always costs 100 rupees. */
export const PAY_INR_PER_USD = 100;
/** Rupees that buy $1 of balance on the boxes until the admin's own rate arrives; the server alone decides what is credited. */
export const DEFAULT_GET_RATE = 25;
/**
 * Turns the admin's Add Funds map ("3, 50=0.5": pay amounts with optional extra percent) into boxes.
 * `rate` is the rupees that buy $1 of balance: at 25, the 100 rupees paid for $1 add $4. `bonus` is the badge percent.
 */
export function parseOffers(map: string | null | undefined, rate: number = DEFAULT_GET_RATE) {
  return (map ?? "").split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [pay = NaN, extra = 0] = part.split("=").map((v) => Number(v.trim()));
    const get = Math.round(Math.round(pay * 100) * PAY_INR_PER_USD * (100 + (Number.isFinite(extra) ? extra : 0)) / (rate * 100)) / 100;
    return { pay, bonus: Math.round((get / pay - 1) * 100), get };
  }).filter((o) => Number.isFinite(o.pay) && o.pay > 0 && Number.isFinite(o.get) && o.get > 0);
}
/** Resolves once the picture is downloaded; gives up quietly after a few seconds so a slow picture never blocks paying. */
export function preloadImage(url: string, limitMs = 6000) {
  return new Promise<void>((resolve) => {
    const image = new Image();
    const timer = setTimeout(resolve, limitMs);
    const done = () => { clearTimeout(timer); resolve(); };
    image.addEventListener("load", done);
    image.addEventListener("error", done);
    image.src = url;
  });
}
function PaymentRefModal({ amount, method, getLabel, onSubmit }: { amount: string; method: string; getLabel: string; onSubmit: (reference: string) => Promise<boolean> }) {
  const { closeModal, toast } = useAdmin();
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={<>Pay {money(Number(amount) * 100)} by {method.toUpperCase()}</>}>
      <div className="sw"><span>You Get</span><b className="g">{getLabel}</b></div>
      <input className="tx" style={{ marginTop: 12 }} aria-label="Payment reference" placeholder="UTR / TxID after paying" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />
      <div className="note" style={{ margin: "10px 0" }}>Your balance increases after the admin approves the payment.</div>
      <div className="row"><button className="btn ghost sm" onClick={closeModal}>Cancel</button><button className="btn sm" disabled={busy} onClick={() => { if (!reference.trim()) { toast("Enter your UTR or transaction id", "bad"); return; } setBusy(true); void onSubmit(reference.trim()).then((ok) => { setBusy(false); if (ok) closeModal(); }); }}>SUBMIT</button></div>
    </Modal>
  );
}
function FundsPage() {
  const { call, toast, openModal } = useAdmin();
  const { run } = useAction();
  const overview = useOverview();
  const [form, setForm] = useState({ amount: "", method: "upi" });
  const shop = overview.data?.settings;
  const rate = Number((overview.data?.tier === "pro" ? shop?.proInrPerUsd : null) ?? shop?.inrPerUsd ?? 0);
  const offers = parseOffers(shop?.addFundsMap?.trim() || DEFAULT_OFFERS, rate > 0 ? rate : DEFAULT_GET_RATE);
  const picked = form.amount || preselectedPay(offers);
  const chosen = offers.find((o) => String(o.pay) === picked);
  const [order, setOrder] = useState<PayOrder | null>(null);
  const [starting, setStarting] = useState(false);
  async function proceed() {
    const amount = amountInput(picked);
    if (!amount || Number(amount) <= 0) { toast("Select an amount", "bad"); return; }
    if (form.method === "upi") {
      setStarting(true);
      try {
        const made = await call<PayOrder>("POST", "/payments", { body: { amount } });
        // The button keeps loading until the QR picture has arrived, so the payment screen never opens with an empty frame.
        await preloadImage(made.qr_url);
        setOrder(made); return;
      }
      catch (error) {
        // Until the gateway and the rupee rate are set on the server, UPI payments are reported by hand as before.
        if (!gatewayUnavailable(error)) { toast(error instanceof Error ? error.message : "The payment could not be started", "bad"); return; }
        // Say why the QR screen did not open, so the hand-reported box is not mistaken for the old version.
        toast(`QR payment is not ready: ${error instanceof Error ? error.message : "server not updated"}. Report your payment by hand instead.`, "bad");
      } finally { setStarting(false); }
    }
    openModal(<PaymentRefModal amount={amount} method={form.method} getLabel={chosen ? money(chosen.get * 100) : "After approval"}
      onSubmit={async (reference) => Boolean(await run(() => call("POST", "/deposits", { body: { amount, method: form.method, reference } }), "Payment submitted for review"))} />);
  }
  // A sub-seller pays their own seller, never the shop.
  if (overview.data?.parent_id) return <><UserPageHead page="funds" /><SubFundsPage offersFor={(map, subRate) => parseOffers(map?.trim() || DEFAULT_OFFERS, subRate > 0 ? subRate : DEFAULT_GET_RATE)} boxAmount={boxAmount} /></>;
  return (
    <>
      <UserPageHead page="funds" />
      {overview.data?.can_add_funds ? (
        <div className="card generator-card funds">
          <div className="lbl">SELECT AMOUNT</div>
          {offers.length ? <div className="offers">{offers.map((o) => (
            <button key={o.pay} className={chosen === o ? "offer on" : "offer"} aria-pressed={chosen === o} onClick={() => setForm({ ...form, amount: String(o.pay) })}>
              {o.bonus > 0 ? <em>+{o.bonus}%</em> : null}
              <span><small>PAY</small><b>{boxAmount(o.pay * 100)}</b></span><i aria-hidden="true">→</i><span><small>GET</small><b className="g">{boxAmount(o.get * 100)}</b></span>
              {chosen === o ? <span className="offer-check" aria-hidden="true">✓</span> : null}
            </button>))}</div> : <div className="note">No amounts set yet.</div>}
          <div className="lbl">PAYMENT METHOD</div>
          <div className="methods">
            <button className={form.method === "upi" ? "on" : ""} aria-pressed={form.method === "upi"} onClick={() => setForm({ ...form, method: "upi" })}><i className="upi">₹</i><span><b>UPI</b><small>India</small></span></button>
            <button className={form.method === "usdt" ? "on" : ""} aria-pressed={form.method === "usdt"} onClick={() => setForm({ ...form, method: "usdt" })}><i className="usdt">$</i><span><b>USDT</b><small>Binance</small></span></button>
          </div>
          <div className="generator-total col"><div><span>You Pay</span><b>{picked ? money(Number(picked) * 100) : "—"}</b></div><div><span>You Get</span><b className="g">{chosen ? money(chosen.get * 100) : "—"}</b></div></div>
          <button className="btn" disabled={!chosen || starting} aria-busy={starting} onClick={() => void proceed()}>{starting ? <><span className="btn-spin" aria-hidden="true" /> LOADING…</> : <><Ei n="lock" /> PROCEED TO PAYMENT</>}</button>
        </div>
      ) : <div className="note">Add Funds is switched off for your account.</div>}
      {order ? <PaymentScreen order={order} onClose={() => setOrder(null)} /> : null}
    </>
  );
}

export function passwordProblem(form: { current: string; next: string; confirm: string }): string | null {
  if (!form.current) return "Enter your current password";
  if (form.next.length < 6) return "New password needs at least 6 characters";
  if (form.next !== form.confirm) return "The two new passwords do not match";
  return null;
}

function TwoFactorCard({ on }: { on: boolean }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [asking, setAsking] = useState(false);
  async function enable() {
    if (!/^\d{6}$/.test(code.trim())) return toast("Enter the 6-digit code from your app", "bad");
    if (await run(() => call("POST", "/2fa/enable", { body: { code: code.trim() } }), "2FA is on")) { setSetup(null); setCode(""); }
  }
  async function disable() {
    if (!password) return toast("Enter your password", "bad");
    if (await run(() => call("POST", "/2fa/disable", { body: { password } }), "2FA is off")) { setPassword(""); setAsking(false); }
  }
  return (
    <div className="card acct-card">
      <h3>🛡️ Two-factor authentication (2FA)</h3>
      <div className="acct-status">Status: <span className={on ? "tag g" : "tag r"}>{on ? "ON" : "OFF"}</span></div>
      <div className="note acct-note">Adds a second step at login using Google Authenticator, Authy, or any similar app.</div>
      {on ? (asking ? (
        <>
          <label className="acct-lbl" htmlFor="acct-2fa-password">Your password</label>
          <input id="acct-2fa-password" className="tx" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          <div className="acct-pair"><button type="button" className="ss-line" onClick={() => { setAsking(false); setPassword(""); }}>CANCEL</button><button type="button" className="btn" disabled={busy} onClick={() => void disable()}>TURN OFF</button></div>
        </>
      ) : <button type="button" className="btn" onClick={() => setAsking(true)}>🛡️ TURN OFF 2FA</button>) : setup ? (
        <>
          <div className="note acct-note">1. Scan the QR or add this key in your authenticator app.</div>
          <AuthenticatorSetup uri={setup.uri} />
          <div className="keys-box acct-key" data-testid="totp-secret">{setup.secret}</div>
          <div className="acct-pair"><button type="button" className="ss-line" onClick={() => copy(setup.secret, toast)}>COPY KEY</button></div>
          <label className="acct-lbl" htmlFor="acct-2fa-code">2. Code from the app</label>
          <input id="acct-2fa-code" className="tx" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={code} onChange={(event) => setCode(event.target.value)} />
          <div className="acct-pair"><button type="button" className="ss-line" onClick={() => { setSetup(null); setCode(""); }}>CANCEL</button><button type="button" className="btn" disabled={busy} onClick={() => void enable()}>CONFIRM</button></div>
        </>
      ) : <button type="button" className="btn" disabled={busy} onClick={() => void run(() => call<{ secret: string; uri: string }>("POST", "/2fa/setup")).then((made) => { if (made) setSetup(made); })}>🛡️ TURN ON 2FA</button>}
    </div>
  );
}

function AccountPage() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const overview = useOverview();
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  async function change() {
    const problem = passwordProblem(form);
    if (problem) return toast(problem, "bad");
    const changed = await run(() => call("POST", "/password", { body: { current: form.current, next: form.next } }), "Password changed. Other devices were signed out.");
    if (changed) setForm({ current: "", next: "", confirm: "" });
  }
  const field = (key: "current" | "next" | "confirm", label: string, auto: string, placeholder?: string) => (
    <>
      <label className="acct-lbl" htmlFor={`acct-${key}`}>{label}</label>
      <input id={`acct-${key}`} className="tx" type="password" autoComplete={auto} placeholder={placeholder} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
    </>
  );
  return (
    <>
      <div className="page-t portal-title">🔐 Account &amp; Security</div>
      <div className="card acct-card">
        <h3><Ei n="key" /> Change password</h3>
        {field("current", "Current password", "current-password")}
        {field("next", "New password", "new-password", "At least 6 characters")}
        {field("confirm", "Confirm new password", "new-password")}
        <button className="btn" disabled={busy} onClick={() => void change()}><Ei n="save" p /> SAVE PASSWORD</button>
        <div className="note acct-note">Other devices will be logged out. This one stays signed in.</div>
      </div>
      <TwoFactorCard on={Boolean(overview.data?.two_factor)} />
      <DevicesCard />
      <PushCard />
    </>
  );
}

type Txn = { id: string; delta_cents: string; balance_after_cents: string; note: string; created_at: string };
export function txnKind(t: Pick<Txn, "delta_cents" | "note">) {
  if (/^deposit/i.test(t.note)) return "DEPOSIT";
  return Number(t.delta_cents) < 0 ? "SENT" : "TAKEN";
}
function TransactionsPage() {
  const [page, setPage] = useState(1);
  const transactions = useAdminQuery<Paged<Txn>>("/transactions", { page: String(page), limit: "20" });
  const rows = transactions.data?.data ?? [];
  return <>
    <div className="page-t portal-title"><Ei n="bank" /> Balance Transaction History</div>
    <ListState query={transactions} empty={!rows.length} icon="bank" emptyTitle="No transactions yet" />
    {rows.length ? <div className="ptab txn" role="table" aria-label="Balance transactions">
      <div className="ph" role="row"><span>DATE &amp; TIME</span><span>TYPE</span><span>AMOUNT</span><span>BY</span></div>
      {rows.map((t) => { const kind = txnKind(t); const neg = Number(t.delta_cents) < 0; return (
        <div className="pr" role="row" key={t.id} title={`Balance after: ${money(t.balance_after_cents)}`}>
          <span>{when(t.created_at)}</span><span><span className={kind === "SENT" ? "tag s" : "tag g"}>{kind}</span></span>
          <b className={neg ? "r" : "g"}>{neg ? "-" : "+"}{money(Math.abs(Number(t.delta_cents)))}</b><span className="by">{t.note.replace(/^[^:]*:\s*/, "") || t.note}</span>
        </div>); })}
    </div> : null}
    <Pager page={page} total={transactions.data?.total ?? 0} limit={20} onPage={setPage} />
  </>;
}

function ResetPage() {
  const { toast } = useAdmin();
  const stats = useStats();
  const mine = (stats.data?.products ?? []).filter((p) => p.keys > 0);
  const [hack, setHack] = useState("");
  const [key, setKey] = useState("");
  return <div className="card generator-card">
    <div className="wmk" aria-hidden="true" />
    <h3><Ei n="reset" /> Reset License Key</h3>
    {mine.length ? <div className="chips"><span className="note">Your hacks:</span>{mine.map((p) => <button key={p.id} className="chip" onClick={() => setHack(p.id)}>{p.name}</button>)}</div> : null}
    <label className="lbl" htmlFor="reset-hack"><Ei n="catalog" /> SELECT YOUR HACK:</label>
    <select id="reset-hack" className="sel" value={hack} onChange={(e) => setHack(e.target.value)}><option value="">-- Choose your Hack --</option>{mine.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
    <label className="lbl" htmlFor="reset-key"><Ei n="key" /> ENTER LICENSE KEY / TOKEN:</label>
    <div className="kb in"><input id="reset-key" className="tx" placeholder="Paste your license key here" value={key} onChange={(e) => setKey(e.target.value)} /><button className="ib" aria-label="Paste key" onClick={() => void navigator.clipboard?.readText().then(setKey, () => toast("Could not read clipboard", "bad"))}><Ei n="copy" /></button></div>
    <button className="btn" disabled={!hack || !key.trim()} onClick={() => toast("Key reset is not connected to the licence provider yet. Nothing was changed.", "bad")}><Ei n="reset" /> RESET KEY</button>
    <div className="note" style={{ marginTop: 8 }}>Resets start working once the licence provider is connected.</div>
  </div>;
}

function CurrentPage({ page }: { page: UserPageId }) {
  if (page === "home") return <UserHome />;
  if (page === "shop") return <ShopPage />;
  if (page === "purchases") return <PurchasesPage />;
  if (page === "transactions") return <TransactionsPage />;
  if (page === "reset") return <ResetPage />;
  if (page === "hosting") return <HostingPage />;
  if (page === "funds") return <FundsPage />;
  if (page === "subs") return <SubSellersPage />;
  if (page === "api") return <ApiPage />;
  if (page === "complaints") return <ComplaintsPage />;
  return <AccountPage />;
}

function BalanceBadge() {
  const overview = useOverview();
  return <span id="t-bal">{overview.data ? money(overview.data.balance_cents) : "…"}</span>;
}

function UserDrawer({ current, open, close, go, name, avatar, signOut, signOutError }: { current: UserPageId; open: boolean; close: () => void; go: (page: UserPageId) => void; name: string; avatar: string; signOut: () => void; signOutError: string }) {
  const overview = useOverview();
  const user = overview.data;
  const replies = (useMyComplaints().data?.data ?? []).filter((c) => c.unread).length;
  const item = (page: UserPageId, label: string, icon: PortalIconName) => <button className={current === page ? "mi on" : "mi"} aria-current={current === page ? "page" : undefined} onClick={() => go(page)}><i aria-hidden="true">{page === "hosting" ? "🤖" : page === "account" ? "🔐" : <Ei n={icon} />}</i>{label}</button>;
  return (
    <aside id="drawer" className={open ? "on" : ""} aria-label="User menu" aria-hidden={!open}>
      <div className="me"><div className="av">{avatar}</div><div><b>{name}</b><span>{user ? money(user.balance_cents) : "My Shop"}</span></div><button className="x" aria-label="Close menu" onClick={close}><span className="ei p"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></span></button></div>
      <nav id="d-nav">
        {item("shop", "Generate Keys", "key")}
        {item("home", "Statistics", "statistics")}
        {item("purchases", "Key History", "log")}
        {item("transactions", "Transactions", "bank")}
        {user?.can_add_funds ? item("funds", "Add Funds", "deposit") : null}
        {item("reset", "Reset Keys", "reset")}
        {user?.can_sub_sellers && !user.parent_id ? item("subs", "Sub-Sellers", "users") : null}
        {item("hosting", "Bot Hosting", "hosting")}
        {user?.api_enabled ? item("api", "API Access", "api") : null}
        {item("account", "Account & Security", "gear")}
        <button className={current === "complaints" ? "mi on" : "mi"} aria-current={current === "complaints" ? "page" : undefined} onClick={() => go("complaints")}><i aria-hidden="true"><Ei n="complain" /></i>Complain to Admin{replies ? <span className="bd">{replies}</span> : null}</button>
        <button className="mi logout" onClick={signOut}><i><Ei n="logout" /></i>Logout</button>
      </nav>
      {signOutError ? <p role="alert">{signOutError}</p> : null}
    </aside>
  );
}

const dashboardRoute = getRouteApi("/dashboard");
export function UserDashboard() {
  const data = dashboardRoute.useLoaderData();
  const [current, setCurrent] = useState<UserPageId>("shop");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lock = useServerFn(lockAdmin);
  const leave = useServerFn(closeSecureAccess);
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  /** Secure Access: back to the admin's own dashboard; nothing read as this user may stay on screen. */
  async function returnToAdmin() {
    setLeaving(true);
    try {
      await leave();
      await queryClient.cancelQueries();
      queryClient.clear();
      await router.invalidate();
    } catch {
      setSignOutError("Unable to return to admin. Check your connection and try again.");
    } finally { setLeaving(false); }
  }

  useEffect(() => {
    document.body.classList.add("sa", "user-portal-body");
    return () => document.body.classList.remove("sa", "user-portal-body");
  }, []);
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--wm-main", data.wmMain);
    root.setProperty("--wm-price", data.wmPrice);
    return () => { root.removeProperty("--wm-main"); root.removeProperty("--wm-price"); };
  }, [data.wmMain, data.wmPrice]);
  useEffect(() => {
    if (!drawerOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDrawerOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [drawerOpen]);

  function go(page: string) {
    if (isUserPage(page)) setCurrent(page);
    setDrawerOpen(false);
    window.scrollTo(0, 0);
  }
  async function signOut() {
    setSignOutError("");
    try {
      await lock();
      await queryClient.cancelQueries();
      queryClient.clear();
      await navigate({ to: "/", replace: true });
    } catch {
      setSignOutError("Unable to sign out. Check your connection and try Logout again.");
    }
  }

  return (
    <>
      <style>{capturedCSS + "\nhtml, body { line-height: normal; }" + portalCSS}</style>
      <div className="user-portal">
      <AdminProvider portal connected={data.connected} role={data.role} icons={data.icons} titles={{}} go={go}>
        <div id="app">
          {data.secureAccess ? (
            <div role="status" data-testid="secure-access-bar" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "8px 12px", background: "#7c2d12", color: "#ffedd5", fontSize: 12.5, lineHeight: 1.25 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>🔐 Secure Access: you are viewing <b>{data.name}</b>’s dashboard. This visit is not shown in their devices.{signOutError ? ` ${signOutError}` : ""}</span>
              <button type="button" className="btn sm" style={{ width: "auto", margin: 0 }} disabled={leaving} onClick={() => void returnToAdmin()}>{leaving ? "RETURNING…" : "RETURN TO ADMIN"}</button>
            </div>
          ) : null}
          <header className="top">
            <div className="crown"><span className="ei p"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" /></svg></span></div>
            <div className="ttl">Admin Shops</div>
            <div className="pill"><span className="ei"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7a2 2 0 0 1 2-2h12v4" /><path d="M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2z" /><path d="M16 14.5h.01" /></svg></span><BalanceBadge /></div>
            <NotificationBell />
            <button className="burger" aria-label="menu" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}><span className="ei p"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg></span></button>
          </header>
          <main id="view" data-pg={current}><CurrentPage page={current} /></main>
        </div>
        <NotificationPopups />
        <div id="veil" role="presentation" className={drawerOpen ? "on" : ""} onClick={() => setDrawerOpen(false)} />
        <UserDrawer current={current} open={drawerOpen} close={() => setDrawerOpen(false)} go={go} name={data.name} avatar={data.avatar} signOut={() => void signOut()} signOutError={signOutError} />
      </AdminProvider>
      </div>
    </>
  );
}
