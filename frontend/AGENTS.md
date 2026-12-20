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

## Linting

The `lint` script runs Oxlint with the rules in `oxlint.config.ts`.
Run it after changing code and fix each finding in the code: do not disable a
rule, add an ignore or add a cast. Fix type errors first.

Common findings:

- Unhandled promise: `await` it, return it or give it a `.catch()`. Use `void`
  only when a failure needs no handling.
- `as` cast: check the value instead.
- `sort()` or `reverse()`: use `toSorted()` or `toReversed()`.
- Impure render: read the clock, random values and refs in an effect or a
  handler.
- Component defined inside a component: move it to module level.
- File over 600 lines: move a component, hook or helper into its own file.
## Project architecture
- Layout in this Lovable project: the website sits at the project root (`src/`, `public/`, `docs/`, `HANDOFF.md`, `roadmap.md`) and the API server in `server/` beside it. The owner's two-folder export (`frontend/` for Vercel, `server/` for Railway) is the same content with the root minus `server/` placed in `frontend/`; notes that say `frontend/` or `../server/` mean the root and `server/` here.
- The TanStack Start frontend in `src/` is separate from the Express + PostgreSQL server in `server/`, which is deployed outside Lovable; the frontend reaches it only from server functions via `BACKEND_URL` (`src/lib/admin-backend.server.ts`), so its bearer tokens never reach browser code.
- The browser session is an encrypted HTTP-only cookie keyed by `SESSION_SECRET`; never expose backend tokens to client code.
- Fonts and the welcome sound are plain files in `public/media/` (referenced as `/media/...` in `src/styles/site.css`, `.site-import/captured.css` and `src/lib/login-greeting.ts`), not Lovable asset pointers, because the frontend is deployed on Vercel where `/__l5e/` asset URLs do not exist.
- Vercel deploy: `vercel.json` builds with `NITRO_PRESET=vercel`; keep server code free of Cloudflare-only APIs, and `BACKEND_URL` + `SESSION_SECRET` must be set in Vercel's environment.
- Parent shop margin saves go through `saveMarginAndApply` (`src/lib/source-margins.ts`), which calls the server's apply-margins right after the save, so the rule works on the deployed server without a redeploy.
- A bot's product source is decided by `botLoadSource` (`src/lib/bot-load-source.ts`) in the website and by the same check in `server/src/routes/bot-shop.js`; change both together, since the website must not offer what the server refuses.
- A bot holds one product API key at a time: `apiKeyBoxes` (same file) decides which Payment boxes show, and the settings save in `bot-shop.js` refuses the second key; keep them in step.
- Supplier errors: `upstreamCall` throws `ApiError(status, neutralMessage, detail)`; `errorHandler` shows `detail` only to the main admin. Never put supplier names, ids, cost or raw supplier text in a message or response a non-admin can read.
- Money rules live in `placeOrder` (`server/src/orders.js`): debit before the supplier call, save a generated key before settling (`upstream_state='delivered'` blocks refunds), refuse sales below `cost_cents`. Keep these when changing the order flow.
- `src/routes/dashboard.tsx` lazy-loads the admin and seller dashboards separately so sellers never download admin screens; keep admin-only code out of `user-*.tsx` imports.
- Server tests need a real Postgres: `TEST_DATABASE_URL=... node --test` in `server/` (a throwaway one starts via `nix shell nixpkgs#postgresql`, run as a non-root user).
- Never edit a committed file in `server/src/db/migrations/`: the server checks each file's checksum at start. Add a new numbered file instead.
- Plan prices by role: `tierPrices` (`server/src/upstream.js`) is the single place a Parent shop margin becomes the three prices (`price_cents`, `reseller_price_cents`, `pro_price_cents`) and `priceFor` (`server/src/validation.js`) picks the one a seller pays; a sync only reads margins, never writes them. `marginDraft`/`readMarginDraft` in `src/lib/source-margins.ts` mirror `marginSchema`; change both together.
- Further source-project notes (unverified, carried over from the import): `HANDOFF.md`, `roadmap.md`, `docs/handoff/`.
- The website stays at the project root (Lovable's preview, build and publish read it there); the owner's two-folder layout (`frontend/` + `server/`) is produced as an export: root minus `server/` becomes `frontend/`, with `docs/DEPLOY-VERCEL.md` and `.vercelignore` adjusted. Never move `src/`, `package.json` or the config files into a subfolder here.
- Purchase notifications: `queueNotices` (`server/src/bot/notify.js`) runs inside `completePurchase` only when a key was delivered, behind a savepoint so a notification problem can never undo a delivery; the runtime sends the queue outside customer requests. Everything is gated by the admin's per-bot switch `hosted_bots.notify_allowed`. The form rules in `src/lib/purchase-notify.ts` mirror `cleanNotify` on the server; change both together.
- Message button colours: `BUTTON_COLORS` and `noticeButtons` (`server/src/bot/notify.js`) are the single place a broadcast or purchase-message button gets its colour; Telegram's button `style` has only danger/success/primary, so any other colour must be an emoji before the name, never a new `style` value (Telegram rejects it and all colours of that message are dropped). The website shows the picker only for colours the server lists in `button_colors`; `BUTTON_COLORS` in `src/lib/purchase-notify.ts` mirrors it.
- Admin alerts (the reseller's second bot): `queueAlert` (`server/src/bot/alerts.js`) is called only after the event's own transaction committed and never throws, so an alert problem cannot disturb a payment or delivery; the runtime sends the queue with the alert bot's token, only to `alertRecipients`, and empties the sent text. Gated by the admin's per-bot switch `hosted_bots.alerts_allowed`; the token never returns to the browser. The form rules in `src/lib/admin-alerts.ts` mirror `cleanAlerts`; change both together.
- Bot design: `SCREENS` in `server/src/bot/design.js` is the single list of screens a bot owner may restyle, with each screen's standard text, buttons and what each button does; `hosted_bots.design` saves only screens that differ, and a screen is shown through `paint` (`server/src/bot/screens.js`), which falls back to the standard screen when Telegram refuses the owner's version. Saved data never carries a button's action, so the editor cannot change behaviour. The website (`src/lib/bot-design.ts`, `src/components/hosting/bot-design.tsx`) takes screens and defaults from the server and mirrors only the save rules of `cleanDesign` and the text rules of `designHtml`; change both together.
- Premium emojis: each hosted bot has its own list (`bot_emojis`, `server/src/bot/emojis.js`), filled only by that bot's admin sending emojis to the bot; never share a list between bots. A design refers to an emoji by its short per-bot number (`{e<n>}` in text, `icon` on a button), never by Telegram's ID, and numbers are never reused, so a removed emoji just stops showing. `emojiToken`/`previewParts` in `src/lib/bot-design.ts` mirror `emojiHtml`; change both together.
- Default bot categories (`server/src/bot/default-categories.js`) are applied only inside Load products and only add: a product may sit in several default categories and is filed in each, but one the bot owner put in a category of their own is never touched.
- Sub-seller Add Funds prices come from `subQuote` (`server/src/sub-funds.js`), which reuses the shop's `quote` (`payments.js`) with the seller's rate in use; the website draws the boxes with the reseller page's own `parseOffers`, so both pages cannot drift. `subCreditCents` in `src/lib/sub-payment.ts` mirrors it for the seller's Payment box.
- Suppliers: the Parent Admin Shop (`server/src/upstream.js`, settings prefix `upstream`, products.source `upstream`) and Bantibhaiya Shop (`server/src/banti.js`, prefix `banti`, source `bantibhaiya`) share one set of margin addresses, `marginRoutes` in `server/src/routes/manage.js`, and one set of margin screens, `src/components/admin/margins.tsx` and `ParentLoadBox` (both take the supplier's address as `base`). A change to margins goes there once, never into one supplier's card. Bantibhaiya cost = credits x `banti_credit_inr` / `inr_per_usd` (`bantiCostCents`; `creditCostCents` in `src/lib/banti.ts` mirrors it) and is fixed at Load, so a new rupee rate needs a new Load.
- Guest complaint chat (`src/components/guest-complaint.tsx`): the browser keeps the ticket's number + secret in localStorage (`guest-ticket-store.ts`) and sends the secret with every `guestChat` call; no ticket cookie (owner's choice). `ThreadView` (`complaint-thread-view.tsx`) is the one chat drawing for guests and signed-in users.

