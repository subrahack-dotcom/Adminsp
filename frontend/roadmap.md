# Roadmap

Imported from `archive-to-app-studio-997-main.zip` on 2027-01-01. Migration record: `.lovable/migrate-external-project/ledger.json`. Earlier history: `docs/handoff/`.

- [x] Owner chose (2027-01-01): data, accounts and bots stay on the owner's own server, never Lovable Cloud.
- [ ] Waiting on owner: BACKEND_URL (optional WEBSITE_KEY, GROQ_API_KEY, GROQ_MODEL) in this project's secrets; then check live sign-in and the signed-in screens.
- [ ] Waiting on owner: the shop server's ALLOWED_ORIGINS must list this project's address before the website is published.
- [ ] After connecting, not checked from here: Telegram bots, FamGateway/PanelPay payments, supplier loads, assistant answers, browser push, Cloudinary banners.
- [x] Re-checked after import (2027-01-01): 365 website tests and all 411 server tests pass on a temporary PostgreSQL; the four message editors show the formatting toolbar and a live preview in a browser against a local copy of the server. The Broadcast editor had no toolbar and got one.
- [x] Event Discount for bot owners: all products or one product, percent or fixed rupees, label, on/off, never below cost; shown on the bot's price buttons and used at checkout (owner, 2027-01-01). Checked with tests and in a browser; not seen in real Telegram.
- [ ] Waiting on owner: redeploy `server/` (version event-discount-1, migration 089 runs by itself) with CLOUDINARY_URL set; until then the Event discount card stays away on the website.
- [ ] Waiting on owner: the shop server's address is behind a Cloudflare check that refuses the website; turn it off for the API or use the server's direct address in BACKEND_URL.
- [x] New products stay hidden from sub-sellers until their seller shows them (card "Products for sub-sellers"), and a price update tells a sub-seller only their own price (owner, 2027-01-02). Server tests (414 pass) and website tests; not seen against the live server.
- [ ] Waiting on owner: redeploy `server/` (version sub-new-products-1, migration 090 runs by itself); until then the live shop behaves as before and the new card says the server has not been updated.
