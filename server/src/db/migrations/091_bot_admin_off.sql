-- Owner's rule (2027-01-02): the main admin can switch any hosted bot off and on again. While admin_off is set the bot stays
-- offline whatever its owner does. (A bot whose owner's account is banned is offline too; that is read from users.status, not stored here.)
ALTER TABLE hosted_bots ADD COLUMN admin_off boolean NOT NULL DEFAULT false;
