-- Admin presets (owner's rule 2026-12-22): price lists the main admin builds by hand on the Presets page, in five kinds:
-- bot (user + reseller price in paise), sub (a sub-seller price in cents) and user / reseller / pro (the admin's own shop
-- price of that account type, in cents). Like a master preset, a price remembers its plan by product name and plan name,
-- never by id, so it survives a product being deleted and loaded again.
-- official: a bot preset every bot owner sees under Price presets and can use. share_code: the SP-/BP- code of a sub or bot preset.
CREATE TABLE admin_presets (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('bot','sub','user','reseller','pro')),
  name varchar(40) NOT NULL,
  official boolean NOT NULL DEFAULT false CHECK (NOT official OR kind='bot'),
  share_code varchar(16),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_presets_name ON admin_presets(kind, lower(name));
CREATE UNIQUE INDEX admin_presets_share ON admin_presets(share_code) WHERE share_code IS NOT NULL;
CREATE TABLE admin_preset_prices (
  preset_id uuid NOT NULL REFERENCES admin_presets(id) ON DELETE CASCADE,
  product_key text NOT NULL,
  plan_key text NOT NULL,
  product_name text NOT NULL,
  plan_label text NOT NULL,
  price bigint NOT NULL CHECK (price BETWEEN 0 AND 999999999900),
  reseller_price bigint NOT NULL DEFAULT 0 CHECK (reseller_price BETWEEN 0 AND 999999999900),
  PRIMARY KEY (preset_id, product_key, plan_key)
);
