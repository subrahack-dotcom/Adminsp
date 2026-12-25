import { Ic } from "@/components/icon";
import { useCallback, useEffect, useState } from "react";
import { Modal, useAdmin, useAdminQuery } from "@/components/admin/core";
import { ADMIN_INBOX_BASE, NOTICES_BASE } from "@/lib/notifications";
import { PUSH_WORKER, keyBytes, pushNote, pushPath, pushSupport, sameBytes, subscriptionBody, type PushState } from "@/lib/push";

const support = () =>
  pushSupport({ worker: "serviceWorker" in navigator, manager: "PushManager" in window, permission: "Notification" in window ? Notification.permission : null });
const current = async () => (await navigator.serviceWorker.getRegistration(PUSH_WORKER))?.pushManager.getSubscription() ?? null;

/** Our own pop-up before the browser's question: it says what will come and that the next step is the browser's "Allow". */
function AskPush({ onAllow, onLater }: { onAllow: () => void; onLater: () => void }) {
  return (
    <Modal title="Allow notifications">
      <div data-testid="push-ask">
        <p className="note">Price changes, new products and messages reach this device, even when the site is closed.</p>
        <p className="note" style={{ marginTop: 8 }}>Your browser asks next. Tap <b>Allow</b> there.</p>
        <div className="row" style={{ marginTop: 14 }}><button className="btn ghost sm" onClick={onLater}>Not now</button><button className="btn sm" onClick={onAllow}><Ic n="bell" /> Allow</button></div>
      </div>
    </Modal>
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
      <h3><Ic n="bell" /> Browser notifications</h3>
      <div className="note" role="status">{pushNote(state)}</div>
      {state === "on" ? <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => void turnOff()}>Turn off on this browser</button> : null}
      {state === "off" || state === "blocked" ? <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => openModal(<AskPush onAllow={() => { closeModal(); void turnOn(); }} onLater={closeModal} />)}>Allow notifications</button> : null}
    </div>
  );
}
