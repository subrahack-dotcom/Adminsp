-- Owner's rules (2026-12-21).
-- Design: one letter style for the name of every button the bot shows (see server/src/bot/fonts.js). 'none' is plain text.
ALTER TABLE hosted_bots ADD COLUMN button_font text NOT NULL DEFAULT 'none';
-- The payment's own UPI link, so the "Pay by link" button under its QR can open the customer's UPI app (/pay/<payment id>).
ALTER TABLE bot_deposits ADD COLUMN upi_link text;
