-- A product that is new in the shop is put into a bot hidden and marked new, until its owner shows it (owner's rule 2026-12-26).
ALTER TABLE bot_products ADD COLUMN is_new boolean NOT NULL DEFAULT false;
