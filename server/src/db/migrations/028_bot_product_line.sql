-- Each product of a hosted bot is shown on a half line (two side by side) or on a full line of its own; the bot owner chooses per product.
ALTER TABLE bot_products ADD COLUMN full_line boolean NOT NULL DEFAULT false;
