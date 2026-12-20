-- A seller's saved price lists for sub-sellers ("presets"). They belong to the seller, never to one sub-seller,
-- so deleting a sub-seller leaves every preset in place.
CREATE TABLE sub_price_presets (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sub_price_presets_name ON sub_price_presets(user_id, lower(name));
CREATE TABLE sub_price_preset_prices (
  preset_id uuid NOT NULL REFERENCES sub_price_presets(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES product_plans(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  PRIMARY KEY (preset_id, plan_id)
);
