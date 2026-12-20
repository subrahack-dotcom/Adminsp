-- Extra owners of a hosted bot: Telegram IDs that get the same Admin Panel inside the bot as the bot admin its buyer gave.
-- The bot admin itself stays in admin_telegram_id and is never in this list. Example: ["5400113187","6100224455"]
ALTER TABLE hosted_bots ADD COLUMN owner_ids jsonb NOT NULL DEFAULT '[]';
