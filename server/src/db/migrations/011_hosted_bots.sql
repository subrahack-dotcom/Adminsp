-- Bot hosting: bots a seller rents by plan, and what they paid for them.
CREATE TABLE hosted_bots (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  name varchar(60) NOT NULL,
  -- Needed to run the bot; never returned by any endpoint.
  bot_token text NOT NULL UNIQUE,
  bot_username varchar(64) NOT NULL DEFAULT '',
  -- Telegram user who may use the bot's /admin menu.
  admin_telegram_id bigint NOT NULL,
  running boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hosted_bots_user ON hosted_bots(user_id, created_at);

CREATE TABLE hosting_payments (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  bot_id uuid,
  bot_name varchar(60) NOT NULL,
  plan_label varchar(40) NOT NULL,
  days integer NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  kind text NOT NULL CHECK (kind IN ('new','renew')),
  idempotency_key varchar(100) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX hosting_payments_user ON hosting_payments(user_id, created_at DESC);
