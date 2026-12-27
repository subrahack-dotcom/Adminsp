# Roadmap
Imported from admin-shops-updated-2026-12-27_1.zip on 2026-12-27 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/`. Migration record: `.lovable/migrate-external-project/ledger.json`.
Decided (owner, confirmed 2026-12-27): data, accounts and bots stay on the owner's Railway server.
- [ ] Owner replaces BACKEND_URL with the server's current Railway address: the one saved on 2026-12-27 answers "Application not found" at /health (Railway has no app there). SESSION_SECRET is new, so everyone signs in again.
- [ ] Owner signs in with a real account, to confirm the signed-in screens against the live server. Not tried: needs their password.
- [ ] Owner redeploys `server/` on Railway so the live server matches this code (now version `2026-12-27.fam-checks-1`, migrations up to 077). Until then the FamGateway payment fix of 2026-12-27 (3-second checks, "payment being checked" message, reasons in the log and admin alert) is not live, and the new "Default margin for all sub-sellers" box on Sub-Sellers says it could not be loaded. `server/bun.lock` was regenerated here (a few patch-level differences from the archive). 
- [ ] Owner tries one real payment and one bot message. Not tried here: live money and customers.
- [ ] Owner publishes and points the domain here.
- [ ] Carried from the archive's notes, not asked for yet: a shop product deleted or hidden in the main shop should show Maintenance in the bot instead of disappearing.
- [ ] Owner sends one real FamGateway check reply or the Railway log line `bot_deposit_check_unanswered` / `bot_deposit_unmatched` for a stuck payment, to confirm the cause of the 2026-12-27 report (the fix follows the gateway's documentation, not a real reply).
