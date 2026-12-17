-- One setting per hosted bot, chosen in Design: every product button is on a half line (two side by side) or every one is on a full line.
-- It replaces the per-product choice of 028, which the owner did not want.
ALTER TABLE hosted_bots ADD COLUMN products_full_line boolean NOT NULL DEFAULT false;
ALTER TABLE bot_products DROP COLUMN full_line;
