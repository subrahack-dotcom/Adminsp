<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project architecture
- Layout: the repository root holds only `frontend/` (this folder: the website, deployed on Vercel with Root Directory = `frontend`) and `server/` (the API server, deployed on Railway with Root Directory = `server`). Notes written before the split name paths from the old root: `src/`, `public/`, `docs/`, `HANDOFF.md`, `roadmap.md` are now inside `frontend/`; `server/` is its sibling (`../server/` from here).
- The TanStack Start frontend in `src/` is separate from the Express + PostgreSQL server in `server/`, which is deployed outside Lovable; the frontend reaches it only from server functions via `BACKEND_URL` (`src/lib/admin-backend.server.ts`), so its bearer tokens never reach browser code.
- The browser session is an encrypted HTTP-only cookie keyed by `SESSION_SECRET`; never expose backend tokens to client code.
- Fonts and the welcome sound are plain files in `public/media/` (referenced as `/media/...` in `src/styles/site.css`, `.site-import/captured.css` and `src/lib/login-greeting.ts`), not Lovable asset pointers, because the frontend is deployed on Vercel where `/__l5e/` asset URLs do not exist.
- Vercel deploy: `vercel.json` builds with `NITRO_PRESET=vercel`; keep server code free of Cloudflare-only APIs, and `BACKEND_URL` + `SESSION_SECRET` must be set in Vercel's environment.
- Parent shop margin saves go through `saveMarginAndApply` (`src/lib/source-margins.ts`), which calls the server's apply-margins right after the save, so the rule works on the deployed server without a redeploy.
- A bot's product source is decided by `botLoadSource` (`src/lib/bot-load-source.ts`) in the website and by the same check in `server/src/routes/bot-shop.js`; change both together, since the website must not offer what the server refuses.
- A bot holds one product API key at a time: `apiKeyBoxes` (same file) decides which Payment boxes show, and the settings save in `bot-shop.js` refuses the second key; keep them in step.
- Supplier errors: `upstreamCall` throws `ApiError(status, neutralMessage, detail)`; `errorHandler` shows `detail` only to the main admin. Never put supplier names, ids, cost or raw supplier text in a message or response a non-admin can read.
- Money rules live in `placeOrder` (`server/src/orders.js`): debit before the supplier call, save a generated key before settling (`upstream_state='delivered'` blocks refunds), refuse sales below `cost_cents`. Keep these when changing the order flow.
- `src/routes/dashboard.tsx` lazy-loads the admin and seller dashboards separately so sellers never download admin screens; keep admin-only code out of `user-*.tsx` imports.
- Server tests need a real Postgres: `TEST_DATABASE_URL=... node --test` in `server/` (a throwaway one starts via `nix shell nixpkgs#postgresql`, run as a non-root user).
- Never edit a committed file in `server/src/db/migrations/`: the server checks each file's checksum at start. Add a new numbered file instead.
- Further source-project notes (unverified, carried over from the import): `HANDOFF.md`, `roadmap.md`, `docs/handoff/`.
- The website stays at the project root (Lovable's preview, build and publish read it there); the owner's two-folder layout (`frontend/` + `server/`) is produced as an export: root minus `server/` becomes `frontend/`, with `docs/DEPLOY-VERCEL.md` and `.vercelignore` adjusted. Never move `src/`, `package.json` or the config files into a subfolder here.
