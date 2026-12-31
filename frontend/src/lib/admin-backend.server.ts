import { clientDevice } from "./client-device.server";
import { isRecord, jsonRecord } from "./json";

// Talks to the owner's own API server (server/, deployed on Railway). Runs only on the server.
// `body` is the server's raw refusal, for the few callers that need more than its message; never show it as-is.
export type BackendResult = { ok: true; status: number; json: string } | { ok: false; status: number; error: string; body?: string };

export const BACKEND_TIMEOUT_MS = 65000;

export function backendUrl(): string | null {
  const value = process.env["BACKEND_URL"];
  return value ? value.replace(/\/+$/, "") : null;
}

export async function backendFetch(
  path: string,
  options: { method: string; token?: string; body?: unknown; bearerLogin?: boolean; timeoutMs?: number; headers?: Record<string, string> },
): Promise<BackendResult> {
  const base = backendUrl();
  if (!base) return { ok: false, status: 503, error: "The server is not connected yet." };
  const headers: Record<string, string> = { ...options.headers, Accept: "application/json" };
  // With the same WEBSITE_KEY on both sides the API server counts its limits for each visitor instead of for this website as a whole
  // (visitorAddress in server/src/guard.js). It goes to the owner's own server only and never to a browser.
  const websiteKey = process.env["WEBSITE_KEY"], visitor = websiteKey ? clientDevice()["X-Client-IP"] : undefined;
  if (websiteKey && visitor) { headers["X-Website-Key"] = websiteKey; headers["X-Client-IP"] = visitor; }
  if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
  if (options.bearerLogin) headers["X-Session-Mode"] = "bearer";
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: options.method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      // A purchase waits up to 60 seconds for the supplier on the server (UPSTREAM_TIMEOUT_MS); the website must outlast it.
      signal: AbortSignal.timeout(options.timeoutMs ?? BACKEND_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, error: "The server could not be reached. Try again." };
  }
  const text = await response.text();
  if (response.ok) return { ok: true, status: response.status, json: text || "null" };
  let error = "The request could not be completed.";
  try {
    const parsed = jsonRecord(text);
    if (typeof parsed["error"] === "string") error = parsed["error"];
    const fields: unknown = parsed["fields"];
    const first: unknown = Array.isArray(fields) ? fields[0] : undefined;
    const field = isRecord(first) ? first : {};
    const name = field["field"], message = field["message"];
    if (typeof message === "string" && message) error = `${error}: ${typeof name === "string" && name ? `${name} - ` : ""}${message}`;
  } catch {
    // Keep the generic message; never surface raw server output.
  }
  return { ok: false, status: response.status, error, ...(text ? { body: text } : {}) };
}
