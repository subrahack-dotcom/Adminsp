import { useCallback, useEffect, useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { ADMIN_INBOX_BASE, NOTICES_BASE } from "@/lib/notifications";
import { PUSH_WORKER, keyBytes, pushNote, pushPath, pushSupport, sameBytes, subscriptionBody, type PushState } from "@/lib/push";

const support = () =>
  pushSupport({ worker: "serviceWorker" in navigator, manager: "PushManager" in window, permission: "Notification" in window ? Notification.permission : null });
const current = async () => (await navigator.serviceWorker.getRegistration(PUSH_WORKER))?.pushManager.getSubscription() ?? null;

const ASK_CSS = `.push-ask { text-align: center; }
.push-ask .push-sym { width: 76px; height: 76px; margin: 4px auto 12px; display: grid; place-items: center; border-radius: 50%; font-size: 40px; line-height: 1; background: rgba(245,158,11,.22); border: 2px solid #f59e0b; box-shadow: rgba(245,158,11,.55) 0 0 22px; animation: push-ring 1.6s ease-in-out infinite; }
.push-ask h3 { margin: 0 0 8px; }
.push-ask ul { list-style: none; margin: 12px 0 0; padding: 0; text-align: left; display: grid; gap: 8px; }
.push-ask li { display: flex; gap: 8px; align-items: flex-start; line-height: 1.35; }
.push-ask .btn { width: 100%; margin-top: 10px; }
@keyframes push-ring { 0%, 100% { transform: rotate(0); } 20% { transform: rotate(-12deg); } 40% { transform: rotate(10deg); } 60% { transform: rotate(-6deg); } 80% { transform: rotate(4deg); } }
@media (prefers-reduced-motion: reduce) { .push-ask .push-sym { animation: none; } }`;

/** Our own pop-up before the browser's question: it says what will come and that the next step is the browser's "Allow". */
function AskPush({ onAllow, onLater }: { onAllow: () => void; onLater: () => void }) {
  return (
    <div className="push-ask" data-testid="push-ask">
      <style>{ASK_CSS}</style>
      <div className="push-sym" aria-hidden="true">🔔</div>
      <h3>Allow notifications</h3>
      <div className="note">Get every update on this device, even when the site is closed.</div>
      <ul>
        <li><span aria-hidden="true">💰</span><span>Price goes up or down</span></li>
        <li><span aria-hidden="true">🆕</span><span>A new product is added</span></li>
        <li><span aria-hidden="true">📢</span><span>Messages and other alerts</span></li>
      </ul>
      <div className="note" style={{ marginTop: 12 }}>Your browser will ask next. Tap <b>Allow</b> there.</div>
      <button className="btn" onClick={onAllow}>✅ ALLOW</button>
      <button className="btn ghost" onClick={onLater}>NOT NOW</button>
    </div>
  );
}

/**
 * Lets the signed-in person allow browser push on this device. A button, not a saved switch: the browser asks for its
 * permission only on a tap, and the answer belongs to this browser alone. Hidden while the shop's server does not know push yet.
 */
export function PushCard() {
  const { call, toast, portal, openModal, closeModal } = useAdmin();
  const base = pushPath(portal ? NOTICES_BASE : ADMIN_INBOX_BASE);
  const info = useAdminQuery<{ key: string }>(base);
  const key = info.data?.key;
  const [state, setState] = useState<PushState>("checking");
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (): Promise<PushState> => {
    const can = support();
    if (can !== "ok") return can;
    const body = subscriptionBody((await current())?.toJSON());
    if (!body) return "off";
    // The browser may be subscribed for another account that used it before: only the server knows whose it is.
    return (await call<{ on: boolean }>("POST", `${base}/check`, { body: { endpoint: body.endpoint } })).on ? "on" : "off";
  }, [base, call]);
  useEffect(() => {
    if (!key) return;
    let live = true;
    void (async () => {
      const found = await check().catch((): PushState => "off");
      if (live) setState(found);
    })();
    return () => { live = false; };
  }, [key, check]);
  if (!key) return null;

  const job = async (work: () => Promise<PushState>, done: (next: PushState) => string | null) => {
    setBusy(true);
    try {
      const next = await work();
      setState(next);
      const message = done(next);
      if (message) toast(message);
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : "Notifications could not be changed. Try again.", "bad");
    } finally {
      setBusy(false);
    }
  };
  const turnOn = () => job(async () => {
    const can = support();
    if (can === "unsupported") return can;
    if ((await Notification.requestPermission()) !== "granted") return "blocked";
    await navigator.serviceWorker.register(PUSH_WORKER);
    const ready = await navigator.serviceWorker.ready;
    const wanted = keyBytes(key);
    let sub = await ready.pushManager.getSubscription();
    // A subscription made for another server key cannot be used: start again.
    const used = sub?.options.applicationServerKey;
    if (sub && !(used && sameBytes(new Uint8Array(used), wanted))) { await sub.unsubscribe(); sub = null; }
    sub ??= await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
    const body = subscriptionBody(sub.toJSON());
    if (!body) throw new Error("This browser did not give a notification address. Try again.");
    await call("POST", base, { body });
    return "on";
  }, (next) => (next === "on" ? "Notifications are on for this browser" : next === "blocked" ? "Your browser did not allow notifications for this site" : null));
  const turnOff = () => job(async () => {
    const sub = await current();
    const body = subscriptionBody(sub?.toJSON());
    if (body) await call("POST", `${base}/off`, { body: { endpoint: body.endpoint } });
    await sub?.unsubscribe();
    return "off";
  }, () => "Notifications are off for this browser");

  return (
    <div className="card" data-testid="push-card">
      <h3>🔔 Browser notifications</h3>
      <div className="note" role="status">{pushNote(state)}</div>
      {state === "on" ? <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => void turnOff()}>TURN OFF ON THIS BROWSER</button> : null}
      {state === "off" || state === "blocked" ? <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => openModal(<AskPush onAllow={() => { closeModal(); void turnOn(); }} onLater={closeModal} />)}>ALLOW NOTIFICATIONS</button> : null}
    </div>
  );
}
