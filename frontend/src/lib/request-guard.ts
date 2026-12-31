// Checks a request makes before any work is done for it, and the protection headers every answer of the website carries.

/** The page that asks must be this very site. A missing, "null" or unreadable origin is not. */
export function sameSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

const MAX_BODY_BYTES = 1_000_000;
export const tooLong = (request: Request): boolean => Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES;

/** Lovable shows its previews inside the editor's frame; the published site and the owner's domain are never framed. */
export function isPreviewHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (/\.(lovableproject(-dev)?\.com)$/.test(host)) return true;
  if (!/\.(lovable\.app|lovable\.dev|gpt-eng\.com|gptengineer\.run)$/.test(host)) return false;
  const first = host.split(".")[0] ?? "";
  return /^(?:id-preview|preview)(?:-[a-z0-9]+)?--.+$/.test(first) || /^live--[0-9a-f-]{36}(?:-thr[_-][a-z0-9]+)?$/.test(first) || /^project--.+-dev$/.test(first);
}

export function protectionHeaders(url: URL): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // Nobody may put the dashboard in a hidden frame and trick a signed-in person into pressing its buttons.
    ...(isPreviewHost(url.hostname) ? {} : { "Content-Security-Policy": "frame-ancestors 'self'", "X-Frame-Options": "SAMEORIGIN", "Strict-Transport-Security": "max-age=31536000" }),
  };
}
/** The same answer with the protection headers added; its body is passed on untouched, so a streamed answer keeps streaming. */
export function protect(response: Response, url: URL): Response {
  const headers = Object.entries(protectionHeaders(url));
  try {
    for (const [name, value] of headers) if (!response.headers.has(name)) response.headers.set(name, value);
    return response;
  } catch {
    // Some answers (a redirect) cannot be changed: a copy can.
    const copy = new Response(response.body, response);
    for (const [name, value] of headers) if (!copy.headers.has(name)) copy.headers.set(name, value);
    return copy;
  }
}
