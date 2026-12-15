# HANDOFF: start here

Written 2026-12-14 08:34 UTC by the previous agent. The owner is short on credits: read this file, then continue. Do not repeat the research below; all of it is saved in this repository.

## The project in five lines
- Seller/admin shop panel. Frontend: this TanStack Start app. Backend: the owner's own Express + PostgreSQL server in `server/`, deployed on Railway at https://project-revival-production-19355883.up.railway.app.
- Owner's hard rules (`docs/handoff/memory/`): the Railway server stays; never use Lovable Cloud; keep everything as files in this repo; reply to the owner in Hindi, in plain non-technical words.
- The shop resells a "real Admin Shop": reseller -> owner's Railway server -> real shop -> back. Resellers must never see the real shop's name or address.
- Architecture rules: `AGENTS.md`. Open tasks: `roadmap.md`. Migration record: `.lovable/migrate-external-project/ledger.json`.
- Server changes only go live after the owner redeploys `server/` on Railway.

## Current task: clone the real shop's Bot Hosting screens exactly ("ditto, pixel perfect")
Bot hosting = the owner rents key-selling Telegram bots to resellers by plan. Rules: `docs/handoff/memory/feature/bot-hosting.md`.

### Already collected from the real site (do not log in again for these)
All in `docs/handoff/real-site/`:
- `real-app-full-source.js.txt`: the real site's complete page code (every screen, user and admin). Bot Hosting (user) starts at the comment `Bot Hosting (user)`, Manage My Shop is `botPanel` (the `admin ? ... : ...` false branches are the seller view), admin hosting is `PAGES['a-host']`, admin bot list `PAGES['a-bots']`. Exact markup, class names, inline styles, texts, API paths and button behaviour are all there.
- `real-site.css`: the real stylesheet. Checked: every selector in it already exists in this project's `.site-import/captured.css`, so using the same class names gives the same look.
- `real-emoji-icons.js.txt`: how the real site turns emoji into gold icons (ported to `src/components/hosting/emoji.tsx`).
- `real-bot-hosting-page.html` and `real-bot-hosting-page-424px.png`: the real Bot Hosting page of the owner's demo account as rendered at 424px wide. This is the only screenshot that exists; the tab screenshots from the first visit were not kept.
- `capture-script.py.txt`, `look-script.py.txt`: the Playwright scripts used (they read the login from environment variables; the page often bounces to Generate Keys, so they retry `menu` -> `Bot Hosting`).
The owner's own demo Telegram bot (the design the hosted bot must follow: menus, wallet, UPI deposit, My Keys, referral, daily spin, support tickets, services, top buyers) is in `server/docs/demo-bot/`.

Also `docs/handoff/real-bot-hosting.md` (plain description of every screen) and `docs/handoff/real-bot-hosting-source.js.txt` (just the hosting part of the source).

### Built so far (tests pass: 100 server, 56 frontend; build OK; commits 4a1f2d0, 29ffeec)
- Server: `server/src/db/migrations/011_hosted_bots.sql`, `012_bot_shop.sql`; `server/src/routes/hosting.js` (buy, renew, list) and `server/src/routes/bot-shop.js` (restart, token, log, delete, and every Manage My Shop endpoint). Tests: `server/test/hosting.test.js`, `bot-shop.test.js`.
- Frontend: `src/components/user-hosting.tsx` (Bot Hosting page and its modals), `src/components/hosting/bot-panel.tsx` (header, tabs, Sales, Payment, Broadcast, Control), `bot-catalog.tsx` (Products, Categories, Users), `shared.tsx`, `emoji.tsx`. Test: `src/test/user-hosting.test.ts`.
- Admin: hosting plans and a list of hosted bots in `src/components/admin/more.tsx` (earlier own design, not yet a clone).

### Not done / not checked
1. The new screens were never opened in a browser, so the exact look is unverified. Do this first: run `server/` locally on a throwaway Postgres (commands in `docs/handoff/bot-hosting-handoff.md`), seed a seller, hosting plan, bot, some `bot_users` and `bot_orders`, run a second dev server with `BACKEND_URL` pointing at it, and screenshot each screen at 424px. Compare with `real-bot-hosting-page-424px.png` and the source file; `src/components/user-portal.css` overrides are the likely cause of any difference.
2. Only if a tab's look cannot be settled from the source and CSS: view the real site again with the `REAL_SHOP_*` secrets, look only, never press Renew, Restart, Delete or any Save.
3. Clone the admin-side hosting screens from the source file.
4. Telegram bot runtime: FIRST PART BUILT on 2026-12-14 (owner asked: "get the bot online first, same design as the demo, the rest step by step").
   - `server/src/bot/runtime.js` (start/stop/sweep/webhook/broadcast), `screens.js` (demo-bot screens), `telegram.js`, `format.js`; migration `014_bot_runtime.sql`; tests `server/test/bot-runtime.test.js` (107 server tests pass).
   - Buying, renewing, restart, token change, the `/running` switch and delete all call the runtime, so a bought bot is online at once under the reseller's own name. Telegram reaches it at `<server address>/api/telegram/<bot id>`; the address comes from `PUBLIC_URL` or Railway's own `RAILWAY_PUBLIC_DOMAIN`.
   - Working in the bot: main menu (same as demo), Shop browsing (categories, products, plans at the customer's price from Manage My Shop), My Profile, My Keys/All Orders (from `bot_orders`), Top Buyers, Support link, maintenance switch, banned users, website Broadcast.
   - Add Balance (`server/src/bot/deposits.js`, `server/src/panelpay.js`, migration `015_bot_deposits.sql`): amount screen as in the demo, an order on the bot owner's own PanelPay key (the "FamPay API key" in Manage My Shop → Payment), a Pay Now link to the gateway's `payment_url`, status polled every sweep and on "I Have Paid", wallet credited once. Unverified against real PanelPay (its documentation shows no reply sample); Paytm is not built.
  - Busy amounts (2026-12-14): PanelPay tells payments apart by exact amount and answers 409 `amount_busy` for a second unpaid order of the same amount; `openDeposit` then tries the next paisa up (15 tries) and credits what is really paid. Bot starts are one-at-a-time per bot (`once` in `runtime.js`) so a website restart and the sweep cannot both call setWebhook.
   - Paying (2026-12-14): a picked plan shows "Choose a payment method" with Pay with Wallet and Pay with UPI (`planScreen` in `server/src/bot/screens.js`). UPI and Add Balance send a QR picture (`server/src/bot/qr.js`, made from the `upi://pay?` link found anywhere in the gateway reply) instead of a link; the gateway page link is only the fallback. A plan paid by UPI is credited to the wallet; Pay with Wallet with enough balance still shows "being set up" because key delivery waits on the owner's product-management method.
   - Built since (see roadmap.md "Done"): Referral, Lucky Spin, How To Buy video, Unlock Reseller (`rewards.js`), the in-Telegram Admin Panel (`admin.js`), Guild Glory launches for a Guild ID (migration 019), support tickets (`tickets.js`, migration 017) and key delivery (`purchases.js`, migration 018; the owner's method is "API and own stock", so the bot orders through the seller's own account with `placeOrder`).
   - NOT built yet: Services (shows "being set up") and Bulk Purchase on the plan screen.
   - Never tried against real Telegram: only a recorded stand-in. Needs a Railway redeploy and a real bot token to confirm.
5. Owner redeploys `server/` on Railway; then check with a real seller login.
6. When finished: delete the `REAL_SHOP_*` secrets and tell the owner to change that password.

### Deliberate differences from the real site (confirm with the owner if asked)
- Texts naming the real brand were made neutral ("Shop connection", no link to the real gateway site).
- No separate "Launch Bot plans" card: launch plans are ordinary plans in this shop.
- A new bot shows STARTING… (not RUNNING) until a bot process exists and reports in.

## Other work finished earlier (no action needed)
Import of the app, Railway connection, welcome sound, parent balance shown as USD x the admin's own rupee rate (`src/lib/parent-balance.ts`), API examples using the owner's own address and copying the full example.

## Not in the repo on purpose (secrets)
`SESSION_SECRET` (any long random string), `REAL_SHOP_URL` / `REAL_SHOP_USERNAME` / `REAL_SHOP_PASSWORD` (owner's demo login to the real shop; the owner has them), and Railway's own variables. `BACKEND_URL` is the Railway address above. Media the app loads from Lovable's file hosting has copies in `docs/handoff/media/`.
