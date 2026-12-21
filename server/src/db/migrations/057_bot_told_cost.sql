-- The cost a bot's owner was last told about by the automatic load. The bot's own prices are never moved by it (owner's rule 2026-12-21),
-- and loaded_cost_paise stays the cost at the owner's last Load, so the price list keeps showing the move until they load again.
ALTER TABLE bot_plan_prices ADD COLUMN told_cost_paise bigint;
