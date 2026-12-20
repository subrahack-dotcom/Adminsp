-- Details a customer brings along from the owner's old bot, which a hosted bot had no place for.
-- The phone number the customer gave the old bot.
ALTER TABLE bot_users ADD COLUMN phone varchar(30) NOT NULL DEFAULT '';
-- The order number the old bot gave a purchase, and what the old bot noted on it (for example a manual delivery or refund).
ALTER TABLE bot_purchases ADD COLUMN old_ref varchar(80) NOT NULL DEFAULT '';
ALTER TABLE bot_purchases ADD COLUMN old_note varchar(300) NOT NULL DEFAULT '';
-- Every line of a customer's wallet in the old bot: credits by the admin, top-ups, purchases and refunds.
-- It is history only and never moves money; in_history marks the lines that are not already shown as an order or a deposit.
CREATE TABLE bot_wallet_lines (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint NOT NULL,
  delta_paise bigint NOT NULL,
  note varchar(300) NOT NULL DEFAULT '',
  ref varchar(120) NOT NULL DEFAULT '',
  by_admin bigint,
  in_history boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE INDEX bot_wallet_lines_user ON bot_wallet_lines(bot_id, tg_user_id, created_at DESC);
