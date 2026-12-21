import { isRecord } from "./json";

// Browser push for the notifications under the bell. Mirrors the routes and the subscribe body in server/src/push.js; change both together.
export const PUSH_WORKER = "/push-sw.js";
/** Under a bell's own address: `/notifications/push` for a shop user, `/inbox/push` for the main admin. */
export const pushPath = (bell: string) => `${bell}/push`;

/** on/off: this browser, for the signed-in account. blocked: the person refused in the browser. unsupported: the browser cannot do it. */
export type PushState = "checking" | "unsupported" | "blocked" | "off" | "on";
export function pushSupport(has: { worker: boolean; manager: boolean; permission: string | null }): "ok" | "unsupported" | "blocked" {
  if (!has.worker || !has.manager || has.permission === null) return "unsupported";
  return has.permission === "denied" ? "blocked" : "ok";
}
export const pushNote = (state: PushState): string =>
  state === "on" ? "On for this browser. Every notification also comes as a push, even when this site is closed."
  : state === "off" ? "Off for this browser. Turn it on to get every notification as a push, even when this site is closed."
  : state === "blocked" ? "Notifications are blocked for this site in your browser. Allow them in the browser's site settings, then try again."
  : state === "unsupported" ? "This browser cannot show push notifications. Use Chrome on Android or on a computer."
  : "Checking…";

/** The server's public key as the bytes the browser asks for. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=");
  const raw = atob(base64), bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, i) => value === b[i]);

export type PushBody = { endpoint: string; p256dh: string; auth: string };
/** What is sent to the server from a browser subscription (`subscription.toJSON()`), or null when it is not complete. */
export function subscriptionBody(json: unknown): PushBody | null {
  if (!isRecord(json)) return null;
  const endpoint = json["endpoint"], keys = json["keys"];
  if (typeof endpoint !== "string" || !endpoint || !isRecord(keys)) return null;
  const p256dh = keys["p256dh"], auth = keys["auth"];
  return typeof p256dh === "string" && p256dh && typeof auth === "string" && auth ? { endpoint, p256dh, auth } : null;
}
