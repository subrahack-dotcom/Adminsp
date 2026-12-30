# Roadmap

Imported from admin-shops-updated-2026-12-30-v18.zip on 2026-12-29 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/` (unverified, from earlier projects). Migration record: `.lovable/migrate-external-project/ledger.json`.

Decided (owner, 2026-12-29): data, accounts and bots stay on the owner's own server.
- [ ] Owner enters BACKEND_URL (the running server's full https address) and GROQ_API_KEY (assistant); SESSION_SECRET was generated 2026-12-29.
- [ ] Owner uploads the welcome sound (the site plays /media/welcome.mp3; the file is not in the archive, sign-in works without it).
- [ ] Owner signs in with a real account to confirm the screens against the live server.
- [ ] Owner redeploys `server/` on their host if this archive's server is newer than the running one (not checked; `/health` reports the running version).
- [ ] Server tests (`node --test` in `server/`, needs a real Postgres) were not run in this project.
- [ ] Owner publishes and points the domain here.
- [ ] Assistant: only reads and proposes price/margin changes; other changes are not connected yet (carried over from the source roadmap).
