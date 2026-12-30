-- Owner's rule (2026-12-30): a bot owner may give a product their own name and their own button colour, in their bot only.
-- Both live here, beside the bot's other switches for that product. The shop's product (its name, source_ref, ids, plans, margins)
-- is never touched, so a Load, an auto load, a delete-and-load-again and every price rule find the product exactly as before.
-- display_name '' = the shop's own name; color '' = the standard blue button.
ALTER TABLE bot_products ADD COLUMN display_name varchar(40) NOT NULL DEFAULT '';
ALTER TABLE bot_products ADD COLUMN color varchar(10) NOT NULL DEFAULT '';
