import { createServerFn } from "@tanstack/react-start";
import { redirect } from "@tanstack/react-router";
import { setResponseHeader, useSession as openSession } from "@tanstack/react-start/server";
import { z } from "zod";
import { backendFetch, backendUrl } from "./admin-backend.server";
import { readBan } from "./ban";
import { jsonRecord } from "./json";
import {
  originalAdminBottomNavigation,
  originalAdminIcons,
  originalAdminLayout,
  originalAdminNavigation,
  originalAdminTiles,
  originalAdminTitles,
} from "./admin-original-ui.server";

// token is the owner's API server session; it stays inside the encrypted cookie and never reaches browser code.
type AdminSession = { unlocked?: boolean; token?: string; username?: string; role?: string };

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
const adminSession = () => openSession<AdminSession>(getSessionConfig());

// banned: the right password of a banned account; `reason` is what the admin (or the seller, for a sub-seller) wrote.
type UnlockResult = { ok: true } | { ok: false; twoFactor?: true; maintenance?: true; banned?: true; reason?: string; error?: string };

// The maintenance notice is public and changes rarely: reuse it for a few seconds and never let a slow Railway answer
// hold the sign-in page or dashboard open for long (the server still enforces maintenance at sign-in).
let statusCache: { at: number; value: { maintenance: boolean; message: string } } | null = null;
async function readLoginStatus(): Promise<{ maintenance: boolean; message: string }> {
  if (statusCache && Date.now() - statusCache.at < 15000) return statusCache.value;
  const result = await backendFetch("/api/auth/status", { method: "GET", timeoutMs: 2500 });
  if (!result.ok) return statusCache?.value ?? { maintenance: false, message: "" };
  const body = jsonRecord(result.json);
  const message = body["message"];
  const value = { maintenance: Boolean(body["maintenance"]), message: typeof message === "string" ? message : "" };
  statusCache = { at: Date.now(), value };
  return value;
}

// Public maintenance state for the sign-in pages; contains only the admin's public notice.
export const getLoginStatus = createServerFn({ method: "GET" }).handler(async () => readLoginStatus());

// The sign-in page asks this first: someone who is still signed in goes straight to the dashboard instead of seeing the form again.
// Owner's rule: a sign-in lasts 7 days (SESSION_DAYS) and only Logout ends it earlier.
export const getSignInPage = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store");
  const status = await readLoginStatus();
  if (!process.env["SESSION_SECRET"]) return { ...status, signedIn: false };
  const session = await adminSession();
  // During maintenance only the main admin keeps a session; everyone else sees the notice.
  const signedIn = Boolean(session.data.unlocked) && (session.data.role === "admin" || !status.maintenance);
  return { ...status, signedIn };
});

export const unlockAdmin = createServerFn({ method: "POST" })
  .inputValidator((data) =>
    z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(256), code: z.string().max(10).optional(), maintenance: z.boolean().optional() }).parse(data),
  )
  .handler(async ({ data }): Promise<UnlockResult> => {
    setResponseHeader("Cache-Control", "private, no-store");
    if (!process.env["SESSION_SECRET"]) throw new Error("Admin login is not configured");

    if (backendUrl()) {
      // The API server is the single source of truth for passwords, 2FA and managers.
      const result = await backendFetch("/api/auth/login", {
        method: "POST",
        bearerLogin: true,
        body: { username: data.username.trim(), password: data.password, ...(data.code ? { code: data.code.trim() } : {}), ...(data.maintenance ? { maintenance: true } : {}) },
      });
      if (!result.ok) {
        if (result.status === 401 && result.error === "Incorrect authentication code") return { ok: false, twoFactor: true, error: "Incorrect code. Try again." };
        if (result.status === 401 || result.status === 400) return { ok: false };
        if (result.status === 503) return { ok: false, maintenance: true, error: result.error };
        if (result.status === 403) {
          const ban = readBan(result.body);
          if (ban) return { ok: false, banned: true, reason: ban.reason };
        }
        if (result.status === 403 || result.status === 404) return { ok: false, error: result.error };
        if (result.status === 429) return { ok: false, error: "Too many attempts. Wait a few minutes and try again." };
        return { ok: false, error: "The server could not be reached. Try again." };
      }
      const body = jsonRecord(result.json);
      const token = body["token"], username = body["username"], role = body["role"];
      if (body["twoFactorRequired"]) return { ok: false, twoFactor: true };
      if (!body["ok"] || typeof token !== "string" || !token) return { ok: false };
      const session = await adminSession();
      await session.update({ unlocked: true, token, username: typeof username === "string" ? username : "admin", role: typeof role === "string" ? role : "admin" });
      return { ok: true };
    }

    // Railway is the sole authentication authority; never open a local fallback dashboard.
    return { ok: false, error: "Your Railway server is not connected yet." };
  });

export const lockAdmin = createServerFn({ method: "POST" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store");
  const session = await adminSession();
  const token = session.data.token;
  // Clear the cookie first so Logout feels instant; the Railway session is ended with a short cap, never blocking the user for long.
  await session.clear();
  if (token) await backendFetch("/api/auth/logout", { method: "POST", token, body: {}, timeoutMs: 3000 });
  return { ok: true as const };
});

export const getAdminDashboardData = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store");
  const session = await adminSession();
  if (!session.data.unlocked) throw redirect({ to: "/" });
  const name = session.data.username ?? "admin";
  const role = session.data.role ?? "admin";
  const user = role === "user";
  // Shop users and managers are signed out while maintenance is on; only the main admin stays.
  if (role !== "admin" && session.data.token && (await readLoginStatus()).maintenance) {
    await session.clear();
    throw redirect({ to: "/" });
  }
  // The watermark artwork carries the signed-in name. Admin navigation/markup is never sent to a shop user.
  const mark = (value: string) => value.replaceAll("%3Eadmin%3C", `%3E${encodeURIComponent(name)}%3C`);
  return {
    title: user ? "My Shop" : role === "manager" ? "Manager" : originalAdminLayout.title,
    name,
    role,
    avatar: name.slice(0, 1).toUpperCase(),
    wmMain: mark(originalAdminLayout.wmMain),
    wmPrice: mark(originalAdminLayout.wmPrice),
    connected: Boolean(session.data.token),
    // Public seller API address for the user's API documentation; not a secret.
    apiBase: `${(process.env["BACKEND_URL"] ?? "").replace(/\/+$/, "")}/api/v1`,
    icons: originalAdminIcons,
    titles: user ? {} : originalAdminTitles,
    tiles: user ? "" : originalAdminTiles,
    navigation: user ? {} : originalAdminNavigation,
    bottomNavigation: user ? {} : originalAdminBottomNavigation,
  };
});

// Every dashboard read and write goes through here: the session is checked, then the call is passed to the API server.
export const adminApi = createServerFn({ method: "POST" })
  .inputValidator((data) =>
    z
      .object({
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        path: z.string().max(200).regex(/^(\/[a-zA-Z0-9-]+)+$/),
        query: z.record(z.string().max(40), z.string().max(200)).optional(),
        body: z.unknown().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true; json: string } | { ok: false; status: number; error: string }> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const session = await adminSession();
    if (!session.data.unlocked) return { ok: false, status: 401, error: "Sign in again." };
    if (session.data.role === "user") return { ok: false, status: 403, error: "Admin account required." };
    if (!session.data.token) return { ok: false, status: 503, error: "The server is not connected yet." };
    const search = data.query && Object.keys(data.query).length ? `?${new URLSearchParams(data.query).toString()}` : "";
    const result = await backendFetch(`/api/admin${data.path}${search}`, {
      method: data.method,
      token: session.data.token,
      ...(data.method === "GET" ? {} : { body: data.body ?? {} }),
    });
    if (result.ok) return { ok: true, json: result.json };
    if (result.status === 401) await session.clear();
    return { ok: false, status: result.status, error: result.error };
  });

// The browser never chooses a user id: the verified session selects both this route group and its database records.
export const portalApi = createServerFn({ method: "POST" })
  .inputValidator((data) =>
    z.object({
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      path: z.string().max(200).regex(/^(\/[a-zA-Z0-9-]+)+$/),
      query: z.record(z.string().max(40), z.string().max(200)).optional(),
      body: z.unknown().optional(),
    }).parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true; json: string } | { ok: false; status: number; error: string }> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const session = await adminSession();
    if (!session.data.unlocked) return { ok: false, status: 401, error: "Sign in again." };
    if (session.data.role !== "user") return { ok: false, status: 403, error: "User account required." };
    if (!session.data.token) return { ok: false, status: 503, error: "The server is not connected yet." };
    const search = data.query && Object.keys(data.query).length ? `?${new URLSearchParams(data.query).toString()}` : "";
    const result = await backendFetch(`/api/me${data.path}${search}`, {
      method: data.method,
      token: session.data.token,
      ...(data.method === "GET" ? {} : { body: data.body ?? {} }),
    });
    if (result.ok) return { ok: true, json: result.json };
    if (result.status === 401) await session.clear();
    return { ok: false, status: result.status, error: result.error };
  });
