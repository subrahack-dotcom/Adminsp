# Roadmap
Imported from admin-shops-updated-2026-12-27-v2.zip on 2026-12-27 (website at the root, `server/` beside it). Earlier notes from the source project: `docs/handoff/` (unverified). Migration record: `.lovable/migrate-external-project/ledger.json`.
Decided (owner, 2026-12-27): data, accounts and bots stay on the owner's own server.
- [ ] Owner replaces BACKEND_URL with the server's current public address: the one saved on 2026-12-27 answers "Application not found" at /health (the host has no running app there), so sign-in cannot work yet.
- [ ] Owner signs in with a real account, to confirm the signed-in screens against the live server. Needs their password.
- [ ] Owner redeploys `server/` on their host if the live server is older than this code (migrations up to 077).
- [ ] Owner publishes and points the domain here.
- [ ] Assistant (admin dashboard, 2026-12-27): reads summary, pricing, users, deposits and proposes price/margin changes with Confirm. Owner asked for full authority over everything: other changes (users, balances, products, bots, settings) are not connected yet; add them one typed tool at a time. Runs on Groq with the owner's own key since 2026-12-27 (`GROQ_API_KEY`, optional `GROQ_MODEL`; a host outside Lovable needs both set there too). Tried only against a pretend server, not the owner's.
