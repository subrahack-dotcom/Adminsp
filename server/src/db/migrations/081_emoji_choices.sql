-- Owner's rule (2026-12-30): a normal emoji shows as a premium one only where the main admin chose which premium emoji stands for it.
-- Before this, the first saved emoji that Telegram tied to that normal emoji was used, which put logos into alerts.
-- `normal` is the emoji without its invisible "picture" mark (so one emoji is one row); `shown` is it as the admin gave it.
-- The table starts empty: until the admin chooses, every emoji stays normal.
CREATE TABLE emoji_choices (
  normal varchar(64) PRIMARY KEY,
  shown varchar(64) NOT NULL,
  emoji_id varchar(40) NOT NULL REFERENCES shared_emojis(emoji_id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);
