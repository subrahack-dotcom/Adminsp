-- A bot owner's own products: made by the reseller in Manage My Shop, with keys the reseller uploads. A sale gives one of those
-- keys at once; the reseller's wallet in this shop is not used, because nothing is bought from this shop.
CREATE TABLE bot_own_products (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  name varchar(60) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bot_own_products_name ON bot_own_products(bot_id, lower(name));
CREATE TABLE bot_own_plans (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES bot_own_products(id) ON DELETE CASCADE,
  label varchar(60) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_own_plans_product ON bot_own_plans(product_id, created_at);
-- One uploaded key. purchase_id is set in the same step that takes the customer's money, so a key is never given twice.
CREATE TABLE bot_own_keys (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES bot_own_plans(id) ON DELETE CASCADE,
  key_text varchar(500) NOT NULL,
  purchase_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  sold_at timestamptz
);
CREATE INDEX bot_own_keys_free ON bot_own_keys(plan_id, id) WHERE purchase_id IS NULL;
CREATE UNIQUE INDEX bot_own_keys_purchase ON bot_own_keys(purchase_id) WHERE purchase_id IS NOT NULL;
-- True on a purchase that is delivered from the bot owner's own stock.
ALTER TABLE bot_purchases ADD COLUMN own_stock boolean NOT NULL DEFAULT false;
