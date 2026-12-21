-- Owner's rules (2026-12-21).
-- Send Notification: besides everyone and one user, one kind of account (users, resellers, pro resellers, sub-sellers).
ALTER TABLE notices ADD COLUMN audience text NOT NULL DEFAULT 'all' CHECK (audience IN ('all','user','reseller','pro','sub','one'));
UPDATE notices SET audience='one' WHERE NOT to_all;
-- Logged-in devices: what each sign-in came from and when it was last used.
-- via_admin marks a session the admin opened with Secure Access; it is never shown to the user.
ALTER TABLE admin_sessions ADD COLUMN via_admin boolean NOT NULL DEFAULT false;
ALTER TABLE admin_sessions ADD COLUMN user_agent varchar(400);
ALTER TABLE admin_sessions ADD COLUMN ip varchar(100);
ALTER TABLE admin_sessions ADD COLUMN city varchar(100);
ALTER TABLE admin_sessions ADD COLUMN country varchar(100);
ALTER TABLE admin_sessions ADD COLUMN last_seen_at timestamptz;
CREATE INDEX admin_sessions_actor ON admin_sessions(actor);
-- Secure Access: a one-time ticket the main admin makes to open one user's dashboard without their password.
-- Only its hash is kept; it is deleted when used and is worthless after a minute.
CREATE TABLE access_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by varchar(80) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_tokens_expiry ON access_tokens(expires_at);
