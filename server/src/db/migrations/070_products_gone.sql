-- Owner's rule (2026-12-25): a product the Parent Shop no longer offers is hidden (active=false), not deleted, so its margins and
-- every bot's own price stay. gone_at marks that the Load hid it, so the Load shows it again when the supplier brings it back.
ALTER TABLE products ADD COLUMN gone_at timestamptz;
