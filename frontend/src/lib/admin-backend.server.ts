// Talks to the owner's own API server (server/, deployed on Railway). Runs only on the server.
// `body` is the server's raw refusal, for the few callers that need more than its message; never show it as-is.
export type BackendResult = { ok: true; status: number; json: string } | { ok: false; status: number; error: string; body?: string };

export function backendUrl(): string | null {
  const value = process.env["BACKEND_URL"];
  return value ? value.replace(/\/+$/, "") : null;
}

export async function backendFetch(
  path: string,
  options: { method: string; token?: string; body?: unknown; bearerLogin?: boolean; timeoutMs?: number },
): Promise<BackendResult> {
  const base = backendUrl();
  if (!base) return { ok: false, status: 503, error: "The server is not connected yet." };
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
  if (options.bearerLogin) headers["X-Session-Mode"] = "bearer";
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: options.method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
    });
  } catch {
    return { ok: false, status: 0, error: "The server could not be reached. Try again." };
  }
  const text = await response.text();
  if (response.ok) return { ok: true, status: response.status, json: text || "null" };
  let error = "The request could not be completed.";
  try {
    const parsed = JSON.parse(text) as { error?: unknown; fields?: { field?: string; message?: string }[] };
    if (typeof parsed.error === "string") error = parsed.error;
    const field = parsed.fields?.[0];
    if (field?.message) error = `${error}: ${field.field ? `${field.field} - ` : ""}${field.message}`;
  } catch {
    // Keep the generic message; never surface raw server output.
  }
  return { ok: false, status: response.status, error, ...(text ? { body: text } : {}) };
}
