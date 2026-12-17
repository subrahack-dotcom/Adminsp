-- Bot credit: a second balance only the admin can give. It buys bot hosting (a new bot or a renewal) and nothing else;
-- it cannot be deposited, and it is never mixed into the normal wallet.
ALTER TABLE users ADD COLUMN bot_credit_cents bigint NOT NULL DEFAULT 0 CHECK (bot_credit_cents BETWEEN 0 AND 9999999999);
CREATE TABLE bot_credit_transactions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  delta_cents bigint NOT NULL,
  balance_after_cents bigint NOT NULL,
  idempotency_key varchar(100) UNIQUE,
  note varchar(1000) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_credit_transactions_user ON bot_credit_transactions(user_id, created_at DESC, id);
-- How much of a hosting payment was paid with bot credit; the rest of price_cents came from the wallet.
ALTER TABLE hosting_payments ADD COLUMN credit_cents bigint NOT NULL DEFAULT 0 CHECK (credit_cents >= 0);
