-- "Your stock" on a supplier product in the main shop (owner's rule, 2026-12-29): the main admin can add keys of their own to any plan
-- that delivers a key, also a plan that comes from a supplier's API. A sale gives one of those keys first and orders from the supplier
-- only when none is left. your_stock marks a key that was added for that purpose. Keys left over on a product from before it was
-- linked to a supplier are not marked, so they stay unused exactly as before and are never sold by surprise.
ALTER TABLE stock_keys ADD COLUMN your_stock boolean NOT NULL DEFAULT false;
