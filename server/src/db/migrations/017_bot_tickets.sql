-- Support tickets inside a hosted bot: a customer writes to the bot, the bot's own admin answers in Telegram.
CREATE TABLE bot_tickets (
  bot_id uuid NOT NULL,
  id varchar(12) NOT NULL,
  tg_user_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, id),
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE INDEX bot_tickets_user ON bot_tickets(bot_id, tg_user_id, created_at DESC);
CREATE INDEX bot_tickets_open ON bot_tickets(bot_id, created_at DESC) WHERE status = 'open';
CREATE TABLE bot_ticket_messages (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL,
  ticket_id varchar(12) NOT NULL,
  from_admin boolean NOT NULL DEFAULT false,
  body varchar(3000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (bot_id, ticket_id) REFERENCES bot_tickets(bot_id, id) ON DELETE CASCADE
);
CREATE INDEX bot_ticket_messages_ticket ON bot_ticket_messages(bot_id, ticket_id, id);
