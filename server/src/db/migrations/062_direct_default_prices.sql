-- The real admin shop's own "default user price" and "default reseller price" for a plan, in paise (0 = it sent none).
-- Load products puts a real-shop bot's plan on sale at these instead of at the bare cost.
ALTER TABLE bot_direct_plans ADD COLUMN default_price_paise bigint NOT NULL DEFAULT 0 CHECK (default_price_paise BETWEEN 0 AND 999999999900);
ALTER TABLE bot_direct_plans ADD COLUMN default_reseller_paise bigint NOT NULL DEFAULT 0 CHECK (default_reseller_paise BETWEEN 0 AND 999999999900);
