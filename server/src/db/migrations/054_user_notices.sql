-- Notifications the main admin sends from the website to every shop user or to one of them.
-- `notices` is what the admin sent; `user_notices` is one copy per receiver, so each user reads and deletes their own.
-- A copy is removed two days after its user read it (owner's rule); `read_count` keeps the admin's number after that.
CREATE TABLE notices (
  id uuid PRIMARY KEY,
  title varchar(80) NOT NULL DEFAULT '',
  body varchar(1000) NOT NULL,
  to_all boolean NOT NULL,
  to_username varchar(80),
  recipients integer NOT NULL DEFAULT 0,
  read_count integer NOT NULL DEFAULT 0,
  created_by varchar(80) NOT NULL DEFAULT 'admin',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notices_recent ON notices(created_at DESC, id);
CREATE TABLE user_notices (
  id bigserial PRIMARY KEY,
  notice_id uuid NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notice_id, user_id)
);
CREATE INDEX user_notices_mine ON user_notices(user_id, id DESC);
CREATE INDEX user_notices_read ON user_notices(read_at) WHERE read_at IS NOT NULL;
