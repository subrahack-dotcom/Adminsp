-- Sharing a saved price list with another user (owner's rule 2026-12-22): the owner of a preset gets a share code for it, and
-- whoever types that code gets their own copy. NULL = not shared; taking the code away stops new copies.
ALTER TABLE sub_price_presets ADD COLUMN share_code varchar(16);
CREATE UNIQUE INDEX sub_price_presets_share ON sub_price_presets(share_code) WHERE share_code IS NOT NULL;
ALTER TABLE bot_price_presets ADD COLUMN share_code varchar(16);
CREATE UNIQUE INDEX bot_price_presets_share ON bot_price_presets(share_code) WHERE share_code IS NOT NULL;
