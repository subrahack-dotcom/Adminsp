import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { checkedFetch } from "@/lib/human-check";
import { inFlight, LIVE_EVERY_MS, liveAction, mayReload, parseLive } from "@/lib/live";

const RELOAD_KEY = "shop-reloaded-at";
// Something the person would lose on a reload: a save on its way, an open pop-up, or text being typed.
function busy(): boolean {
  if (inFlight.count > 0 || document.querySelector("#modal:not(.hide)")) return true;
  const field = document.activeElement;
  return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== "";
}
function reload(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || null;
    if (!mayReload(last, Date.now())) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Private mode without storage: reload anyway.
  }
  window.location.reload();
  return true;
}

/** Asks the website once a minute (and whenever the page is looked at again) whether the sign-in is still good and
 *  whether a new release is live. Signed out elsewhere, password changed or maintenance: back to the sign-in page.
 *  New release: the page reloads by itself as soon as nothing would be lost; until then it offers a button. */
export function LiveWatch() {
  const onDashboard = useLocation({ select: (location) => location.pathname.startsWith("/dashboard") });
  const dashboard = useRef(onDashboard);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => { dashboard.current = onDashboard; }, [onDashboard]);
  useEffect(() => {
    let seen: string | null = null, asking = false, askedAt = 0, update = false, gone = false;
    const tryUpdate = () => { if (busy() || !reload()) setWaiting(true); };
    const ask = async () => {
      if (asking || gone || document.hidden) return;
      asking = true; askedAt = Date.now();
      try {
        const response = await checkedFetch("/api/live", { cache: "no-store", credentials: "same-origin" });
        const live = response.ok ? parseLive(await response.json()) : null;
        if (live && !gone) {
          const action = liveAction(live, seen, dashboard.current);
          seen ??= live.build;
          // A full page load: nothing of the account stays in memory, and the newest release is what opens.
          if (action === "signin") { gone = true; window.location.replace("/"); }
          else if (action === "update") update = true;
        }
      } catch {
        // Offline, a release in progress, or a human check (the page reloads by itself): ask again next time.
      } finally { asking = false; }
      if (update && !gone) tryUpdate();
    };
    const tick = () => { if (update) tryUpdate(); else if (Date.now() - askedAt >= LIVE_EVERY_MS) void ask(); };
    const looked = () => { if (Date.now() - askedAt >= 10_000) void ask(); };
    // An old page asking for a screen file that the new release no longer has.
    const missingFile = () => { update = true; tryUpdate(); };
    void ask();
    const timer = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", looked);
    window.addEventListener("focus", looked);
    window.addEventListener("vite:preloadError", missingFile);
    return () => {
      gone = true; clearInterval(timer);
      document.removeEventListener("visibilitychange", looked);
      window.removeEventListener("focus", looked);
      window.removeEventListener("vite:preloadError", missingFile);
    };
  }, []);
  if (!waiting) return null;
  return (
    <button type="button" className="btn sm live-update" onClick={() => window.location.reload()}>
      New version ready · Update
    </button>
  );
}
