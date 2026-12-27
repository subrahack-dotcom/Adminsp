import { useSession as openSession } from "@tanstack/react-start/server";
import { backendFetch } from "./admin-backend.server";
import { jsonRecord } from "./json";

// token is the owner's API server session; it stays inside the encrypted cookie and never reaches browser code.
// admin: set only while the main admin looks at one user's dashboard through Secure Access; it keeps the admin's own
// session aside so "Return to admin" (or the end of the short access session) brings it back.
export type AdminSession = { unlocked?: boolean; token?: string; username?: string; role?: string; admin?: { token: string; username: string } | null };

/** How long a sign-in lasts without pressing Logout. The API server keeps its own session for the same 7 days (SESSION_MS in server/src/auth.js). */
export const SESSION_DAYS = 7;
function getSessionConfig() {
  return {
    password: process.env["SESSION_SECRET"]!,
    name: "admin-shops-session",
    maxAge: 60 * 60 * 24 * SESSION_DAYS,
    // On Vercel the site is opened directly, so the cookie is never sent from other sites. The Lovable preview runs inside a frame and needs "none".
    cookie: { httpOnly: true, secure: true, sameSite: process.env["VERCEL"] ? ("lax" as const) : ("none" as const), path: "/" },
  };
}
export const adminSession = () => openSession<AdminSession>(getSessionConfig());
export type OpenSession = { data: AdminSession; update: (data: AdminSession) => Promise<unknown>; clear: () => Promise<unknown> };

/** Ends a Secure Access view: the cookie holds the admin's own session again. False when there was none to go back to. */
export async function backToAdmin(session: OpenSession): Promise<boolean> {
  const own = session.data.admin;
  if (!own) return false;
  await session.update({ unlocked: true, token: own.token, username: own.username, role: "admin", admin: null });
  return true;
}
/** The sign-in is over: a Secure Access view goes back to the admin's own session, anyone else is signed out. */
export async function endSession(session: OpenSession): Promise<void> {
  if (!(await backToAdmin(session))) await session.clear();
}

export type LoginStatus = { maintenance: boolean; message: string };
// The maintenance notice is public and changes rarely: reuse it for a few seconds and never let a slow Railway answer
// hold the sign-in page or dashboard open for long (the server still enforces maintenance at sign-in).
let statusCache: { at: number; value: LoginStatus } | null = null;
/** fresh: ask the server now, for a caller that has just been refused. */
export async function readLoginStatus(fresh = false): Promise<LoginStatus> {
  if (!fresh && statusCache && Date.now() - statusCache.at < 15000) return statusCache.value;
  const result = await backendFetch("/api/auth/status", { method: "GET", timeoutMs: 2500 });
  if (!result.ok) return statusCache?.value ?? { maintenance: false, message: "" };
  const body = jsonRecord(result.json);
  const message = body["message"];
  const value = { maintenance: Boolean(body["maintenance"]), message: typeof message === "string" ? message : "" };
  statusCache = { at: Date.now(), value };
  return value;
}

/** Owner's rule: while maintenance is on, shop users and managers are signed out; only the main admin stays.
 *  True when this session was just ended for it. Every dashboard read, write and the open-page check asks this. */
export async function closedForMaintenance(session: OpenSession, fresh = false): Promise<boolean> {
  if (!session.data.unlocked || !session.data.token || (session.data.role ?? "admin") === "admin") return false;
  if (!(await readLoginStatus(fresh)).maintenance) return false;
  await endSession(session);
  return true;
}

// Set once per build in vite.config.ts; a page that sees it change knows a new release is live.
declare const __APP_BUILD__: string | undefined;
export type Live = { build: string; signedIn: boolean };
/** What an open page asks every minute (GET /api/live): is this sign-in still good, and which release is live.
 *  A sign-in ends here when the password changed or the session was removed on the API server (its 401), or for maintenance.
 *  A server that cannot be reached never signs anyone out. */
export async function readLive(): Promise<Live> {
  const build = typeof __APP_BUILD__ === "string" ? __APP_BUILD__ : "dev";
  if (!process.env["SESSION_SECRET"]) return { build, signedIn: false };
  const session = await adminSession();
  if (!session.data.unlocked) return { build, signedIn: false };
  if (await closedForMaintenance(session)) return { build, signedIn: false };
  if (session.data.token) {
    const check = await backendFetch("/api/auth/session", { method: "GET", token: session.data.token, timeoutMs: 4000 });
    if (!check.ok && check.status === 401) {
      await endSession(session);
      return { build, signedIn: false };
    }
  }
  return { build, signedIn: true };
}
