-- Premium emojis are kept once for the whole shop instead of once per bot: whatever one bot admin saves, every bot owner sees and can use.
-- `n` is the short number a design refers to ({e<n>}, "icon": <n>). Shared numbers start at 100001 so they can never be mistaken for a
-- bot's older own numbers (bot_emojis.n), which keep working for designs made before this change.
CREATE SEQUENCE shared_emoji_seq START 100001;
CREATE TABLE shared_emojis (
  n integer PRIMARY KEY,
  emoji_id varchar(40) NOT NULL UNIQUE,
  fallback varchar(16) NOT NULL DEFAULT '',
  image bytea,
  image_type text NOT NULL DEFAULT '',
  added_by_bot uuid REFERENCES hosted_bots(id) ON DELETE SET NULL,   -- the bot whose admin saved it; only that bot's owner may remove it
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO shared_emojis(n,emoji_id,fallback,image,image_type,added_by_bot,created_at)
  SELECT nextval('shared_emoji_seq'),emoji_id,fallback,image,image_type,bot_id,created_at
  FROM (SELECT DISTINCT ON (emoji_id) * FROM bot_emojis ORDER BY emoji_id,(image IS NULL),created_at) first ORDER BY created_at;
-- The picture now lives in the shared row only; a bot's own row keeps just its old number.
UPDATE bot_emojis SET image=NULL,image_type='';
