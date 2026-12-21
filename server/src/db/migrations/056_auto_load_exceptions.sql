-- Exception list of the automatic Load (owner's rule, 2026-12-21): a plan the main admin put in exception keeps its
-- original and every price whatever the supplier's price does, and no notification is written about it.
ALTER TABLE product_plans ADD COLUMN auto_load_skip boolean NOT NULL DEFAULT false;
