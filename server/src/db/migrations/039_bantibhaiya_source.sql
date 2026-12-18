-- A second supplier: products loaded from Bantibhaiya Shop carry the source 'bantibhaiya'.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_source_check;
ALTER TABLE products ADD CONSTRAINT products_source_check CHECK (source IN ('stock','upstream','bantibhaiya','haxxcker','license','apex','seller','elitehaxx','dolphin'));
