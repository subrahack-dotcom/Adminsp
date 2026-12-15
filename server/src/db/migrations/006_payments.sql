-- UPI orders opened through the payment gateway. The wallet is credited once, when the gateway confirms the payment.
CREATE TABLE payment_orders (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  pay_cents bigint NOT NULL CHECK (pay_cents BETWEEN 1 AND 9999999999),
  credit_cents bigint NOT NULL CHECK (credit_cents BETWEEN 1 AND 9999999999),
  payable_inr numeric(12,2) NOT NULL CHECK (payable_inr > 0),
  gateway_order_id varchar(64) NOT NULL UNIQUE,
  upi_id varchar(200) NOT NULL DEFAULT '',
  upi_intent varchar(1000) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','cancelled')),
  utr varchar(100),
  deposit_id uuid REFERENCES deposits(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  checked_at timestamptz,
  paid_at timestamptz
);
CREATE INDEX payment_orders_user ON payment_orders(user_id, created_at DESC);
