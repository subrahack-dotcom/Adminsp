-- Owner's rule (2026-12-19): one product may sit in several default categories, so a Load files it in each of them.
ALTER TABLE bot_default_category_products DROP CONSTRAINT bot_default_category_products_pkey;
ALTER TABLE bot_default_category_products ADD PRIMARY KEY (category_id, product_id);
CREATE INDEX bot_default_category_products_product ON bot_default_category_products(product_id);
