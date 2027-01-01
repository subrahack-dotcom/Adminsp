# Roadmap

Imported from `admin-shops_v12.zip` on 2027-01-01 (v8 import: 2026-12-31). Migration record: `.lovable/migrate-external-project/ledger.json`. Earlier history: `docs/handoff/roadmap-before-this-import.md`.

- [x] Website at the project root, shop server in `server/`; 354 website tests pass and the sign-in page opens in this project (2027-01-01). Server tests not run here (need a PostgreSQL).
- [x] Sample view removed from the website at the owner's request (2027-01-01); the sign-in page and dashboards are as in the owner's archive.
- [ ] Asked owner again in this project (2027-01-01): keep data, accounts and bots on the owner's own server, or move to Lovable Cloud. Built as own server until answered.
- [ ] Waiting on owner: BACKEND_URL (SESSION_SECRET is generated in this project), optional WEBSITE_KEY and GROQ_API_KEY, in this project's secrets; then check live sign-in and screens.
- [ ] Waiting on owner: redeploy `server/` (version notice-cloudinary-1, migrations 086 to 088 run by themselves) before the website is published; then publish and connect the domain.
- [ ] After connecting, not checked from here: Telegram bots, FamGateway/PanelPay payments, supplier loads, assistant answers, browser push.
- [x] Database copy: button that keeps the two connection strings saved; they can be changed (owner, 2026-12-31).
- [x] Premium emojis: unique gradient instead of the checkerboard, every colour of emoji visible (owner, 2026-12-31).
- [x] Products: option to hide chosen products from the shop; an automatic load never shows them again (owner, 2026-12-31).
- [x] Hosted bots: products, prices and the wallet that pays follow the account whose Shop Collection API key is saved in the bot (owner, 2027-01-01).
- [x] Hosted bots: purchase message can be posted in a channel and carry an optional image; second ready-made design (owner, 2027-01-01). Checked with a stand-in for Telegram, not a real channel.
- [x] Purchase notification banner: the picture is kept on Cloudinary, not in the database (owner, 2027-01-01). Checked with a stand-in for Cloudinary and Telegram, not the real accounts.
- [ ] Waiting on owner: CLOUDINARY_URL in the shop server's variables (Railway), then redeploy `server/`; until then no banner can be saved.
