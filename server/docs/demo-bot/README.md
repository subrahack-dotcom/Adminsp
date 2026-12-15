# test-bot

Telegram shop bot: catalog, wallet, UPI deposits, keys, referrals, daily spin, services, reseller and support tickets.

## Files

- `bot.ts` - every screen, button and text-input step
- `bot-logic.ts`, `bot-format.ts` - rules (prices, odds, input checks) and text formatting
- `telegram.ts` - Telegram Bot API calls
- `server.ts` - webhook server (`POST /webhook`, `GET /health`)
- `set-webhook.ts` - registers the webhook with Telegram
- `db.ts`, `db-types.ts` - database client and table types
- `schema.sql` - tables, functions and sample catalog
- `bot-logic.test.ts` - tests for the rules

## Setup

1. Node 20.6 or newer. Run `npm install`.
2. Create a Supabase project and run `schema.sql` in its SQL editor.
3. Copy `.env.example` to `.env` and fill it in.
4. `npm start` on a server reachable over https.
5. `npm run set-webhook` once.

Checks: `npm test`, `npm run typecheck`.

## Notes

- A bot can have only one webhook. `npm run set-webhook` moves the bot to this server.
- Tables have row level security on and no policies; only the service role key can read them. Never put that key in a browser or commit `.env`.
- Balances, stock and statuses change only through the SQL functions (`buy_plan`, `buy_service`, `approve_deposit`, `do_spin`, `set_service_status`).
- Shop name, UPI ID, admin chat and spin odds live in the `settings` table.
- `user_roles`, `has_role` and `claim_first_admin` in `schema.sql` serve an optional web dashboard; the bot does not use them.

> `package.json.txt` is this sample's `package.json`, renamed so Vercel does not mistake the sample for a second service of the website. Rename it back to `package.json` before running the sample.
