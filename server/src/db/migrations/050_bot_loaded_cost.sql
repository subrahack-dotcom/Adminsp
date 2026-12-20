-- The shop's price for the bot owner (their "original") at the bot's last Load of this plan, in paise. NULL = not loaded since this was added, so nothing to compare.
ALTER TABLE bot_plan_prices ADD COLUMN loaded_cost_paise bigint;
