-- Products can come from a parent Admin Shop ("upstream"); plans remember the parent's cost.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_source_check;
ALTER TABLE products ADD CONSTRAINT products_source_check CHECK (source IN ('stock','upstream','haxxcker','license','apex','seller','elitehaxx','dolphin'));
ALTER TABLE product_plans ADD COLUMN cost_cents bigint CHECK (cost_cents BETWEEN 0 AND 9999999999);
