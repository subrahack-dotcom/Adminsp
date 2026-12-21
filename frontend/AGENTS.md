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
- The website (TanStack Start) sits at the project root; the API server (plain Node + Express + PostgreSQL, with the Telegram bot runtime) sits in `server/` and is deployed outside Lovable. Why: the server needs a long-running process; Lovable builds and publishes only the root.
- The website reaches the API server only from server functions via `BACKEND_URL` (`src/lib/admin-backend.server.ts`); the browser session is an encrypted HTTP-only cookie keyed by `SESSION_SECRET`. Why: backend tokens must never reach browser code.
- Never edit a committed file in `server/src/db/migrations/`; add a new numbered file. Why: the server checks each file's checksum at start.
- Lint with Oxlint (`oxlint.config.ts`); `server/**` is excluded and has its own tests (`node --test` in `server/`, needs a real Postgres).
- Many website rules mirror a server rule ("change both together"); the detailed notes carried over from the source project are in `docs/handoff/source-architecture-notes.md` and `server/docs/source-server-notes.md` (unverified; read before changing money, pricing, bot or supplier logic).
