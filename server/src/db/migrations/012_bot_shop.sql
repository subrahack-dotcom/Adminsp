-- Manage My Shop: what a seller sets for a hosted bot, and what the bot records about its customers.
-- Customer money inside a bot is in rupees (stored as paise); the seller's own wallet stays in cents.
ALTER TABLE hosted_bots ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
ALTER TABLE hosted_bots ADD COLUMN category_mode boolean NOT NULL DEFAULT false;
ALTER TABLE hosted_bots ADD COLUMN other_name varchar(30) NOT NULL DEFAULT 'Other';
ALTER TABLE hosted_bots ADD COLUMN other_emoji varchar(90) NOT NULL DEFAULT '';
ALTER TABLE hosted_bots ADD COLUMN restart_requested_at timestamptz;
ALTER TABLE hosted_bots ADD COLUMN last_error varchar(300) NOT NULL DEFAULT '';
ALTER TABLE hosted_bots ADD COLUMN token_problem boolean NOT NULL DEFAULT false;
-- A bot shows RUNNING only once its process reports in; a new bot starts as "starting".
ALTER TABLE hosted_bots ALTER COLUMN running SET DEFAULT false;

CREATE TABLE bot_plan_prices (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL,
  price_paise bigint NOT NULL DEFAULT 0 CHECK (price_paise BETWEEN 0 AND 99999999999),
  reseller_price_paise bigint NOT NULL DEFAULT 0 CHECK (reseller_price_paise BETWEEN 0 AND 99999999999),
  PRIMARY KEY (bot_id, plan_id)
);
CREATE TABLE bot_products (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  emoji_id varchar(90) NOT NULL DEFAULT '',
  maintenance boolean NOT NULL DEFAULT false,
  stock_out boolean NOT NULL DEFAULT false,
  PRIMARY KEY (bot_id, product_id)
);
CREATE TABLE bot_categories (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  name varchar(30) NOT NULL,
  emoji_id varchar(90) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_categories_bot ON bot_categories(bot_id, created_at);
CREATE TABLE bot_category_products (
  category_id uuid NOT NULL REFERENCES bot_categories(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  PRIMARY KEY (category_id, product_id)
);
CREATE TABLE bot_users (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint NOT NULL,
  name varchar(200) NOT NULL DEFAULT '',
  username varchar(64) NOT NULL DEFAULT '',
  wallet_paise bigint NOT NULL DEFAULT 0 CHECK (wallet_paise BETWEEN 0 AND 99999999999),
  is_reseller boolean NOT NULL DEFAULT false,
  is_banned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, tg_user_id)
);
CREATE TABLE bot_user_prices (
  bot_id uuid NOT NULL,
  tg_user_id bigint NOT NULL,
  plan_id uuid NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 99999999999),
  PRIMARY KEY (bot_id, tg_user_id, plan_id),
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE TABLE bot_orders (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint NOT NULL,
  plan_id uuid,
  item varchar(300) NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 99999999999),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_orders_bot ON bot_orders(bot_id, created_at DESC);
CREATE TABLE bot_broadcasts (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  body varchar(3500) NOT NULL,
  state text NOT NULL CHECK (state IN ('running','done')),
  total integer NOT NULL DEFAULT 0,
  sent integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  blocked integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_broadcasts_bot ON bot_broadcasts(bot_id, created_at DESC);
CREATE TABLE bot_events (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  line varchar(500) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_events_bot ON bot_events(bot_id, id DESC);
