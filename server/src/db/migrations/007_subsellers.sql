-- Sub-seller pricing set by the parent seller, and the parent's bonus on each sub-seller purchase.
ALTER TABLE users ADD COLUMN use_parent_price boolean NOT NULL DEFAULT false;
CREATE TABLE sub_default_prices (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES product_plans(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  PRIMARY KEY (user_id, plan_id)
);
ALTER TABLE key_sales ADD COLUMN bonus_user_id uuid;
ALTER TABLE key_sales ADD COLUMN bonus_cents bigint NOT NULL DEFAULT 0 CHECK (bonus_cents BETWEEN 0 AND 9999999999);
CREATE INDEX key_sales_bonus ON key_sales(bonus_user_id);
