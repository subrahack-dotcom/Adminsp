-- More of what a customer brings along from the owner's old bot.
-- Everything else the old bot kept on an order or a payment that a hosted bot has no column for: the payment gateway's own
-- reference number, the request numbers, when it was paid or ran out, the duration and quantity. History only; never read for money.
ALTER TABLE bot_purchases ADD COLUMN old_details jsonb NOT NULL DEFAULT '{}';
ALTER TABLE bot_deposits ADD COLUMN old_details jsonb NOT NULL DEFAULT '{}';
-- What the old bot's admin did to a customer by hand: wallet credit and debit, reseller on/off, refund, manual delivery.
-- tg_user_id is empty when the old line names no customer this bot has.
CREATE TABLE bot_old_admin_log (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint,
  admin_id bigint,
  action varchar(80) NOT NULL,
  details varchar(500) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL
);
CREATE INDEX bot_old_admin_log_user ON bot_old_admin_log(bot_id, tg_user_id, created_at DESC);
