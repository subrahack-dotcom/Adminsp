-- Shop users can protect their own sign-in with an authenticator app, like admins and managers.
ALTER TABLE users ADD COLUMN totp_secret text;
ALTER TABLE users ADD COLUMN totp_enabled boolean NOT NULL DEFAULT false;
