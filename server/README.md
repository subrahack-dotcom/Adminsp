# Admin Shops — Railway / PostgreSQL backend

Independent Node.js 22+ service. All backend code, dependencies, migrations and deployment configuration live in `server/`. This service does **not** use Lovable Cloud and does not import the frontend's Worker code.

## Implemented scope

- One shared `admin` login, with the password supplied securely through environment variables. No new individual admin profiles.
- PostgreSQL-backed revocable sessions and login/API request limits; trusted-origin checks, HttpOnly cookies and explicit bearer mode for CLI clients.
- Managed seller records: create, search, update, ban/unban, safe deletion and wallet history. These records do not have individual login credentials yet.
- Products: create, search, update price/stock/visibility, delete.
- Manual deposits: record, approve/reject and credit the wallet exactly once. Approval is an **admin bookkeeping action**, not verification of a real payment.
- Wallet adjustments: exact integer cents, no overdrafts, row locking, audit records, idempotency keys.
- API access tokens: generate, show once, hash at rest, list metadata, revoke, expire; banned users cannot use tokens. A token can read the active catalog only.
- Read-only audit logs and dashboard totals from real rows.
- Versioned SQL migrations with checksums and an advisory lock; graceful server shutdown and public health/readiness endpoints.

## What is not connected yet

The copied frontend remains unchanged: its current login still works, but its sample page controls do **not** call this service. A deployed backend URL is needed before wiring those controls and replacing sample data.

This is new backend code, not adminshops.com's private server source or its live data. No sample sellers, balances or products are seeded. API access tokens are not the purchased licence keys shown on the original Keys/Sales screen. Licence sales, provider catalogs/keys/resets, real payment verification, hosting/bot provisioning, managers/2FA and source integrations need their actual provider contracts and requirements. Settings/rate formulas and those remaining screens are not implemented by these core APIs. No upstream secret is accepted by an arbitrary URL, and no API endpoint claims to provision a bot or charge a payment.

## Railway deployment

### Real API and own-stock orders

Customer purchases use either mapped `upstream` plans or owner-uploaded `stock` plans. In **Sources → Parent Admin Shop**, keep the real API base URL ending in `/api/v1` and a valid write-only token; sync the catalog to include Glory. For own-stock products, choose **Own Stock** as the product source and upload keys for its plan through Stock. Both sources appear in the customer catalog. Other provider sources still require their delivery contracts. Existing completed sales and balances are not rewritten by the migration.

The new `009_orders.sql` migration runs on Railway startup. Each real-API purchase first commits a pending order and customer wallet debit, then calls the real API with that order's UUID as its idempotency key. A timeout, rejection, unreadable answer or missing key keeps the charge and order pending. Replaying the customer's same idempotency key returns that order without sending another purchase. Never use a new key to retry an uncertain purchase.

Own-stock purchases atomically debit the customer wallet, deliver the oldest available uploaded key, record a completed order/sale, and mark that key sold. They never call or debit the real API account. Empty stock rejects before charging; rollback leaves both wallet and stock untouched. Replaying the same idempotency key returns the same key without charging or consuming again.

Owner-only **Pending Orders** appears in Control Center and Key Sales. Verify the real account using the order UUID; Glory launch evidence is read-only. Choose **Keep Pending**, **Mark Completed** (with the delivered key for key products), or **Manual Refund**, with a note and explicit confirmation. Completed/refunded orders cannot be changed; duplicate refunds cannot credit twice. Pending orders do not earn sub-seller bonuses until completed. No background task automatically retries, changes status or refunds.

Customers see orders in **Key History → Your orders** and `/api/v1/orders`. `/generate` returns 202 for pending or 201 for settled results. `/glory?guild_id=...` validates without a purchase; `/glory?id=<local-order-uuid>` and `/glory` return only the caller's Glory orders. Local status/refund decisions are separate from upstream state/refund evidence.

Deploy the updated `server/` service to Railway before testing these controls. Publishing the Lovable frontend alone does not deploy Railway. Then sync the real catalog; real token, stock, balance and delivery checks still require the owner's account. Tests use disposable PostgreSQL schemas and fake provider responses, never production purchases.

1. Connect this repository to a Railway service. Set **Root Directory** to `/server`.
2. Set the Railway config file path to **`/server/railway.json`**; Railway's config path is relative to the repository root, not the service root.
3. Add a **PostgreSQL** service to the same Railway project.
4. In the backend service's Variables, set:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` — replace `Postgres` with your actual PostgreSQL service name |
   | `DATABASE_SSL` | `disable` for Railway private networking; `verify-full` for an external TLS connection |
   | `NODE_ENV` | `production` |
   | `ADMIN_LOGIN_PASSWORD` | Your shared admin password, minimum 12 characters; never put it in Git or chat |
   | `ALLOWED_ORIGINS` | `*` allows every origin for bearer-token API requests without cookie credentials. Add exact HTTPS frontend origins, comma-separated without paths or trailing slashes, to permit cookie sessions for those origins only. |
   | `COOKIE_SAME_SITE` | `none` for cross-site frontend/API; `lax` is preferable with same-site custom domains |
   | `TRUST_REAL_IP` | `true` on Railway: limits are then counted for the caller's real address (`X-Real-IP`, which Railway's public address sets itself). Leave unset on a server people reach directly. |
   | `CLOUDINARY_URL` | Needed for the image above a bot's purchase message: the one line Cloudinary shows as **API environment variable** (`cloudinary://<key>:<secret>@<cloud name>`). Images are kept in that account's `purchase-banners` folder, never in the database. Without it no image can be saved. |
   | `WEBSITE_KEY` | Optional, 32+ random characters, the same value as `WEBSITE_KEY` on the website. Limits are then counted for each website visitor instead of for the website as a whole. |
   | `TRUST_PROXY_HOPS` | Default `0` trusts no forwarded client address. Set a verified proxy-hop count only when your deployment topology is known. |

   `PORT` is provided by Railway; the service listens on `0.0.0.0:$PORT`. No `JWT_SECRET`/`SESSION_SECRET` is needed because random opaque sessions are stored as hashes in PostgreSQL.
5. Deploy. The Dockerfile installs production dependencies using the committed Bun lock. Railway's pre-deploy command runs migrations; startup does not silently rewrite tables. `/health/ready` returns 200 only when the initial migration is recorded.
6. Generate a public backend domain under Networking. Enable PostgreSQL backups before loading important data. Keep PostgreSQL private unless external access is actually required.

For local/external tests, Railway supplies `DATABASE_PUBLIC_URL` only after adding a TCP proxy. Its use can incur network egress charges. Do not paste this connection string in chat. Set it securely in your environment.

Reference: [Railway isolated monorepos](https://docs.railway.com/deployments/monorepo), [Railway PostgreSQL](https://docs.railway.com/databases/postgresql).

## Local development

```sh
cd server
bun install --frozen-lockfile
# Populate a private .env from .env.example or set shell variables securely.
bun run migrate
bun run dev
```

Use `NODE_ENV=development` and an exact HTTP localhost frontend origin for local testing. The local session cookie is Lax/non-Secure; production cookies are always Secure. The server deliberately refuses startup without a real PostgreSQL URL, an admin password and allowed origins. `.env` must remain private; the Docker build excludes it.

TLS is controlled by `DATABASE_SSL` and optional `DATABASE_CA`. SSL query options in `DATABASE_URL` are removed so they cannot silently override certificate verification; explicitly set `DATABASE_SSL=verify-full` for external TLS connections.

## Shop-user dashboard

Active records created under **Users** sign in through the same `POST /api/auth/login` endpoint as admins. A response with `role: "user"` opens the user dashboard. User sessions cannot call `/api/admin/*`; their own routes live under `/api/me/*` and use the verified session user id, never a browser-supplied user id.

The portal shares catalog, purchase, sales, deposit and sub-seller operations with the seller API. Dashboard purchases are recorded as `via: "dashboard"` and do not consume the seller's API rate limit. Users can also list their own balance transactions, create/revoke their own API tokens and change their password.

## API

All `/api/admin/*` endpoints require a verified admin session. Write requests using cookies require an allowlisted `Origin`; this protects against CSRF. CORS does not replace authentication. Requests and responses use JSON, and private responses are `no-store`.

| Method / path | Input / behavior |
| --- | --- |
| `POST /api/auth/login` | `{username:"admin",password}` with allowlisted Origin; sets HttpOnly cookie |
| `GET /api/auth/session` | Current shared admin identity |
| `POST /api/auth/logout` | Revokes caller's session |
| `GET /api/admin/dashboard` | Users/products/pending deposits/today's approved deposits; day uses database timezone (normally UTC) |
| `GET /api/admin/users` | `?q=&page=1&limit=20` |
| `POST /api/admin/users` | `{username,name,email?}`; starts at zero balance |
| `GET /api/admin/users/:id` | Seller record |
| `PATCH /api/admin/users/:id` | Any of `username,name,email,status` (`active` or `banned`) |
| `DELETE /api/admin/users/:id` | Rejects nonzero balance or existing financial/key dependencies; banning preserves history |
| `POST /api/admin/users/:id/balance` | `{amount:"12.34",direction:"credit" or "debit",note,idempotencyKey}` |
| `GET /api/admin/users/:id/transactions` | Paginated wallet history |
| `GET /api/admin/products` | Paginated literal substring search |
| `POST /api/admin/products` | `{name,sku,category?,price:"9.99",stock?,active?}` |
| `GET /api/admin/products/:id` | Product record |
| `PATCH /api/admin/products/:id` | Partial update using the same fields |
| `DELETE /api/admin/products/:id` | Delete product |
| `GET /api/admin/deposits` | Pagination, `q`, optional `status` |
| `POST /api/admin/deposits` | `{userId,amount:"4.25",reference,note?}`; reference unique, status pending |
| `POST /api/admin/deposits/:id/review` | `{status:"approved" or "rejected"}`; identical retry does not credit again |
| `GET /api/admin/keys` | API token metadata only, paginated |
| `POST /api/admin/keys` | `{userId,name,expiresInDays?}`; raw token returned **once** |
| `DELETE /api/admin/keys/:id` | Revoke token |
| `GET /api/admin/logs` | Pagination, literal `q`, optional `action` |
| `GET /api/v1/catalog` | Active products only; API token via `Authorization: Bearer ask_...` |
| `GET /health` | Public liveness, no private details |
| `GET /health/ready` | Public database/migration readiness, no private details |

Money inputs are decimal **strings** with at most two fractional digits; currency is not converted automatically. Output `*_cents` values are integer cents (PostgreSQL bigint fields serialize as strings). Limits: 100 rows/page; 10 login attempts/15 minutes/IP; 300 admin requests/minute/IP; 60 catalog requests/minute/IP. Limits are fixed windows, persisted across replicas. With proxy trust disabled, callers may share a proxy address and therefore a limit. There is no general-purpose purchase API yet.

Idempotency keys must contain 8–100 alphanumeric/underscore/hyphen characters and be unique per wallet operation. An identical retry returns the prior transaction; reusing it with a different user/amount/direction/note returns 409. Password rotation via Railway Variables plus redeploy invalidates previous sessions. Sessions expire after seven days. Login/logout are never automatically retried by this service.

Browser integration should use `fetch(backendUrl + path, {credentials:"include", ...})` from the trusted frontend. Use same-site custom domains or a same-origin server proxy if browser third-party-cookie restrictions prevent cross-site cookies; do not fall back to localStorage for credentials. CLI clients may opt into a returned token using `X-Session-Mode: bearer` during login, then send `Authorization: Bearer <token>`; never log it. A browser login does not return a token.

## Tests

```sh
cd server
bun run test
# Optional: set TEST_DATABASE_URL securely to a disposable real PostgreSQL database.
# TEST_DATABASE_SSL=verify-full for external TLS, if applicable.
bun run test
```

Default tests exercise the Express HTTP API with an in-memory PostgreSQL-compatible test emulator, plus validation and commit/rollback control-flow tests. The emulator is **test-only**, not the deployed datastore; it does not prove real PostgreSQL concurrency, locking or rollback. The real PostgreSQL test is skipped without `TEST_DATABASE_URL`; when supplied, it migrates an isolated temporary schema, checks repeated migrations, concurrent wallet credits/deposit approvals, and forced-audit-failure rollback, then drops that schema. Docker deployment and live Railway behavior must be checked on Railway; no connection or deployment is claimed before that happens.