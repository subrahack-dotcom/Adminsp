-- A broadcast from the website may carry up to two link buttons under its text: [{ text, url }], already resolved when it was queued.
ALTER TABLE bot_broadcasts ADD COLUMN buttons jsonb NOT NULL DEFAULT '[]';
