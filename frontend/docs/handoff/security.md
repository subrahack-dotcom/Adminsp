# Security and flood protection (2026-12-31)

Checked on a temporary PostgreSQL and a temporary shop. Nothing here has run on the live server yet.

## Fixed in the server (needs a redeploy of `server/`)
- `src/guard.js`, first thing every request meets: 1200 requests a minute per address without a sign-in or API key seen good before, at most 500 unknown requests at once, 300 wrong sign-ins / API keys / bot secrets a minute per address. All in memory. Known sign-ins and keys pass during a flood.
- A caller over a PostgreSQL limit is refused from memory until the window ends; before, every refused call still wrote to the database.
- `/api/v1` and Telegram calls without a well-formed key or secret no longer reach the database.
- The 12 MB bot backup upload was read before anyone was asked who they are. Now the main admin is checked first.
- Dashboard limits (600 a minute) count each signed-in account. Before, all website users shared one address and one limit.
- `/api/webhooks/bot-pay/:id` looks up at most 600 calls a minute, `/pay/:id` 600 per address. A skipped payment call is found by the ordinary check seconds later.
- `src/http-server.js`: headers within 15 seconds, whole request within 30, at most 5000 connections.
- With `WEBSITE_KEY`, per visitor: 40 sign-ins per 15 minutes, 6 new guest complaints an hour, 120 complaint calls a minute.

## Fixed in the website (live after publishing)
- `/api/assistant` asks the shop server whether the admin session is still good before Groq is called; refuses very long chats and unreadable origins.
- The published site cannot be put in another site's frame; `nosniff`, referrer and HTTPS-only headers added.

## Checked, left as it was
CSRF check on server functions; encrypted HTTP-only Secure cookie; tokens stay on the server; maintenance check on every dashboard path; helmet; CORS (`*` never allows cookies); 64 KB body limit; FamGateway signature and exact amount; one credit per order.

## Known and open
- Sixty wrong passwords for one username in 15 minutes close that username's sign-in for the rest of the window, but not for an address that signed in to it in the last 30 days (it keeps its own ten tries). Telling addresses apart needs `WEBSITE_KEY`. Turn on 2FA for the admin.
- Every signed-in seller sees the API server's address on the API page (they need it). It can be hidden only by giving the API its own domain behind Cloudflare.
- Memory limits are per server process and start again after a restart. A large network attack must be stopped before it reaches the server.
- The session cookie is `SameSite=None` because the Lovable preview is a frame; server functions and the assistant check the origin themselves.

## Owner's steps
1. Railway: redeploy `server/`; set `TRUST_REAL_IP=true`; set `WEBSITE_KEY` (same value on the website). Keep PostgreSQL private.
2. Cloudflare: put the API on its own subdomain, proxied; set `BACKEND_URL` and `PUBLIC_URL` to it; then remove the public `up.railway.app` domain so nobody goes around Cloudflare.
3. Do NOT use Bot Fight Mode on that domain: custom rules cannot exempt Telegram, payment calls or API customers from it. Super Bot Fight Mode can be skipped by rule.
4. WAF custom rule (Skip) for `/api/telegram/`, `/api/webhooks/` and `/health`; rate rules on `/api/auth/login` and `/api/public/`. Never a browser challenge on `/api/`.
