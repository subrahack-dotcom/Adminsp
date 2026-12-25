import { Ic } from "@/components/icon";
import { CircleDollarSign, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { money, useAction, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { SUB_GATEWAY_NAME, SUB_PAY_INR_PER_USD, rateInUse, rateProblem, subCreditCents, subGateway } from "@/lib/sub-payment";
import { PaymentScreen, upiAmount, type PayOrder } from "./user-payment";

type SellerPayment = {
  gateway: string; api_key: string; rate: string; own_rate?: boolean; admin_rate?: number; ready: boolean; balance_cents: string;
  payments: { id: string; username: string; credit_cents: string; inr: string; status: "paid" | "held"; created_at: string }[];
};

/** The seller's Payment box on Sub-Sellers: their own gateway key and rate, and what sub-sellers paid through it. */
export function SubPaymentCard() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const saved = useAdminQuery<SellerPayment>("/sub-sellers/payment");
  const data = saved.data;
  const [form, setForm] = useState<{ apiKey: string; rate: string } | null>(null);
  useEffect(() => { if (data && !form) setForm({ apiKey: data.api_key, rate: data.rate }); }, [data, form]);
  if (!data || !form) return saved.error ? <div className="card ss-card"><h3><span className="ei"><Wallet aria-hidden="true" /></span> Sub-seller payments</h3><p className="ss-text">This box could not be loaded. If it stays like this, the server has not been updated yet.</p></div> : null;
  const name = SUB_GATEWAY_NAME[subGateway(data)];
  // The rate box shows only when the admin gave this seller the own-rate access; otherwise the admin's rate is charged.
  const ownRate = Boolean(data.own_rate);
  const charged = rateInUse(ownRate, form.rate, data.admin_rate ?? 0);
  async function save() {
    if (!form) return;
    const problem = ownRate ? rateProblem(form.rate) : null;
    if (problem) return toast(problem, "bad");
    const next = await run(() => call<SellerPayment>("PUT", "/sub-sellers/payment", { body: { apiKey: form.apiKey.trim(), ...(ownRate ? { rate: form.rate.trim() } : {}) } }), "Payment saved");
    if (next) setForm({ apiKey: next.api_key, rate: next.rate });
  }
  return (
    <div className="card ss-card" data-testid="sub-payment">
      <h3><span className="ei"><Wallet aria-hidden="true" /></span> Sub-seller payments</h3>
      <p className="ss-text">When a sub-seller adds funds, they pay to <b>your {name}</b> account, and the balance they get is taken from your wallet ({money(data.balance_cents)}). Keep enough balance in your wallet.</p>
      <div className="sw" style={{ marginBottom: 8 }}><div style={{ minWidth: 0 }}><b>{name}</b><div className="note">{data.ready ? "Ready - sub-sellers can pay" : "Details missing - sub-sellers cannot pay yet"}</div></div>
        <span className={`tag ${data.ready ? "g" : "r"}`} style={{ flex: "none" }}>{data.ready ? "Active" : "Not ready"}</span></div>
      <label className="ss-lbl" htmlFor="sub-pay-key">{name} API key</label>
      <input id="sub-pay-key" className="tx" autoComplete="off" autoCapitalize="off" placeholder={`Paste your ${name} key`} value={form.apiKey} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} />
      {ownRate ? (
        <>
          <label className="ss-lbl" htmlFor="sub-pay-rate">Rupees for $1 (₹)</label>
          <input id="sub-pay-rate" className="tx" inputMode="decimal" placeholder={data.admin_rate ? String(data.admin_rate) : "90"} value={form.rate} onChange={(event) => setForm({ ...form, rate: event.target.value })} />
        </>
      ) : null}
      <p className="ss-text">{charged ? <>A sub-seller who pays you {upiAmount(String(SUB_PAY_INR_PER_USD))} ($1) gets {money(subCreditCents(1, charged))} from your wallet{ownRate && !form.rate.trim() ? " (the shop's rate, until you set your own)" : ownRate ? "" : " (the rate is set by the shop)"}.</> : ownRate ? "Set the rupees for $1 so sub-sellers can pay." : "The shop has not set a rupee rate yet, so sub-sellers cannot pay."} To let a sub-seller pay, also switch on <b>Add Funds</b> in their Access.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => void save()}><Ic n="save" /> Save payment</button>
      {data.payments.length ? (
        <>
          <h3 style={{ marginTop: 18 }}><span className="ei"><CircleDollarSign aria-hidden="true" /></span> Payments from sub-sellers</h3>
          {data.payments.map((p) => (
            <div className="sw" key={p.id}>
              <span className="note" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{when(p.created_at)} · {p.username} paid {upiAmount(p.inr)}{p.status === "held" ? " · waiting: add balance to your wallet" : ""}</span>
              <b style={{ flex: "none", color: p.status === "held" ? "var(--bad)" : "var(--ok)" }}>{money(p.credit_cents)}</b>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

type SubFunds = { allowed: boolean; ready: boolean; rate: number; add_funds_map?: string };
export type FundsOffer = { pay: number; bonus: number; get: number };

/**
 * Add Funds for a sub-seller: the same boxes as the shop's own Add Funds (pay $1, get $4), but the money is paid to
 * their seller's QR, never to the shop. `offersFor` and `boxAmount` are the shop page's own, so both pages always match.
 */
export function SubFundsPage({ offersFor, boxAmount }: { offersFor: (map: string | undefined, rate: number) => FundsOffer[]; boxAmount: (cents: number) => string }) {
  const { call, toast } = useAdmin();
  const info = useAdminQuery<SubFunds>("/sub-payments");
  const [amount, setAmount] = useState<number | null>(null);
  const [order, setOrder] = useState<PayOrder | null>(null);
  const [starting, setStarting] = useState(false);
  const data = info.data;
  if (!data) return <div className="note">{info.error ? "Add Funds could not be loaded. Try again in a moment." : "Loading…"}</div>;
  if (!data.allowed) return <div className="note">Add Funds is switched off for your account. Ask your seller to switch it on.</div>;
  if (!data.ready) return <div className="note">Your seller has not set up payments yet. Ask your seller.</div>;
  const offers = offersFor(data.add_funds_map, data.rate);
  const chosen = offers.find((o) => o.pay === amount) ?? offers.find((o) => o.pay === 3);
  async function proceed() {
    if (!chosen) return;
    setStarting(true);
    try { setOrder(await call<PayOrder>("POST", "/sub-payments", { body: { amount: String(chosen.pay) } })); }
    catch (error) { toast(error instanceof Error ? error.message : "The payment could not be started", "bad"); }
    finally { setStarting(false); }
  }
  return (
    <>
      <div className="card generator-card funds">
        <div className="lbl">Select amount</div>
        {offers.length ? <div className="offers">{offers.map((o) => (
          <button key={o.pay} className={chosen === o ? "offer on" : "offer"} aria-pressed={chosen === o} onClick={() => setAmount(o.pay)}>
            {o.bonus > 0 ? <em>+{o.bonus}%</em> : null}
            <span><small>PAY</small><b>{boxAmount(o.pay * 100)}</b></span><i aria-hidden="true">→</i><span><small>GET</small><b className="g">{boxAmount(o.get * 100)}</b></span>
            {chosen === o ? <span className="offer-check" aria-hidden="true">✓</span> : null}
          </button>))}</div> : <div className="note">No amounts set yet.</div>}
        <div className="generator-total col"><div><span>You Pay</span><b>{chosen ? money(chosen.pay * 100) : "—"}</b></div><div><span>You Get</span><b className="g">{chosen ? money(chosen.get * 100) : "—"}</b></div></div>
        <p className="note" style={{ margin: "10px 0" }}>You pay by UPI to your seller. Your balance is added by itself after the payment.</p>
        <button className="btn" disabled={!chosen || starting} aria-busy={starting} onClick={() => void proceed()}>{starting ? "Loading…" : "Proceed to payment"}</button>
      </div>
      {order ? <PaymentScreen order={order} path="/sub-payments" onClose={() => setOrder(null)} /> : null}
    </>
  );
}
