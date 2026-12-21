-- "Your stock" on every product of a bot (owner's rule, 2026-12-21): a bot owner can upload keys of their own for ANY plan their bot
-- sells, also a plan that comes from the shop's API. A sale gives one of those keys first and orders from the shop only when none is
-- left; the customer sees no difference. The keys live in bot_own_keys, so plan_id can now be a shop plan as well as an own plan:
-- the link to bot_own_plans is dropped and the server deletes an own plan's keys itself.
ALTER TABLE bot_own_keys DROP CONSTRAINT bot_own_keys_plan_id_fkey;
-- The key history lists sold keys newest first.
CREATE INDEX bot_own_keys_sold ON bot_own_keys(bot_id, plan_id, sold_at DESC) WHERE purchase_id IS NOT NULL;
