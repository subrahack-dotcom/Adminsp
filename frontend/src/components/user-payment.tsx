import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, RefreshCw, Wallet, X } from "lucide-react";
import { useEffect, useState } from "react";
import { money, useAdmin } from "@/components/admin/core";
import { PortalIcon as Ei } from "./user-portal-icons";

export type PayOrder = {
  id: string; status: "pending" | "paid" | "held" | "expired" | "cancelled"; pay_cents: string; credit_cents: string; inr: string;
  upi_id: string; upi_intent: string; qr_url: string; expires_at: string; balance_cents?: string;
  /** The gateway's own payment page, used when it gave no QR. */
  pay_url?: string;
};
/** The rupee amount the bank transfer must carry, as the gateway fixed it: "₹300", or "₹300.01" when it is not whole. */
export function upiAmount(inr: string) {
  const value = Number(inr);
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;
}
/** Time left to pay as "9:05"; empty once the time is over or unknown. */
export function timeLeft(expiresAt: string, now: number) {
  const seconds = Math.floor((new Date(expiresAt).getTime() - now) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
const STATUS: Record<PayOrder["status"], string> = { pending: "Waiting for your payment", paid: "Payment received", held: "Payment received - waiting for your seller", expired: "This order has expired", cancelled: "Order cancelled" };

/** Full-screen UPI payment: shows the gateway's QR and keeps asking the server until the money is confirmed. */
/** `path` is where the order lives on the server: the shop's own payments, or a sub-seller's payments to their seller. */
export function PaymentScreen({ order: opened, onClose, path = "/payments" }: { order: PayOrder; onClose: () => void; path?: string }) {
  const { call, toast } = useAdmin();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const live = useQuery({
    queryKey: ["portal-payment", opened.id],
    queryFn: () => call<PayOrder>("GET", `${path}/${opened.id}`),
    refetchInterval: (query) => (query.state.data && !["pending", "held"].includes(query.state.data.status) ? false : 2000),
    retry: false,
  });
  const order = live.data ?? opened;
  const paid = order.status === "paid";
  const waiting = order.status === "pending";
  // The last check did not get an answer: the screen says so instead of looking as if nothing was paid.
  const unanswered = live.isError || live.isRefetchError;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);
  const left = timeLeft(order.expires_at, now);
  useEffect(() => {
    if (paid) void queryClient.invalidateQueries({ queryKey: ["portal"] });
  }, [paid, queryClient]);
  async function cancel() {
    setBusy(true);
    try { await call("POST", `${path}/${order.id}/cancel`); } catch { /* Closing is still safe: nothing is charged by cancelling. */ }
    onClose();
  }
  async function copy() {
    try { await navigator.clipboard.writeText(order.upi_id); toast("UPI ID copied", "ok"); } catch { toast("Could not copy. Select the UPI ID and copy it.", "bad"); }
  }
  const rupees = upiAmount(order.inr);
  return (
    <div className="pay-screen" role="dialog" aria-modal="true" aria-label="Complete your payment">
      <header className="top">
        <button className="burger" aria-label="Close payment" onClick={() => { if (order.status === "pending") setAsking(true); else onClose(); }}><X aria-hidden="true" /></button>
        <div className="ttl">Complete your payment</div>
      </header>
      <div className="pay-body">
        <div className={`pay-status ${order.status}`} role="status"><i aria-hidden="true" />{STATUS[order.status]}</div>
        <div className="pay-sum">Pay <b>{rupees}</b> <span aria-hidden="true">→</span> you get <b className="g">{money(order.credit_cents)}</b></div>
        {order.status === "pending" ? (
          <>
            <div className="pay-qr">
              <span className="c tl" /><span className="c tr" /><span className="c bl" /><span className="c br" />
              <div className="pay-qr-card">{order.qr_url ? <img src={order.qr_url} alt={`UPI QR code to pay ${rupees}`} width={260} height={260} /> : order.pay_url ? <a href={order.pay_url} target="_blank" rel="noreferrer" style={{ color: "#150c05", fontWeight: 800, padding: 16 }}>Open the payment page</a> : null}</div>
              <div className="pay-qr-tag">Scan with any UPI app</div>
            </div>
            <div className="pay-upi">
              <div><small>UPI ID</small><b data-testid="pay-upi-id">{order.upi_id || "—"}</b></div>
              <button onClick={() => void copy()} disabled={!order.upi_id}><Ei n="copy" /> Copy</button>
            </div>
            <div className="pay-exact">Pay exactly <b>{rupees}</b> - do not change the amount.</div>
          </>
        ) : null}
        <div className={`pay-steps ${order.status}`} aria-hidden="true">
          <div className="on"><i><Wallet /></i><b>Scan and pay</b></div>
          <div className={paid ? "on" : ""}><i><RefreshCw /></i><b>We detect it</b></div>
          <div className={paid ? "on" : ""}><i><CircleCheck /></i><b>Balance added</b></div>
        </div>
        {order.status === "pending" ? (
          <>
            {left ? <p className="pay-note pay-left">Time left to pay: <b>{left}</b></p> : null}
            <p className="pay-note">Your balance updates by itself, usually within a minute. Keep this screen open.</p>
            {unanswered ? <p className="pay-note pay-warn" role="alert">We could not check your payment just now. If you have paid, do not pay again - we keep checking.</p> : null}
            <button className="pay-recheck" disabled={live.isFetching} onClick={() => void live.refetch()}>{live.isFetching ? "Checking…" : "I have paid - check now"}</button>
            <button className="pay-cancel" disabled={busy} onClick={() => setAsking(true)}>Cancel this order</button>
          </>
        ) : (
          <>
            <p className="pay-note">{paid ? `${money(order.credit_cents)} was added to your balance.` : order.status === "held" ? "Your payment arrived. Your seller has to add balance to their wallet; your balance is added by itself after that." : order.status === "expired" ? "No payment was detected in time. Start a new order to try again." : "Nothing was added to your balance."}</p>
            <button className="btn pay-done" onClick={onClose}>{paid ? "Done" : "Back"}</button>
          </>
        )}
      </div>
      {asking && order.status === "pending" ? (
        <div className="pay-confirm-veil" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !busy) setAsking(false); }}>
          <div className="pay-confirm" role="alertdialog" aria-modal="true" aria-labelledby="pay-confirm-title" aria-describedby="pay-confirm-text">
            <h4 id="pay-confirm-title">Cancel this payment?</h4>
            <p id="pay-confirm-text">If you have already paid, do not cancel. Your balance is added automatically within a minute.</p>
            <div className="pay-confirm-row">
              <button className="keep" autoFocus disabled={busy} onClick={() => setAsking(false)}>Keep waiting</button>
              <button className="yes" disabled={busy} onClick={() => void cancel()}>Yes, cancel</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
