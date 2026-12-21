-- Master price presets (main admin): the User, Reseller, Pro Reseller and default bot prices of every plan under one name.
-- A preset remembers a plan by its product name and plan name, never by its id, so it survives a product being deleted and
-- loaded again and finds the plan by name the next time.
CREATE TABLE master_price_presets (
  id uuid PRIMARY KEY,
  name varchar(40) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX master_price_presets_name ON master_price_presets(lower(name));
CREATE TABLE master_price_preset_prices (
  preset_id uuid NOT NULL REFERENCES master_price_presets(id) ON DELETE CASCADE,
  product_key text NOT NULL,
  plan_key text NOT NULL,
  product_name text NOT NULL,
  plan_label text NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents >= 0),
  reseller_price_cents bigint CHECK (reseller_price_cents >= 0),
  pro_price_cents bigint CHECK (pro_price_cents >= 0),
  bot_price_paise bigint CHECK (bot_price_paise >= 0),
  bot_reseller_price_paise bigint CHECK (bot_reseller_price_paise >= 0),
  PRIMARY KEY (preset_id, product_key, plan_key)
);
-- A bot owner's and a seller's presets also remember the product and plan name, so their prices come back by name when a
-- product was deleted and loaded again (its plans get new ids then).
ALTER TABLE bot_price_preset_prices ADD COLUMN product_name text NOT NULL DEFAULT '', ADD COLUMN plan_label text NOT NULL DEFAULT '';
UPDATE bot_price_preset_prices x SET product_name=p.name, plan_label=pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE pl.id=x.plan_id;
UPDATE bot_price_preset_prices x SET product_name=p.name, plan_label=pl.label FROM bot_own_plans pl JOIN bot_own_products p ON p.id=pl.product_id WHERE pl.id=x.plan_id;
-- A seller's preset no longer loses a price when its plan is deleted.
ALTER TABLE sub_price_preset_prices DROP CONSTRAINT IF EXISTS sub_price_preset_prices_plan_id_fkey;
ALTER TABLE sub_price_preset_prices ADD COLUMN product_name text NOT NULL DEFAULT '', ADD COLUMN plan_label text NOT NULL DEFAULT '';
UPDATE sub_price_preset_prices x SET product_name=p.name, plan_label=pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE pl.id=x.plan_id;
