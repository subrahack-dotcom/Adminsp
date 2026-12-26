-- Owner's rule (2026-12-26): a supplier product that is deleted and later loaded again comes back with the margins it had, in the shop
-- and in every bot. What is remembered at the delete: the product's and each plan's own id and margins, by the supplier's own names.
-- The Load that brings it back gives it the same ids again, so everything saved under them (a bot's margins, its hidden flag) fits again.
CREATE TABLE deleted_products (
  source text NOT NULL, source_ref text NOT NULL, product_id uuid NOT NULL, margins jsonb, deleted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_ref)
);
CREATE TABLE deleted_plans (
  source text NOT NULL, source_ref text NOT NULL, source_plan_id text NOT NULL, plan_id uuid NOT NULL, margins jsonb,
  PRIMARY KEY (source, source_ref, source_plan_id)
);
