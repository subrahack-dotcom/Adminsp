-- 011_hosted_bots.sql was edited after an earlier version had already run on the live database.
-- This brings both bot hosting tables to the shape 011 describes, whichever version ran. Safe to run on any of them.
ALTER TABLE hosted_bots ADD COLUMN IF NOT EXISTS bot_username varchar(64) NOT NULL DEFAULT '';
-- Rows created before this column existed get 0 (no Telegram admin yet); new rows must supply it.
ALTER TABLE hosted_bots ADD COLUMN IF NOT EXISTS admin_telegram_id bigint NOT NULL DEFAULT 0;
ALTER TABLE hosted_bots ALTER COLUMN admin_telegram_id DROP DEFAULT;
ALTER TABLE hosted_bots ADD COLUMN IF NOT EXISTS running boolean NOT NULL DEFAULT false;
ALTER TABLE hosted_bots ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS hosted_bots_user ON hosted_bots(user_id, created_at);

CREATE TABLE IF NOT EXISTS hosting_payments (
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
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS bot_id uuid;
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS bot_name varchar(60) NOT NULL DEFAULT '';
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS plan_label varchar(40) NOT NULL DEFAULT '';
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS days integer NOT NULL DEFAULT 0;
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'new';
ALTER TABLE hosting_payments ADD COLUMN IF NOT EXISTS idempotency_key varchar(100);
UPDATE hosting_payments SET idempotency_key = id::text WHERE idempotency_key IS NULL;
ALTER TABLE hosting_payments ALTER COLUMN idempotency_key SET NOT NULL;
ALTER TABLE hosting_payments ALTER COLUMN bot_name DROP DEFAULT;
ALTER TABLE hosting_payments ALTER COLUMN plan_label DROP DEFAULT;
ALTER TABLE hosting_payments ALTER COLUMN days DROP DEFAULT;
ALTER TABLE hosting_payments ALTER COLUMN kind DROP DEFAULT;
-- Replays are matched on (user_id, idempotency_key); an older table may lack that uniqueness.
CREATE UNIQUE INDEX IF NOT EXISTS hosting_payments_user_key ON hosting_payments(user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS hosting_payments_user ON hosting_payments(user_id, created_at DESC);
