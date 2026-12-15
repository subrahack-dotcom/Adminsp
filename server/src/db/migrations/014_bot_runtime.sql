-- The bot runtime: each hosted bot gets its own Telegram webhook on this server.
-- webhook_secret proves a request really comes from Telegram for that bot; webhook_url records the address registered with Telegram.
ALTER TABLE hosted_bots ADD COLUMN webhook_secret text NOT NULL DEFAULT '';
ALTER TABLE hosted_bots ADD COLUMN webhook_url text NOT NULL DEFAULT '';
-- Switched off by its owner (kept off until they start it again); different from "not started yet".
ALTER TABLE hosted_bots ADD COLUMN stopped boolean NOT NULL DEFAULT false;
-- Last customer a broadcast was sent to, so a server restart continues instead of sending twice.
ALTER TABLE bot_broadcasts ADD COLUMN cursor_id bigint NOT NULL DEFAULT 0;
-- Telegram may deliver the same update twice; each one is handled once.
CREATE TABLE bot_updates (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  update_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, update_id)
);
CREATE INDEX bot_updates_created ON bot_updates(created_at);
