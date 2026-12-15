-- Add Balance inside a hosted bot: one row per payment a bot customer opened through that bot owner's own gateway.
-- The customer's rupee wallet is credited once, when the gateway reports the order as received.
CREATE TABLE bot_deposits (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 10000000),
  gateway_order_id varchar(80) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  checked_at timestamptz,
  paid_at timestamptz,
  UNIQUE (bot_id, gateway_order_id),
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE INDEX bot_deposits_user ON bot_deposits(bot_id, tg_user_id, created_at DESC);
CREATE INDEX bot_deposits_pending ON bot_deposits(checked_at) WHERE status = 'pending';
-- What the bot is waiting for the customer to type next ('' = nothing, 'amount' = a custom Add Balance amount).
ALTER TABLE bot_users ADD COLUMN input_state varchar(20) NOT NULL DEFAULT '';
