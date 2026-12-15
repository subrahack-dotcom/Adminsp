-- New orders only. Historical settled key_sales are deliberately unchanged.
ALTER TABLE product_plans ADD COLUMN needs_guild_id boolean NOT NULL DEFAULT false;
CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  product_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  product_name varchar(200) NOT NULL,
  plan_label varchar(60) NOT NULL,
  upstream_product_id varchar(100) NOT NULL,
  guild_id varchar(30),
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  bonus_user_id uuid,
  bonus_cents bigint NOT NULL DEFAULT 0,
  via text NOT NULL CHECK (via IN ('api','dashboard')),
  idempotency_key varchar(100) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','refunded')),
  delivery jsonb NOT NULL DEFAULT '{}',
  upstream_state varchar(30) NOT NULL DEFAULT '',
  upstream_launch_id varchar(100),
  review_note varchar(1000) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX purchase_orders_user ON purchase_orders(user_id,created_at DESC,id);
CREATE INDEX purchase_orders_status ON purchase_orders(status,created_at DESC,id);