-- A bot owner's own premium (Telegram custom) emojis. The owner sends them to their own bot from the bot admin account; the bot keeps
-- each one here with a small picture for the website. They belong to that bot only: no other bot owner sees or can use them.
-- `n` is the short number the owner's design refers to: {e<n>} in a text, "icon": <n> on a button. A number is never given twice,
-- so a removed emoji simply stops showing instead of turning into another one.
ALTER TABLE hosted_bots ADD COLUMN emoji_seq integer NOT NULL DEFAULT 0;
CREATE TABLE bot_emojis (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  n integer NOT NULL,
  emoji_id varchar(40) NOT NULL,
  fallback varchar(16) NOT NULL DEFAULT '',   -- the normal emoji Telegram shows where a premium one cannot be shown
  image bytea,                                -- Telegram's own small still picture of the emoji, when it could be fetched
  image_type text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, n),
  UNIQUE (bot_id, emoji_id)
);
