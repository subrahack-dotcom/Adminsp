-- Automatic Load every 30 minutes (owner's rule, 2026-12-21): the shop refreshes the products it already has from its suppliers,
-- every hosted bot follows, and a price change or a new product is told through the website's notifications.
-- `notices.auto` marks a notification the server wrote itself; the admin's "sent" list leaves those out.
ALTER TABLE notices ADD COLUMN auto boolean NOT NULL DEFAULT false;
-- The main admin is not a row in `users`, so the admin's own copy has no user_id and is marked for_admin.
ALTER TABLE user_notices ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE user_notices ADD COLUMN for_admin boolean NOT NULL DEFAULT false;
ALTER TABLE user_notices ADD CONSTRAINT user_notices_owner CHECK ((user_id IS NOT NULL) <> for_admin);
CREATE INDEX user_notices_admin ON user_notices(id DESC) WHERE for_admin;
-- One row: when the automatic Load last started. Claimed with an UPDATE, so two server copies never run it together.
CREATE TABLE auto_load_state (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  last_run timestamptz,
  last_note varchar(300) NOT NULL DEFAULT ''
);
INSERT INTO auto_load_state DEFAULT VALUES;
-- The shop products a bot's owner was already told about; anything else in the shop is "new" for that bot.
CREATE TABLE bot_seen_products (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  PRIMARY KEY (bot_id, product_id)
);
