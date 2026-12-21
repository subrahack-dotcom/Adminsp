-- Owner's rule (2026-12-21): every shop user is told when a price they pay goes up or down and when a product is new
-- in the shop, and anyone who allows it gets each notification as a browser push too.
-- Products that exist today were never "new": only a product added after this is announced.
ALTER TABLE products ADD COLUMN announced_at timestamptz;
UPDATE products SET announced_at=now();
-- The prices the users were last told about; a difference to product_plans is a price change to announce.
CREATE TABLE plan_told_prices (
  plan_id uuid PRIMARY KEY REFERENCES product_plans(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL,
  reseller_price_cents bigint,
  pro_price_cents bigint,
  cost_cents bigint
);
INSERT INTO plan_told_prices(plan_id,price_cents,reseller_price_cents,pro_price_cents,cost_cents)
  SELECT id,price_cents,reseller_price_cents,pro_price_cents,cost_cents FROM product_plans;
-- One row per browser that allowed notifications: a shop user's, or the main admin's (no user row, as in user_notices).
CREATE TABLE push_subscriptions (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  for_admin boolean NOT NULL DEFAULT false,
  endpoint varchar(1000) NOT NULL UNIQUE,
  p256dh varchar(200) NOT NULL,
  auth varchar(100) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_subscriptions_owner CHECK ((user_id IS NOT NULL) <> for_admin)
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);
-- A copy is pushed once. Copies that exist today count as pushed, so nobody gets old notifications at the first start.
ALTER TABLE user_notices ADD COLUMN pushed_at timestamptz;
UPDATE user_notices SET pushed_at=now();
CREATE INDEX user_notices_unpushed ON user_notices(id) WHERE pushed_at IS NULL;
