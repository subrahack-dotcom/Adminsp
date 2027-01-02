-- Owner's report (2027-01-02): the same purchase message arrived twice. While Railway redeploys, two copies of this server run on
-- the same database for a short time, and both found the same waiting message. A waiting purchase message, admin alert or broadcast
-- is now taken by one copy first (claimed_by = that copy, claimed_at = when it last worked on it); another copy leaves it alone
-- until the first has finished, let go, or stopped answering for a few minutes (bot/runtime.js).
ALTER TABLE bot_purchase_notices ADD COLUMN claimed_by uuid, ADD COLUMN claimed_at timestamptz;
ALTER TABLE bot_admin_alerts ADD COLUMN claimed_by uuid, ADD COLUMN claimed_at timestamptz;
ALTER TABLE bot_broadcasts ADD COLUMN claimed_by uuid, ADD COLUMN claimed_at timestamptz;
-- Owner's rule (2027-01-02): a plan that a Load adds to a product a bot already sells shows in that bot at once, at the default
-- price. The plans a bot's automatic round has already looked at; the first look at a bot only remembers what is there (auto-load.js).
CREATE TABLE bot_seen_plans (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL,
  PRIMARY KEY (bot_id, plan_id)
);
