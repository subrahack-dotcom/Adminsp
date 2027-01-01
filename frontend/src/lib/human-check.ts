// The owner's domain sits behind Cloudflare, which now and then wants its human check again. A page that is already open
// then gets Cloudflare's check page instead of an answer and every screen fails until a reload. The sign-in cookie is
// untouched, so one full page load lets the check run and the person carries on signed in; nothing is signed out and
// no password is kept.
export const CHECK_RELOAD_GAP_MS = 30_000;
export const CHECK_RELOADING = "Security check needed. The page is reloading...";
export const CHECK_REFRESH = "Security check needed. Refresh the page, then try again.";
const KEY = "shop-human-check-at";

/** Swapped in tests. */
export const humanCheck = { reload: () => window.location.reload() };

/** True when Cloudflare answered with its check page instead of the website. */
export async function isHumanCheck(response: Response): Promise<boolean> {
  if (response.headers.get("cf-mitigated") === "challenge") return true;
  if (response.ok || !(response.headers.get("content-type") ?? "").includes("text/html")) return false;
  try {
    const text = await response.clone().text();
    return text.includes("challenges.cloudflare.com") || text.includes("_cf_chl_opt");
  } catch {
    return false;
  }
}

// Text someone is typing would be lost by a reload.
function typing(): boolean {
  const field = document.activeElement;
  return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== "";
}

/** Reloads the page so the check can run; at most once in a while, and never over text being typed. */
export function passHumanCheck(now = Date.now()): boolean {
  if (typeof window === "undefined" || typing()) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY)) || 0;
    if (last && now - last < CHECK_RELOAD_GAP_MS) return false;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    // Private mode without storage: reload anyway.
  }
  humanCheck.reload();
  return true;
}

/** fetch for every call the open page makes to the website: a check page becomes a reload and a short message, never raw HTML. */
export const checkedFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!(await isHumanCheck(response))) return response;
  throw new Error(passHumanCheck() ? CHECK_RELOADING : CHECK_REFRESH);
};
