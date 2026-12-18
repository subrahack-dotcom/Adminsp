-- Complaint chats with the main admin, each one a numbered ticket the admin closes when it is solved.
-- A signed-in shop user (user, reseller, sub-seller) is known by their account; someone who is not signed in
-- gives a name, Telegram ID and phone number and is recognised afterwards by a secret only their browser's cookie holds.
-- Only the writer and the main admin can ever read a ticket; a sub-seller's own reseller cannot.
CREATE TABLE complaints (
  id uuid PRIMARY KEY,
  number bigserial NOT NULL UNIQUE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  guest_name varchar(60),
  guest_telegram varchar(60),
  guest_phone varchar(20),
  guest_token_hash text UNIQUE,
  subject varchar(120) NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  admin_unread boolean NOT NULL DEFAULT true,
  user_unread boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NOT NULL AND guest_token_hash IS NULL)
      OR (user_id IS NULL AND guest_token_hash IS NOT NULL AND guest_name IS NOT NULL AND guest_telegram IS NOT NULL AND guest_phone IS NOT NULL))
);
CREATE INDEX complaints_user ON complaints(user_id, updated_at DESC);
CREATE INDEX complaints_recent ON complaints(updated_at DESC);
CREATE TABLE complaint_messages (
  id bigserial PRIMARY KEY,
  complaint_id uuid NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  from_admin boolean NOT NULL DEFAULT false,
  body varchar(2000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX complaint_messages_thread ON complaint_messages(complaint_id, id);
