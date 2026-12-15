# Bot hosting clone: handoff (written 2026-12-14 08:32 UTC)

The owner wants the real Admin Shop's Bot Hosting screens cloned exactly ("ditto, pixel perfect"). Work stopped early because the owner is short on credits. Continue from "Next steps"; do not redo what is listed as done.

## Sources of truth
- `.lovable/reference/real-bot-hosting-source.js.txt`: the real site's own page code for Bot Hosting (user), Manage My Shop (`botPanel`, non-admin branch) and admin hosting. Markup, class names, inline styles, texts and button behaviour were copied from here. No need to log in to the real site again for structure.
- `.lovable/reference/real-bot-hosting.md`: plain description of the same screens.
- The real site's stylesheet is already in the project (`.site-import/captured.css`); every real selector exists there, so the look comes from using the same class names. `src/components/user-portal.css` adds project overrides that may differ from the real look.
- The real site turns emoji into gold badge icons; `src/components/hosting/emoji.tsx` (`em()`) is a port of that with the same icon paths and emoji map.

## Done in this session (tests pass: 100 server, 56 frontend; build OK)
Server (`server/`, needs a Railway redeploy to go live):
- `db/migrations/012_bot_shop.sql`: settings and category columns on `hosted_bots`; tables `bot_plan_prices`, `bot_products`, `bot_categories`, `bot_category_products`, `bot_users`, `bot_user_prices`, `bot_orders`, `bot_broadcasts`, `bot_events`. New bots default to `running=false` (shown as STARTING… until a bot process reports in).
- `routes/bot-shop.js`, mounted at `/api/me/hosting/bots/:id` from `routes/hosting.js`: `info`, `restart`, `control`, `token` (checked with Telegram getMe), `log`, `DELETE ?confirm=yes`, `broadcast`, and `ctl/` dashboard, products, plans/:id, products/:id/emoji|flags, categories (+mode, other, :id, :id/products), users (+flags, balance, prices), settings. Customer money is rupees stored as paise. "cost" = seller's own price x admin `inr_per_usd`. Gateway keys and API key are returned masked only.
- `test/bot-shop.test.js` covers ownership (404 for others), hidden-until-priced, cost, masked keys, wallet never below zero, category cap, broadcast, token change, delete without refund.
Frontend:
- `src/components/user-hosting.tsx`: Bot Hosting page rebuilt with the real markup (bot card with Manage/Renew/Restart/Token/Logs/Delete, the four modals, Host a new bot form, Hosting payments).
- `src/components/hosting/bot-panel.tsx`: Manage My Shop header, tab bar, Sales, Payment, Broadcast, Control.
- `src/components/hosting/bot-catalog.tsx`: Products, Categories (with product picker), Users (Balance and Prices modals).
- `src/components/hosting/shared.tsx`, `emoji.tsx`; `src/test/user-hosting.test.ts`.

## Not checked yet
- Nothing was opened in a browser. The new screens have never been rendered with data, so "pixel perfect" is unverified. The live Railway server does not have these endpoints until `server/` is redeployed.
- A side-by-side screenshot comparison with the real site was planned and not done. The real screenshots were not kept (only `/tmp`, wiped).

## Next steps, in order
1. Render the new screens with data. Plan that was about to start: run `server/` locally against a throwaway Postgres (see how below), seed a seller, a hosting plan, a bot and some `bot_users`/`bot_orders`, start a second dev server with `BACKEND_URL=http://127.0.0.1:<port>`, sign in as that seller and screenshot Bot Hosting and each Manage My Shop tab at 424px width.
2. Compare with the real site (secrets `REAL_SHOP_URL`, `REAL_SHOP_USERNAME`, `REAL_SHOP_PASSWORD`; look only, never press Renew/Restart/Delete/Save). The real page often bounces back to Generate Keys: click `menu` then `Bot Hosting` and retry. Fix differences, most likely from `user-portal.css` overrides (page title size, card padding).
3. Deliberate differences to confirm with the owner: texts naming the real brand were made neutral ("Shop connection", no gateway.adminshops.com link); no separate "Launch Bot plans" card (launch plans are ordinary plans here); the user Start/Stop button was removed because the real page has none.
4. Admin side: the real admin Bot Hosting page (`PAGES['a-host']` in the source file) and admin "My Bots" panel are not cloned yet; the existing admin page in `src/components/admin/more.tsx` is the earlier own design.
5. Step 2 of the roadmap: the Telegram bot process itself. Until it exists nothing sells keys, fills `bot_users`/`bot_orders`, sends broadcasts, acts on restart requests or sets `running=true`. The admin "Bot hosting" switch must stay off.
6. When all of this is done, delete the three `REAL_SHOP_*` secrets and tell the owner to change that password.

## Throwaway Postgres for server tests (root cannot run initdb)
```
cd /tmp && rm -rf pgt && mkdir pgt && chown nobody pgt
echo "initdb -D /tmp/pgt/d -A trust -U postgres >/tmp/pgt/init.log 2>&1 && pg_ctl -D /tmp/pgt/d -o '-p 55432 -k /tmp/pgt' -l /tmp/pgt/log start" > /tmp/pgstart.sh
su nobody -s /bin/sh -c "HOME=/tmp/pgt nix shell nixpkgs#postgresql -c sh /tmp/pgstart.sh"
cd server && env -u PGHOST -u PGUSER -u PGPASSWORD -u PGDATABASE -u PGPORT TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/postgres node --test --test-concurrency=2 test/*.test.js
```
