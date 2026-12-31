import { useState } from "react";
import { useAdminQuery } from "@/components/admin/core";
import { em } from "./emoji";
import { EmptyBox, LoadError, Loading, rupee } from "./shared";

// What the server sends for one customer (userDetails in server/src/bot/user-details.js).
type Order = { item: string; price_inr: number; status: string; paid_by: string; coupon: string; key: string; guild_id: string; own_stock: boolean; ref: string; note: string; payment_ref: string; created_at: string; settled_at: string | null };
type Payment = { amount_inr: number; status: string; ref: string; created_at: string; paid_at: string | null };
type WalletLine = { amount_inr: number; note: string; by_admin: string | null; created_at: string };
export type UserDetails = {
  user: { user_id: string; name: string; username: string; phone: string; wallet_inr: number; is_reseller: boolean; is_banned: boolean; joined_at: string; custom_prices: number;
    referred_by: { user_id: string; name: string; username: string } | null; referrals: number; ref_balance_inr: number; ref_earned_inr: number };
  totals: { orders: number; delivered: number; refunded: number; spent_inr: number; payments: number; paid: number; paid_inr: number; wallet_lines: number };
  orders: Order[]; payments: Payment[]; wallet: WalletLine[];
  spins: { day: string; prize: string; value: number }[];
  coupons: { code: string; percent: number; used_at: string | null; created_at: string }[];
  tickets: { id: string; status: string; messages: number; created_at: string }[];
  old_admin_log: { action: string; details: string; created_at: string }[];
  limit: number;
};

/** A saved time in Indian time: 08 Dec 2026, 11:42 am */
export const istTime = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) : "-";
};
const ORDER_STATE: Record<string, [string, string]> = { completed: ["DELIVERED", "tag g"], refunded: ["REFUNDED", "tag r"], pending: ["PENDING", "tag p"] };
const PAY_STATE: Record<string, [string, string]> = { paid: ["PAID", "tag g"], expired: ["NOT PAID", "tag r"], pending: ["WAITING", "tag p"] };
const tagOf = (map: Record<string, [string, string]>, status: string) => { const hit = map[status]; return <span className={hit ? hit[1] : "tag p"}>{hit ? hit[0] : status.toUpperCase()}</span>; };
const wrap = { minWidth: 0, overflowWrap: "anywhere" } as const;
const Line = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="sw"><span className="note" style={{ flex: "none" }}>{label}</span><b style={{ ...wrap, fontSize: 13, textAlign: "right" }}>{children}</b></div>;
const More = ({ shown, total, limit }: { shown: number; total: number; limit: number }) => total > shown ? <div className="note" style={{ margin: "0 4px 10px" }}>Showing the newest {Math.min(shown, limit)} of {total}.</div> : null;

const TABS = [["orders", "Orders"], ["payments", "Payments"], ["wallet", "Wallet"], ["more", "More"]] as const;
function Details({ d }: { d: UserDetails }) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("orders");
  const u = d.user, t = d.totals;
  const counts = { orders: t.orders, payments: t.payments, wallet: t.wallet_lines, more: d.spins.length + d.coupons.length + d.tickets.length + d.old_admin_log.length };
  return <>
    <div className="sub"><div className="h" style={wrap}>{em("👤")} {u.name || u.username || u.user_id} {u.is_reseller ? <span className="tag p">Reseller</span> : null}{u.is_banned ? <span className="tag r">Banned</span> : null}</div>
      <Line label="Telegram ID">{u.user_id}</Line>
      <Line label="Username">{u.username ? `@${u.username}` : "-"}</Line>
      <Line label="Mobile number">{u.phone || "Not saved"}</Line>
      <Line label="Joined">{istTime(u.joined_at)}</Line>
      <Line label="Wallet balance">{rupee(u.wallet_inr)}</Line>
      <Line label="Own prices">{u.custom_prices ? `${u.custom_prices} plan${u.custom_prices === 1 ? "" : "s"}` : "None"}</Line></div>
    <div className="sec">Totals</div>
    <div className="sub">
      <Line label="Orders">{t.orders} ({t.delivered} delivered, {t.refunded} refunded)</Line>
      <Line label="Total spent">{rupee(t.spent_inr)}</Line>
      <Line label="Payments">{t.payments} ({t.paid} paid)</Line>
      <Line label="Total paid in">{rupee(t.paid_inr)}</Line></div>
    <div className="sec">Referral</div>
    <div className="sub">
      <Line label="Invited by">{u.referred_by ? `${u.referred_by.name || (u.referred_by.username ? `@${u.referred_by.username}` : "")} (${u.referred_by.user_id})`.trim() : "Nobody"}</Line>
      <Line label="People invited">{u.referrals}</Line>
      <Line label="Referral earned">{rupee(u.ref_earned_inr)}</Line>
      <Line label="Old referral balance (not in wallet)">{rupee(u.ref_balance_inr)}</Line></div>
    <div className="sec">Full history</div>
    <div className="row" style={{ marginBottom: 10, flexWrap: "wrap" }}>{TABS.map(([id, label]) => <button key={id} className={tab === id ? "chip on" : "chip"} style={{ flex: "1 1 40%" }} aria-pressed={tab === id} onClick={() => setTab(id)}>{label} ({counts[id]})</button>)}</div>
    {tab === "orders" ? (d.orders.length ? <><More shown={d.orders.length} total={t.orders} limit={d.limit} />{d.orders.map((o, i) => <div className="sub" key={i}>
      <div className="h" style={wrap}>{o.item} {tagOf(ORDER_STATE, o.status)}</div>
      <div className="st"><span>{rupee(o.price_inr)}</span><span>{o.paid_by === "upi" ? "UPI" : "Wallet"}</span><span>{istTime(o.created_at)}</span>{o.coupon ? <span>Coupon {o.coupon}</span> : null}{o.own_stock ? <span>Own stock</span> : null}</div>
      {o.key ? <Line label="Key">{o.key}</Line> : null}
      {o.guild_id ? <Line label="Guild ID">{o.guild_id}</Line> : null}
      {o.ref ? <Line label="Order number">{o.ref}</Line> : null}
      {o.payment_ref ? <Line label="Payment reference">{o.payment_ref}</Line> : null}
      {o.note ? <Line label="Note">{o.note}</Line> : null}</div>)}</> : <EmptyBox title="No orders" />) : null}
    {tab === "payments" ? (d.payments.length ? <><More shown={d.payments.length} total={t.payments} limit={d.limit} />{d.payments.map((p, i) => <div className="sub" key={i}>
      <div className="h">{rupee(p.amount_inr)} {tagOf(PAY_STATE, p.status)}</div>
      <div className="st"><span>Started {istTime(p.created_at)}</span>{p.paid_at ? <span>Paid {istTime(p.paid_at)}</span> : null}</div>
      {p.ref ? <Line label="Payment reference">{p.ref}</Line> : null}</div>)}</> : <EmptyBox title="No payments" />) : null}
    {tab === "wallet" ? (d.wallet.length ? <><More shown={d.wallet.length} total={t.wallet_lines} limit={d.limit} />{d.wallet.map((w, i) => <div className="sub" key={i}>
      <div className="h" style={{ color: w.amount_inr < 0 ? "var(--bad)" : "var(--ok)" }}>{w.amount_inr < 0 ? "−" : "+"}{rupee(Math.abs(w.amount_inr))}</div>
      <div className="st" style={{ marginBottom: 0 }}><span style={wrap}>{w.note || "Wallet change"}</span><span>{istTime(w.created_at)}</span>{w.by_admin ? <span>By admin {w.by_admin}</span> : null}</div></div>)}</> : <EmptyBox title="No wallet lines" />) : null}
    {tab === "more" ? (counts.more ? <>
      {d.tickets.length ? <><div className="sec">Support tickets</div><div className="sub">{d.tickets.map((k) => <Line key={k.id} label={`${k.id} · ${istTime(k.created_at)}`}>{k.status === "open" ? "Open" : "Closed"} · {k.messages} message{k.messages === 1 ? "" : "s"}</Line>)}</div></> : null}
      {d.coupons.length ? <><div className="sec">Coupons</div><div className="sub">{d.coupons.map((c) => <Line key={c.code} label={`${c.code} · ${c.percent}% off`}>{c.used_at ? `Used ${istTime(c.used_at)}` : "Not used"}</Line>)}</div></> : null}
      {d.spins.length ? <><div className="sec">Daily spins</div><div className="sub">{d.spins.map((s) => <Line key={s.day} label={s.day.slice(0, 10)}>{s.prize === "balance" ? `Won ${rupee(s.value)}` : s.prize === "coupon" ? `Won a ${s.value}% coupon` : "No prize"}</Line>)}</div></> : null}
      {d.old_admin_log.length ? <><div className="sec">Admin actions in the old bot</div><div className="sub">{d.old_admin_log.map((a, i) => <Line key={i} label={istTime(a.created_at)}>{a.action.replaceAll("_", " ")}{a.details ? ` · ${a.details}` : ""}</Line>)}</div></> : null}
    </> : <EmptyBox title="Nothing else saved" />) : null}
  </>;
}

/** One customer's page inside the Users tab: who they are, their money, and their whole history. */
export function UserDetailsPage({ base, userId, onBack }: { base: string; userId: string; onBack: () => void }) {
  const q = useAdminQuery<UserDetails>(`${base}/ctl/users/${userId}/details`);
  return <>
    <div className="row" style={{ marginBottom: 10, alignItems: "center" }}><button className="ib" style={{ flex: "none", height: 40 }} onClick={onBack}>← Back to users</button><b style={{ fontSize: 14 }}>User details</b></div>
    {q.data ? <Details d={q.data} /> : q.error ? <LoadError error={q.error} /> : <Loading />}
  </>;
}
