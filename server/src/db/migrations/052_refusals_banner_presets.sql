-- Reseller role banners: was_reseller remembers that a customer has been a reseller before, so turning the role on again says "reactivated".
ALTER TABLE bot_users ADD COLUMN was_reseller boolean NOT NULL DEFAULT false;
UPDATE bot_users SET was_reseller=true WHERE is_reseller;
-- Own stock: the bot owner's last choice of the "Duplicate alert" switch on the Add keys box.
ALTER TABLE hosted_bots ADD COLUMN own_dup_alert boolean NOT NULL DEFAULT true;
CREATE INDEX bot_own_keys_text ON bot_own_keys(bot_id, lower(key_text));
-- A bot owner's saved price lists ("presets"): the user and reseller price of each plan, to put back in one tap.
CREATE TABLE bot_price_presets (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  name varchar(40) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bot_price_presets_name ON bot_price_presets(bot_id, lower(name));
CREATE TABLE bot_price_preset_prices (
  preset_id uuid NOT NULL REFERENCES bot_price_presets(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise >= 0),
  reseller_price_paise bigint NOT NULL DEFAULT 0 CHECK (reseller_price_paise >= 0),
  PRIMARY KEY (preset_id, plan_id)
);
