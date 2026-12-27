-- When the customer was told "your payment is still being checked": the gateway could not confirm or deny a payment
-- by the time its QR ran out. Told once per payment (bot/deposits.js).
ALTER TABLE bot_deposits ADD COLUMN told_at timestamptz;
