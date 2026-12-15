-- Shop features: seller logins, plans, own stock, sales, settings, managers and API usage.
ALTER TABLE admin_sessions ADD COLUMN actor text NOT NULL DEFAULT 'admin';
ALTER TABLE admin_logs ADD COLUMN actor text NOT NULL DEFAULT 'admin';

ALTER TABLE users ADD COLUMN password_hash text;
ALTER TABLE users ADD COLUMN parent_id uuid REFERENCES users(id);
ALTER TABLE users ADD COLUMN tier text NOT NULL DEFAULT 'user' CHECK (tier IN ('user','reseller','pro'));
ALTER TABLE users ADD COLUMN can_add_funds boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN can_sub_sellers boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN api_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN api_rate_limit integer CHECK (api_rate_limit BETWEEN 1 AND 6000);
-- Balance credited per $1 paid, in basis points (10000 = $1).
ALTER TABLE users ADD COLUMN deposit_rate_bp integer NOT NULL DEFAULT 10000 CHECK (deposit_rate_bp BETWEEN 1 AND 1000000);
CREATE INDEX users_parent ON users(parent_id);

ALTER TABLE products ALTER COLUMN price_cents SET DEFAULT 0;
ALTER TABLE products ADD COLUMN badge varchar(60) NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN source text NOT NULL DEFAULT 'stock' CHECK (source IN ('stock','haxxcker','license','apex','seller','elitehaxx','dolphin'));
ALTER TABLE products ADD COLUMN source_ref varchar(100) NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN reset_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE product_plans (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label varchar(60) NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  reseller_price_cents bigint CHECK (reseller_price_cents BETWEEN 0 AND 9999999999),
  source_plan_id varchar(100) NOT NULL DEFAULT '',
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_plans_product ON product_plans(product_id, position);

CREATE TABLE key_sales (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  product_id uuid,
  plan_id uuid,
  product_name varchar(200) NOT NULL,
  plan_label varchar(60) NOT NULL,
  key_text text NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  via text NOT NULL CHECK (via IN ('api','dashboard')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX key_sales_created ON key_sales(created_at DESC, id);
CREATE INDEX key_sales_user ON key_sales(user_id, created_at DESC);

CREATE TABLE stock_keys (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES product_plans(id) ON DELETE CASCADE,
  key_text text NOT NULL,
  sale_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, key_text)
);
CREATE INDEX stock_keys_available ON stock_keys(plan_id, sale_id, created_at);

CREATE TABLE custom_prices (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES product_plans(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  PRIMARY KEY (user_id, plan_id)
);

CREATE TABLE hidden_products (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, product_id)
);

ALTER TABLE deposits ADD COLUMN method text NOT NULL DEFAULT 'manual' CHECK (method IN ('upi','usdt','manual'));
ALTER TABLE deposits ADD COLUMN credited_cents bigint;

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hosting_plans (
  id uuid PRIMARY KEY,
  label varchar(40) NOT NULL,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 3650),
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE managers (
  id uuid PRIMARY KEY,
  username varchar(80) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  permissions jsonb NOT NULL DEFAULT '[]',
  disabled boolean NOT NULL DEFAULT false,
  totp_secret text,
  totp_enabled boolean NOT NULL DEFAULT false,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  limited integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
