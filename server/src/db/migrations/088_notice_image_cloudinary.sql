-- The picture above the purchase message is kept in the owner's Cloudinary account (src/cloudinary.js): the row only names where it is.
-- A picture saved before this (image is set) is moved there the next time it is read; until then it is sent from here as before.
ALTER TABLE bot_notice_images ALTER COLUMN image DROP NOT NULL;
ALTER TABLE bot_notice_images ALTER COLUMN image_type DROP NOT NULL;
ALTER TABLE bot_notice_images ADD COLUMN image_url varchar(500) NOT NULL DEFAULT '';
ALTER TABLE bot_notice_images ADD COLUMN image_public_id varchar(300) NOT NULL DEFAULT '';
ALTER TABLE bot_notice_images ADD CONSTRAINT bot_notice_images_place_check CHECK (image IS NOT NULL OR image_url <> '');
