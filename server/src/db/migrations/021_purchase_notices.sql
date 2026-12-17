-- Purchase notifications: when a customer gets a key, the bot can announce it to all its customers and/or in a Telegram group (or one topic of it).
-- Closed for every bot until the shop admin opens it for that bot; the bot's owner then writes the message and its buttons in Manage My Shop.
ALTER TABLE hosted_bots ADD COLUMN notify_allowed boolean NOT NULL DEFAULT false;
-- { broadcast_on, group_on, text, group_chat, group_topic, buttons: [{ label, kind: 'bot' | 'dm' | 'link', value }] }
ALTER TABLE hosted_bots ADD COLUMN notify jsonb NOT NULL DEFAULT '{}';
-- One announcement waiting to be sent, written in the same step that delivers the key, so a purchase is announced at most once per kind.
CREATE TABLE bot_purchase_notices (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('broadcast','group')),
  -- The finished message (the buyer's name and the item are already filled in) and its link buttons [{ text, url }].
  body varchar(1500) NOT NULL,
  buttons jsonb NOT NULL DEFAULT '[]',
  -- group: the chat it goes to and, when set, the topic inside it.
  chat varchar(64) NOT NULL DEFAULT '',
  topic bigint,
  -- broadcast: the buyer is skipped, and cursor_id is the last customer already served.
  buyer bigint NOT NULL,
  cursor_id bigint NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_id, kind)
);
CREATE INDEX bot_purchase_notices_queued ON bot_purchase_notices(created_at) WHERE state = 'queued';
