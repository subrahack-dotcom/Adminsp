// Keeps an open page honest: it signs out when the sign-in ended elsewhere and picks up a new release by itself.
export type Live = { build: string; signedIn: boolean };
export const LIVE_EVERY_MS = 60_000;
export const RELOAD_GAP_MS = 5 * 60_000;
/** Writes still on their way to the server; a page never reloads over one. */
export const inFlight = { count: 0 };

export function parseLive(value: unknown): Live | null {
  if (typeof value !== "object" || value === null) return null;
  const build: unknown = Reflect.get(value, "build"), signedIn: unknown = Reflect.get(value, "signedIn");
  return typeof build === "string" && typeof signedIn === "boolean" ? { build, signedIn } : null;
}

/** seenBuild: the release this page first saw (null before the first answer).
 *  signin: an open dashboard whose sign-in ended goes to the sign-in page. update: a newer release is live. */
export function liveAction(live: Live, seenBuild: string | null, onDashboard: boolean): "signin" | "update" | "stay" {
  if (onDashboard && !live.signedIn) return "signin";
  if (seenBuild !== null && live.build !== seenBuild) return "update";
  return "stay";
}

/** A reload for a new release happens at most once every few minutes, so two releases live side by side never loop a page. */
export function mayReload(lastReloadAt: number | null, now: number): boolean {
  return lastReloadAt === null || now - lastReloadAt >= RELOAD_GAP_MS;
}
