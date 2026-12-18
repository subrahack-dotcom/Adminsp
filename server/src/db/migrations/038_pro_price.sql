-- A third selling price: Pro Resellers. Empty means they pay the reseller price (or the normal price when that is empty too).
ALTER TABLE product_plans ADD COLUMN pro_price_cents bigint CHECK (pro_price_cents BETWEEN 0 AND 9999999999);
