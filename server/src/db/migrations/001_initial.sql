CREATE TABLE admin_sessions (
  token_hash text PRIMARY KEY,
  credential_version text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at);

CREATE TABLE rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX rate_limit_expiry ON rate_limit_buckets(expires_at);

-- These are managed seller/business records, not admin login accounts.
CREATE TABLE users (
  id uuid PRIMARY KEY,
  username varchar(80) NOT NULL UNIQUE,
  name varchar(200) NOT NULL,
  email varchar(254),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','banned')),
  balance_cents bigint NOT NULL DEFAULT 0 CHECK (balance_cents BETWEEN 0 AND 9999999999),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_created ON users(created_at DESC, id);

CREATE TABLE products (
  id uuid PRIMARY KEY,
  name varchar(200) NOT NULL,
  sku varchar(100) NOT NULL UNIQUE,
  category varchar(100) NOT NULL DEFAULT '',
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  stock integer NOT NULL DEFAULT 0 CHECK (stock BETWEEN 0 AND 1000000000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_created ON products(created_at DESC, id);

CREATE TABLE deposits (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9999999999),
  reference varchar(100) NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  note varchar(1000) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE INDEX deposits_created ON deposits(created_at DESC, id);

CREATE TABLE balance_transactions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  delta_cents bigint NOT NULL CHECK (delta_cents <> 0),
  balance_after_cents bigint NOT NULL CHECK (balance_after_cents BETWEEN 0 AND 9999999999),
  deposit_id uuid UNIQUE REFERENCES deposits(id),
  idempotency_key varchar(100) UNIQUE,
  note varchar(1000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX balance_transactions_user ON balance_transactions(user_id, created_at DESC);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  name varchar(200) NOT NULL,
  token_hash text NOT NULL UNIQUE,
  prefix varchar(20) NOT NULL,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_created ON api_keys(created_at DESC, id);

CREATE TABLE admin_logs (
  id bigserial PRIMARY KEY,
  action varchar(100) NOT NULL,
  entity_type varchar(50) NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}',
  ip varchar(100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_logs_created ON admin_logs(created_at DESC, id);
CREATE INDEX admin_logs_action ON admin_logs(action);