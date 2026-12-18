-- The reason a user was banned. The banned user sees it on the sign-in page after entering the right password.
ALTER TABLE users ADD COLUMN ban_reason text;
