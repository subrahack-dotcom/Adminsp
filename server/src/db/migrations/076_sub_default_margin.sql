-- A seller's one default margin for all their sub-sellers (owner's rule 2026-12-27): {"kind":"pct"|"fixed","value":n}, fixed in dollars.
-- It is added to the seller's own price on every product; empty = no margin (the sub-seller pays the normal price, as before).
ALTER TABLE users ADD COLUMN sub_margin jsonb;
