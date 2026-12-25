-- Profit (owner's request 2026-12-25): what the supplier charged for a key is kept with the order and the sale, so a later cost change never rewrites an old profit.
-- NULL = sold before this file ran; the profit figure then uses the plan's cost of today.
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS cost_cents bigint;
ALTER TABLE key_sales ADD COLUMN IF NOT EXISTS cost_cents bigint;
