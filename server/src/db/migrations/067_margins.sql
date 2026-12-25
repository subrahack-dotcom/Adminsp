-- Pricing by margin only (owner's rule 2026-12-25): a product and a plan may carry their own margin; the default lives in settings (margin_default).
ALTER TABLE products ADD COLUMN IF NOT EXISTS margins jsonb;
ALTER TABLE product_plans ADD COLUMN IF NOT EXISTS margins jsonb;
-- Loaded before any default margin was saved: kept off sale, put on sale when the default margin is saved.
ALTER TABLE products ADD COLUMN IF NOT EXISTS awaiting_margin boolean NOT NULL DEFAULT false;
-- What each supplier offered so far, so the automatic Load adds only what is really new and never brings back a deleted product.
CREATE TABLE IF NOT EXISTS supplier_seen (source text NOT NULL, ref text NOT NULL, PRIMARY KEY (source, ref));
