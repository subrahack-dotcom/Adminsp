-- Guild Glory inside a hosted bot: a launch is ordered for a Guild ID the customer types, and no key is delivered.
-- The Guild ID typed for a plan waits on the customer until they pay; it is then kept on the purchase (or on the UPI payment opened for it).
ALTER TABLE bot_users ADD COLUMN glory_plan_id uuid;
ALTER TABLE bot_users ADD COLUMN glory_guild_id varchar(30) NOT NULL DEFAULT '';
ALTER TABLE bot_purchases ADD COLUMN guild_id varchar(30) NOT NULL DEFAULT '';
ALTER TABLE bot_deposits ADD COLUMN guild_id varchar(30) NOT NULL DEFAULT '';
