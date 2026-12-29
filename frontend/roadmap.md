# Roadmap

Imported from project-revival-018ea41a-main.zip on 2026-12-29 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/` (unverified, from earlier projects). Migration record: `.lovable/migrate-external-project/ledger.json`.

Decided (owner, 2026-12-29): data, accounts and bots stay on the owner's own server.
- [ ] Owner re-enters BACKEND_URL (the running server's full https address) and GROQ_API_KEY: the values saved 2026-12-29 are not real ones (address unreachable, Groq answers 401).
- [ ] Owner uploads the welcome sound (welcome.mp3): the file is not in the archive and the old pointer does not load here.
- [ ] Owner signs in with a real account to confirm the screens against the live server.
- [ ] Owner redeploys `server/` on their host: needed for the bot payment-check changes of 2026-12-29 (25 s gateway wait, real error details, 8-minute check-and-credit window; plus Your stock on supplier products in the admin panel and Load no longer refilling a price a bot owner removed; `/health` then reports 2026-12-29.your-stock-1).
- [ ] Not checked against the real gateways: the 25 s wait and the 8-minute cutoff were tested with stand-ins only. One slow gateway answer can now hold a round of payment checks for up to 25 s.
- [ ] Owner publishes and points the domain here.
- [ ] Assistant: only reads and proposes price/margin changes; other changes are not connected yet (carried over from the source roadmap).
