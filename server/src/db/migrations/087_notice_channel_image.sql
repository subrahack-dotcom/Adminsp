-- The purchase message can also be posted in a Telegram channel (hosted_bots.notify gains channel_on and channel_chat).
ALTER TABLE bot_purchase_notices DROP CONSTRAINT bot_purchase_notices_kind_check;
ALTER TABLE bot_purchase_notices ADD CONSTRAINT bot_purchase_notices_kind_check CHECK (kind IN ('broadcast','group','channel'));
-- The one picture a bot owner may put above the purchase message. Kept out of hosted_bots, which is read for every customer update.
-- file_id: Telegram's own name for the picture once this bot has sent it, so a long customer list does not upload it again and again.
CREATE TABLE bot_notice_images (
  bot_id uuid PRIMARY KEY REFERENCES hosted_bots(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  image bytea NOT NULL,
  image_type text NOT NULL CHECK (image_type IN ('image/jpeg','image/png')),
  file_id varchar(300) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
