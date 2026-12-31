# Roadmap

Imported from project-revival-78773d07-main.zip on 2026-12-30 (website at the root, `server/` beside it). Migration record: `.lovable/migrate-external-project/ledger.json`. Older notes: `docs/handoff/` (unverified).

Decided (owner, 2026-12-30): data, accounts and bots stay on the owner's own server.
- [ ] Owner adds BACKEND_URL and GROQ_API_KEY in Project Settings → Secrets (both unset, 2026-12-30).
- [ ] After that: check against the real server: Admin Alert design, Emoji design Save changes, checkerboard tiles, product name and colour, Broadcast/Notify `{e<n>}` picker and preview.
- [ ] Owner deploys `server/` (includes migration 082), then live Telegram check: product name and colour surviving auto-load, maintenance button label, broadcast speed and 429 retry on a large list, emoji Save changes.
- [ ] After the server is updated: the bot owner who reported missing own stock opens Bot → Manage my shop → Products and checks "Saved keys without a plan"; if it is absent, get the bot name, plan and Logs.
- [ ] Owner publishes and points the domain here.
- [ ] Copy the shop database to a new one (asked 2026-12-30). Blocked: the old database (Neon, `SHOP_DB_CHECK_URL`) refuses every connection, reads included, until the owner upgrades it or its billing period renews. The new one (`NEW_SHOP_DB_URL`) is reachable, empty, PostgreSQL 18, but also on Neon. When it opens: stop the server, pg_dump/pg_restore from the direct (non-pooler) addresses, compare row counts of every table, then the owner changes `DATABASE_URL` on Railway and both temporary secrets are removed.
