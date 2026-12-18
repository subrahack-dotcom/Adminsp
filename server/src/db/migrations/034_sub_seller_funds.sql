-- The first balance a sub-seller is created with stays with them: their seller can take back only what is above it.
ALTER TABLE users ADD COLUMN locked_start_cents bigint NOT NULL DEFAULT 0 CHECK (locked_start_cents >= 0);
-- A sub-seller's Add Funds is paid to their seller's own gateway account. The admin's switch per seller picks the
-- gateway that seller may use for it: on = famgateway.in (PanelPay hidden), off = PanelPay.
ALTER TABLE users ADD COLUMN sub_famgateway boolean NOT NULL DEFAULT false;
-- The seller's own gateway keys and rupees-per-dollar rate for their sub-sellers.
ALTER TABLE users ADD COLUMN sub_payment jsonb NOT NULL DEFAULT '{}'::jsonb;
-- One payment a sub-seller opened at their seller's gateway. When it is paid, credit_cents moves from the
-- seller's wallet to the sub-seller's wallet; 'held' = paid, waiting until the seller's wallet can cover it.
CREATE TABLE sub_deposits (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  parent_id uuid NOT NULL REFERENCES users(id),
  credit_cents bigint NOT NULL CHECK (credit_cents > 0),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  gateway text NOT NULL CHECK (gateway IN ('panelpay','famgateway')),
  gateway_order_id varchar(100) NOT NULL,
  upi_link text NOT NULL DEFAULT '',
  payment_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','held','expired','cancelled')),
  expires_at timestamptz NOT NULL,
  checked_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sub_deposits_user ON sub_deposits(user_id, created_at DESC);
CREATE INDEX sub_deposits_parent ON sub_deposits(parent_id, created_at DESC);
