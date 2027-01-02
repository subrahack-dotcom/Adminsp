<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->



## Project architecture
- The website (TanStack Start) sits at the project root; the API server (plain Node + Express + PostgreSQL, with the Telegram bot runtime) sits in `server/` and is deployed outside Lovable (Railway). Why: the server needs a long-running process; Lovable builds and publishes only the root.
- The website reaches the API server only from server functions via `BACKEND_URL` (`src/lib/admin-backend.server.ts`); the browser session is an encrypted HTTP-only cookie keyed by `SESSION_SECRET`. Why: backend tokens must never reach browser code.
- An open page asks `GET /api/live` (`src/routes/api/live.ts` -> `readLive` in `src/lib/admin-session.server.ts`) every minute: it leaves the dashboard when the sign-in ended (API server 401, or maintenance for anyone but the main admin) and reloads when the build id (`__APP_BUILD__`, set in `vite.config.ts`) changes. It is a plain address, not a server function. Why: a page opened before a release must still be able to ask the new one.
- Every path that reads the cookie session for a dashboard (loader, `adminApi`, `portalApi`, `readLive`) calls `closedForMaintenance`; the API server enforces the same in `server/src/app.js`. Why: maintenance must sign out shop users and managers who are already inside, not only block new sign-ins.
- Never write the backend's address in any file (code, tests, docs); it comes only from `BACKEND_URL`. Why: the owner's backend address changes often.
- Never edit a committed file in `server/src/db/migrations/`; add a new numbered file. Why: the server checks each file's checksum at start.
- Lint with Oxlint (`oxlint.config.ts`); `server/**` is excluded and has its own tests (`node --test` in `server/`, needs a real Postgres).
- Many website rules mirror a server rule (change both together); notes carried over from earlier work are in `docs/handoff/` and `server/docs/source-server-notes.md` (unverified; read before changing money, pricing, bot or supplier logic).
- Pricing is margin-only: selling price = supplier cost + margin (% or fixed) per tier, resolved default -> product -> plan (`server/src/margins.js`, mirrored in `src/lib/margins.ts`); a supplier Load updates costs and reprices, never margins; special prices beat margins; every save and sale path refuses a price below the actor's cost. Why: one place decides a price, and nobody can sell at a loss.
- Premium emojis live once in `shared_emojis` for every bot (numbers from 100001); `bot_emojis` only keeps a bot's older own numbers so old designs still resolve (`server/src/bot/emojis.js`). Why: one stored copy that every shop can use.
- A bot's price for a plan with a cost is the higher of the owner's saved minimum and their cost + their saved per-plan margin, for the user and the reseller price each (`bot_plan_prices.margin` / `reseller_margin`, `min_price_paise` / `reseller_min_price_paise`), worked out live by `livePrices` (`server/src/bot/plan-margins.js`, mirrored in `src/lib/bot-margins.ts`). Only an owner's save writes a minimum or a margin (`ownerSave`; a plain price from defaults, presets or an older screen is taken in by `syncPrices`/`asMargin`, and its writer clears the old minimum); a cost change (auto load, Load without reset) never does. The screen shows today's margin (price - cost), and a save that gives the same price keeps the saved margin. Own-stock plans (no cost) keep a plain price; the main shop's margins are not part of this. Why: the owner wants bot prices to follow the cost up but never fall when the cost falls.
- A bot's shop products, prices and the wallet that pays come from the account its Shop Collection API key belongs to, resolved only by `shopPayer` (`server/src/bot/shop-key.js`) and kept per purchase in `bot_purchases.payer_id`; a key that does not work sells nothing and never falls back to the bot owner (no key, or the owner's own ended key, is the bot owner's account). Why: the owner's rule is that the API's owner supplies and pays.
- A supplier product or plan is deleted only after `rememberProducts`/`rememberPlans`, and a Load creates one only with `productAgain`/`planAgain` (`server/src/deleted-products.js`), so it returns with the same ids and margins. Why: the owner wants a deleted product that is loaded again to keep its margins, in the shop and in every bot (bot rows are keyed by those ids).
- The admin assistant (`src/routes/api/assistant.ts` -> `src/lib/assistant.server.ts`; the model is Groq, called directly with the owner's own `GROQ_API_KEY` in `src/lib/groq.server.ts`, model from `GROQ_MODEL`) only reads the API server with the main admin's session and emits proposals; it never sends a write. A proposal's request and before/after lines are built in `src/lib/assistant-pricing.ts` with the shop's own sums, and only the admin's Confirm sends it, through `adminApi`. New abilities are added as a typed tool plus a proposal builder, never as a free-form write tool. Why: the owner wants the assistant to ask before every change, and a model must not compose money requests.
- Which premium emoji stands for a normal emoji is only what the main admin chose (`emoji_choices`, read by `premiumBook` in `server/src/bot/auto-emojis.js`; screen in `src/components/admin/emoji-design.tsx`); never derive it from `shared_emojis.fallback`. Why: an automatic pick put logos into alerts.
- Every message a bot sends gets its premium emojis in one place, `tgPremium` in `server/src/bot/auto-emojis.js` (text, caption, the emoji a button name starts with; a plain-text message is escaped to HTML first), with the untouched request as `tg`'s fallback: the shop bot's `call` in `server/src/bot/runtime.js`, admin alerts through the alert bot, and trial sends from the website all use it, never `tg` directly for a message. Why: the owner wants premium emojis everywhere without each screen asking, and a bot Telegram refuses must look as before.
- One payment adds shop balance once through `server/src/deposit-refs.js` (references compared without prefix, spaces and case, under an advisory lock) in every path that creates, approves or auto-credits a deposit; `deposits.reference` has no UNIQUE rule on purpose. Why: a unique text let the same payment through in another spelling and blocked payments the gateway had confirmed.
- Flood protection of the API server lives in `server/src/guard.js` (memory, first) in front of the PostgreSQL limits (`hitLimit` in `server/src/auth.js`); a credential that was good before passes during a flood, and limits use `addressOf(req)`, never `req.ip`. The website vouches for a visitor's address with `WEBSITE_KEY` (`backendFetch`). Why: refusing an attacker must not cost a database query or lock out real users.
- The database copy (`server/src/db-copy.js`, card in `src/components/admin/database-copy.tsx`) reads the source in one read-only snapshot and writes the target in one transaction with plain `pg` (no `pg_dump`: the server image has none); values travel as text; the two strings can be saved (`settings` keys `db_copy_from`/`db_copy_to`), are write-only (only the address `place().label` is returned or logged) and a start that uses a saved one must repeat the addresses the owner confirmed (`expect`); it refuses the server's own `DATABASE_URL` as target and anything it cannot carry. Why: the owner copies any database into any other by hand without typing the strings again, and a half copy or a wiped live shop must be impossible.
- The welcome sound is `public/media/welcome.mp3` (`src/lib/login-greeting.ts`). Why: the code plays that path.
- A product the admin hides is `active=false` with `gone_at` null and `awaiting_margin` false, set only through `setShown` (`server/src/routes/products.js`); a Load may show again only a product it hid itself (`gone_at`). Why: the owner hides products that load automatically, and no Load may bring them back.
- A bot's purchase-message picture is kept in Cloudinary (`server/src/cloudinary.js`, `CLOUDINARY_URL` on the API server), never in PostgreSQL: `bot_notice_images` only names it; no Cloudinary, no save. Why: the owner wants no pictures in the database.
