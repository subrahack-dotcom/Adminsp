-- Every price a supplier sent for a plan at the last Load (source_prices: field -> { cents, paise }), and the
-- default prices a hosted bot starts with for it when its owner loads products (NULL = no default chosen).
ALTER TABLE product_plans
  ADD COLUMN source_prices jsonb,
  ADD COLUMN bot_price_paise bigint,
  ADD COLUMN bot_reseller_price_paise bigint;
