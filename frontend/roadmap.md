# Roadmap

Imported from project-migration-hub-e7ecd111-main.zip on 2026-12-31. Items 1-2 were done in the earlier project; items 3-5 are carried over from it. Migration record: `.lovable/migrate-external-project/ledger.json`. Older notes: `docs/handoff/` and `server/docs/` (unverified).

Imported again from `admin-shops_v6.zip` into a new Lovable project on 2026-12-31: `frontend/` is now the project root, `server/` is unchanged.

- [x] 1. Mobile browser check of the Products screen (2026-12-31): kept stock, own plan on a shop product and saved-keys flow passed; no bugs; website and server tests and oxlint pass.
- [x] 2. `admin-shops_v3.zip` (`frontend/` + `server/`) verified and saved in Files (2026-12-31): install, build, 334 website and 350 server tests pass from the unzipped copy.
- [ ] 3. Waiting on owner: BACKEND_URL and GROQ_API_KEY; then check live screens (Admin Alert design, Emoji design Save changes, checkerboard tiles, product name and colour, `{e<n>}` picker and preview, kept stock).
- [ ] 4. Waiting on owner: database copy. The old database refused connections (quota). SHOP_DB_CHECK_URL and NEW_SHOP_DB_URL are not saved in this project. When it opens: stop the server, pg_dump/pg_restore from direct (non-pooler) addresses, compare every table's row count, owner switches DATABASE_URL on Railway, remove both temporary secrets. New database is on Neon: Free plan's 100 CU-hours last about 17 days with an always-on server.
- [ ] 5. Waiting on owner: deploy `server/` first (migrations 082, 083), then `frontend/`; Telegram checks; check `REZZX NONROOT + IOS` old keys; publish and connect the domain. No product, plan or bot deletion until all keys are confirmed.
- [x] 6. Owner confirmed (2026-12-31): data, accounts and bots stay on their own server.
- [x] 7. Fixes named as commit b673d5c (not in this repository's history; its behaviour was found in the imported code): product button color, name/emoji above plans, margin and selling price in step were checked in a browser at 424px on a temporary shop; the other rules by code and tests.
- [x] 8. Security and flood hardening of website and server, with tests. Report and the owner's Railway/Cloudflare steps: `docs/handoff/security.md`.
- [ ] 9. Waiting on owner: redeploy `server/`, then set `TRUST_REAL_IP`, `WEBSITE_KEY` and the Cloudflare steps in `docs/handoff/security.md`.
- [x] 10. `admin-shops_v4.zip` (`frontend/` + `server/`; replaced by v5) replaced v3 in Files: 344 website and 364 server tests pass (2026-12-31). Nothing published or deployed.
- [x] 11. Complaint audit of server, seller, sub-seller and bot paths (2026-12-31), each with a test: hidden products also hidden for sub-sellers; one bot's FamGateway 429 no longer pauses other bots; held sub-seller deposits added by themselves; own keys on supplier plans count no supplier cost in profit; a sub-seller with a waiting order or bot cannot be deleted; strangers' wrong passwords no longer lock out a known address. Needs a redeploy of `server/` (version complaint-fixes-1); no new migration. Packed as `admin-shops_v5.zip`: 344 website and 368 server tests pass.
- [ ] 12. Waiting on owner: a server log line (`bot_deposit_unmatched`, `bot_deposit_check_unanswered`, `payment_unmatched`) of a FamPay payment that was not added; the real gateway has never been reached from here.
- [x] 13. Second audit fixes (2026-12-31): one payment added once; Glory bonus in the sub-seller summary; real visitor address in API and admin logs; password reset stops old API keys; at most 20 working API keys.
- [x] 14. Owner's choice (2026-12-31): a new referral commission goes straight into the customer's bot wallet; referral money from before stays on its own line and the bot owner settles it by hand.
- [x] 15. Items 13-14 tested (344 website, 375 server tests) and packed as `admin-shops_v6.zip` (replaces v5). Needs a redeploy of `server/` (version payment-once-1, migration 084 runs by itself). Not deployed.
- [x] 16. `admin-shops_v6.zip` imported into this project (2026-12-31): 344 website tests pass, build OK, sign-in screen opens. Server tests not run here (need a Postgres).
- [ ] 17. Waiting on owner: answer where data and accounts live (own server is in use), then BACKEND_URL, WEBSITE_KEY and GROQ_API_KEY in this project's secrets; then check sign-in and the live screens.
- [x] 18. Owner confirmed (2026-12-31): data, accounts and bots stay on the owner's own server.
- [x] 19. Bot price never falls with the cost (owner's rule 2026-12-31; cost 50 back to 40 gives 60 again): migration 085, server, website and tests (345 website, 377 server tests pass). Packed as `admin-shops_v7.zip` (replaces v6).
- [ ] 20. Waiting on owner: redeploy `server/` (version bot-min-price-1, migration 085 runs by itself), then the website. Not deployed or published.
- [x] 21. Database copy (owner's request 2026-12-31): Settings card with two connection strings and one button copies a whole PostgreSQL database into another, by hand only, with progress; never into the shop's own database (`server/src/db-copy.js`, `src/components/admin/database-copy.tsx`). Tested on a local Postgres 18, not on Neon and not in a signed-in browser. Packed as `admin-shops_v8.zip` (replaces v7).
- [ ] 22. Waiting on owner: redeploy `server/` (version db-copy-1, no new migration), then the website, before the Database copy card works live.
