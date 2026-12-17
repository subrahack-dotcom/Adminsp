-- Which version of the server delivered a purchase, and why no purchase message was made for it (empty when one was made).
-- A sale delivered after this file was applied that still has an empty served_by was handled by an older copy of the server
-- left running on the same database; Manage My Shop says so, because such a sale sends no purchase message and no admin alert.
ALTER TABLE bot_purchases ADD COLUMN served_by text NOT NULL DEFAULT '';
ALTER TABLE bot_purchases ADD COLUMN notice_note text NOT NULL DEFAULT '';
