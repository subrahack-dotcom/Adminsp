# Roadmap

Imported from archive-to-app-5600926b-main_1.zip on 2026-12-31. Migration record: `.lovable/migrate-external-project/ledger.json`. Older notes: `docs/handoff/` and `server/docs/` (unverified).

- [x] 1. Mobile browser check of the Products screen (2026-12-31): kept stock, own plan on a shop product and saved-keys flow passed; no bugs; website and server tests and oxlint pass.
- [ ] 2. Build and verify `admin-shops_v3.zip` (`frontend/` + `server/`) in Files.
- [ ] 3. Waiting on owner: BACKEND_URL and GROQ_API_KEY; then check live screens (Admin Alert design, Emoji design Save changes, checkerboard tiles, product name and colour, `{e<n>}` picker and preview, kept stock).
- [ ] 4. Waiting on owner: database copy. The old database refused connections (quota). SHOP_DB_CHECK_URL and NEW_SHOP_DB_URL are not saved in this project. When it opens: stop the server, pg_dump/pg_restore from direct (non-pooler) addresses, compare every table's row count, owner switches DATABASE_URL on Railway, remove both temporary secrets. New database is on Neon: Free plan's 100 CU-hours last about 17 days with an always-on server.
- [ ] 5. Waiting on owner: deploy `server/` first (migrations 082, 083), then `frontend/`; Telegram checks; check `REZZX NONROOT + IOS` old keys; publish and connect the domain. No product, plan or bot deletion until all keys are confirmed.
