# Roadmap

Imported from project-revival-2f2f176f-main.zip on 2026-12-30 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/` (unverified, from earlier projects). Migration record: `.lovable/migrate-external-project/ledger.json`.

Decided (owner, 2026-12-30): data, accounts and bots stay on the owner's own server.
- [ ] Owner enters BACKEND_URL (the running server's full https address) and GROQ_API_KEY (assistant).
- [ ] Owner uploads the welcome sound (the site plays /media/welcome.mp3; not in the archive, sign-in works without it).
- [ ] Owner signs in with a real account to confirm the screens against the live server.
- [ ] Only the server tests `auto-emojis` and `bot-emojis` were run here (25 pass, temporary Postgres, 2026-12-30); the rest of `server/test` was not.
- [ ] Owner redeploys `server/` on their host so Alert design and `{e<n>}` emojis go live.
- [ ] Owner publishes and points the domain here.
