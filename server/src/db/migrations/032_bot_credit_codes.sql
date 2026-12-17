-- Redeem codes for bot credit: the admin makes a code worth an amount and gives it to a seller, who redeems it once
-- on their Bot Hosting page. A code works one time, for one seller.
CREATE TABLE bot_credit_codes (
  id uuid PRIMARY KEY,
  code varchar(40) NOT NULL UNIQUE,
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9999999999),
  created_at timestamptz NOT NULL DEFAULT now(),
  redeemed_by uuid REFERENCES users(id),
  redeemed_at timestamptz
);
CREATE INDEX bot_credit_codes_created ON bot_credit_codes(created_at DESC, id);
