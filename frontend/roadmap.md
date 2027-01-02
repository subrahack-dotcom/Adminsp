# Roadmap

Imported from `project-revival-b264f65e-main.zip` on 2027-01-02. Migration record: `.lovable/migrate-external-project/ledger.json`. Earlier history: `docs/handoff/` (the archive's own roadmap is `docs/handoff/roadmap-2027-01-02-archive.md`).

- [x] Website imported and checked (2027-01-02): build OK, 375 website tests pass, sign-in page opened in a browser at desktop and phone size, signed-out `/dashboard` and `/api/live` answer correctly.
- [x] Owner confirmed (2027-01-02): data, accounts and bots stay on the owner's own server, never Lovable Cloud.
- [ ] Waiting on owner: BACKEND_URL (optional WEBSITE_KEY, GROQ_API_KEY, GROQ_MODEL) in this project's secrets; then check live sign-in and the signed-in screens.
- [ ] Waiting on owner: the shop server's ALLOWED_ORIGINS must list this project's address before the website is published; a Cloudflare check in front of the server must let the website through.
- [ ] Waiting on owner (from the archive's notes, not checked here): redeploy `server/` so migrations 089-091 and the Event discount / sub-seller product cards go live.
- [ ] Not checked from here: server tests (need PostgreSQL), Telegram bots, FamGateway/PanelPay payments, supplier loads, assistant answers, browser push, Cloudinary banners.
- [x] Bug 1 (fixed 2027-01-02, server tests): the same purchase notice / broadcast / admin alert sent twice (two server instances during a redeploy; group and channel set to the same chat). Claim each send once; tests.
- [x] Bug 2 (fixed 2027-01-02, server and website tests): a supplier product loads without its plans (supplier rename makes a new empty product; empty products not refilled; skipped plans not reported in the Load result). Tests.
- [x] Owner chose (2027-01-02): a new plan a Load adds to a product a bot already sells shows in that bot at once, at the default price (automatic round; built and tested).
- [ ] Waiting on owner: redeploy `server/` on Railway (version send-once-load-rename-1, migration 092 runs by itself); until then messages can still arrive twice and renamed products still load empty.
