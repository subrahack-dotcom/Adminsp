-- A bot owner can hide one product from their bot's customers without touching its prices.
ALTER TABLE bot_products ADD COLUMN hidden boolean NOT NULL DEFAULT false;
