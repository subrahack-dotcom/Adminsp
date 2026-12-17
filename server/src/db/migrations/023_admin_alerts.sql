-- Admin alerts: a second Telegram bot (the owner's own "alert bot") privately tells the bot admin, and the Telegram IDs the owner added,
-- about deposits, wallet top-ups, new users, payments, purchases and refunds of one hosted bot. Nobody else receives them.
-- Closed for every bot until the shop admin opens it for that bot.
ALTER TABLE hosted_bots ADD COLUMN alerts_allowed boolean NOT NULL DEFAULT false;
-- { on, token, bot_username, send_admin, extra_ids: ['123456789'], events: { deposit, topup, new_user, payment, purchase, refund } }
ALTER TABLE hosted_bots ADD COLUMN alerts jsonb NOT NULL DEFAULT '{}';
-- How a purchase was paid: from the wallet, or by a UPI payment made for that plan.
ALTER TABLE bot_purchases ADD COLUMN paid_by text NOT NULL DEFAULT 'wallet' CHECK (paid_by IN ('wallet','upi'));
-- One alert waiting to be sent. An event is alerted at most once (bot, kind, ref). The text is emptied once it was sent.
CREATE TABLE bot_admin_alerts (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  kind text NOT NULL,
  ref text NOT NULL,
  body varchar(2000) NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bot_id, kind, ref)
);
CREATE INDEX bot_admin_alerts_queued ON bot_admin_alerts(created_at) WHERE state = 'queued';
