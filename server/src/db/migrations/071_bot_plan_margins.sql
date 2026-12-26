-- Bot prices by margin (owner's rule 2026-12-25): in a bot, each plan's user and reseller price is the bot owner's cost + their own margin
-- ({ kind: 'pct' | 'fixed', value }, a fixed margin in rupees). price_paise / reseller_price_paise stay as the last price worked out from it.
-- A price saved before this has no margin yet; the server turns it into a fixed margin over today's cost the first time it sees it
-- (server/src/bot/plan-margins.js), so no price moves on the day this is deployed. The bot owner's own uploaded products have no cost and keep a plain price.
ALTER TABLE bot_plan_prices ADD COLUMN IF NOT EXISTS margin jsonb;
ALTER TABLE bot_plan_prices ADD COLUMN IF NOT EXISTS reseller_margin jsonb;
