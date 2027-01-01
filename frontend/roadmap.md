# Roadmap

Imported from `admin-shops_v8.zip` on 2026-12-31. Migration record: `.lovable/migrate-external-project/ledger.json`. Earlier history: `docs/handoff/roadmap-before-this-import.md`.

- [x] Website at the project root, shop server in `server/`; 351 website and 381 server tests pass; sign-in, creating a user and buying a key checked in a browser against a temporary server.
- [x] Sample view removed from the website at the owner's request (2027-01-01); the sign-in page and dashboards are as in the owner's archive.
- [x] Owner confirmed (2026-12-31): data, accounts and bots stay on the owner's own server.
- [ ] Waiting on owner: BACKEND_URL (form was closed 2026-12-31; SESSION_SECRET is saved), optional WEBSITE_KEY and GROQ_API_KEY, in this project's secrets; then check live sign-in and screens.
- [ ] Waiting on owner: redeploy `server/` (version notice-channel-1, migrations 086 and 087 run by themselves) before the website is published; then publish and connect the domain.
- [ ] After connecting, not checked from here: Telegram bots, FamGateway/PanelPay payments, supplier loads, assistant answers, browser push.
- [x] Database copy: button that keeps the two connection strings saved; they can be changed (owner, 2026-12-31).
- [x] Premium emojis: unique gradient instead of the checkerboard, every colour of emoji visible (owner, 2026-12-31).
- [x] Products: option to hide chosen products from the shop; an automatic load never shows them again (owner, 2026-12-31).
- [x] Hosted bots: products, prices and the wallet that pays follow the account whose Shop Collection API key is saved in the bot (owner, 2027-01-01).
- [x] Hosted bots: purchase message can be posted in a channel and carry an optional image; second ready-made design (owner, 2027-01-01). Checked with a stand-in for Telegram, not a real channel.
