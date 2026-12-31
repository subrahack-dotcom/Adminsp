-- A bot's selling price never falls when its owner's cost falls (owner's rule 2026-12-31), for the user and the reseller price each:
-- selling price = the higher of (the minimum price, today's cost + the saved margin). The minimum is the selling price the bot owner
-- last saved, and the saved margin is the margin of that save; a cost change never touches either (server/src/bot/plan-margins.js).
-- Rows from before start with today's price as their minimum, so no price moves on the day this is deployed.
ALTER TABLE bot_plan_prices ADD COLUMN IF NOT EXISTS min_price_paise bigint;
ALTER TABLE bot_plan_prices ADD COLUMN IF NOT EXISTS reseller_min_price_paise bigint;
UPDATE bot_plan_prices SET min_price_paise=price_paise WHERE price_paise>0 AND min_price_paise IS NULL;
UPDATE bot_plan_prices SET reseller_min_price_paise=reseller_price_paise WHERE reseller_price_paise>0 AND reseller_min_price_paise IS NULL;
