-- Event discount (owner's request 2027-01-01): a bot owner takes a percentage or a fixed rupee amount off their bot's prices for a while,
-- for every product or for one product. A product's own discount, while it is on, is used instead of the all-products one.
-- product_id is the all-zero id for "all products" (ALL_PRODUCTS in server/src/bot/plan-margins.js), so one row per bot and product.
-- The price after a discount is worked out live and is never below what the bot owner pays for the plan (discountPrice, same file).
CREATE TABLE bot_discounts (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  product_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  kind text NOT NULL CHECK (kind IN ('pct', 'fixed')),
  value numeric(12,2) NOT NULL CHECK (value > 0 AND value <= 9999999),
  label varchar(24) NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, product_id),
  CHECK (kind <> 'pct' OR value <= 99)
);
