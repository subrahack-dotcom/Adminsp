-- A bot buys with the account its Shop Collection API key belongs to (owner's rule 2027-01-01, server/src/bot/shop-key.js).
-- The account is kept with each purchase, so a purchase still open when the key is changed is settled with the account that paid for it.
-- Empty = the bot owner's own account (every purchase from before), a key of the bot's own stock, or an order at the Real Admin Shop.
ALTER TABLE bot_purchases ADD COLUMN IF NOT EXISTS payer_id uuid;
-- The problem of the saved key its bot owner was last told about, so each problem is told once.
ALTER TABLE hosted_bots ADD COLUMN IF NOT EXISTS key_problem_told text NOT NULL DEFAULT '';
