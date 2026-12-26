-- Profit in a bot's Sales screen (owner's rule 2026-12-26): profit = what the customer paid - what the bot owner paid this shop for the key.
-- The owner's cost is kept with the purchase and the sale, so a later cost change never rewrites an old profit.
-- NULL = sold before this file ran; the profit figure then uses the cost of the owner's last Load, and leaves the sale out when no cost is known.
ALTER TABLE bot_purchases ADD COLUMN IF NOT EXISTS cost_paise bigint;
ALTER TABLE bot_orders ADD COLUMN IF NOT EXISTS cost_paise bigint;
