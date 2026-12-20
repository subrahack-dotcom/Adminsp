-- The Telegram message that shows a payment's QR, so the bot can take it away when the QR expires unpaid.
ALTER TABLE bot_deposits ADD COLUMN message_id bigint;
