# Roadmap
Imported from project-migration-hub-main.zip on 2026-12-27 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/` (unverified). Migration record: `.lovable/migrate-external-project/ledger.json`.
Decided (owner, 2026-12-27): data, accounts and bots stay on the owner's own server.
- [ ] Owner starts the server or replaces BACKEND_URL: the address saved on 2026-12-27 answers "Application not found" at /health, so sign-in cannot work yet.
- [ ] Owner signs in with a real account to confirm the signed-in screens against the live server.
- [ ] Assistant key (GROQ_API_KEY) saved 2026-12-27; not tried against the live server yet.
- [ ] Owner redeploys `server/` on their host if the live server is older than this code.
- [ ] Owner publishes and points the domain here.
- [ ] Assistant: only reads and proposes price/margin changes; other changes are not connected yet (carried over from the source roadmap).
- [x] Bulk update pricing (2026-12-27): clashing style renamed, Pricing refreshes after Apply (covered by a screen test), tried at phone size against a pretend server only.
