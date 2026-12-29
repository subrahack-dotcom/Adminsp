-- Owner's rule (2026-12-30): product buttons are Half line or Full line, the bot owner's own choice, with no "Auto" that
-- moves a long name to a full line by itself. A message is as wide as its own text: no blank line is added under it unless
-- the bot owner asks for it, so the widening is off for every bot.
UPDATE hosted_bots SET products_layout = 'half' WHERE products_layout = 'auto';
ALTER TABLE hosted_bots ALTER COLUMN products_layout SET DEFAULT 'half';
ALTER TABLE hosted_bots ALTER COLUMN wide_messages SET DEFAULT false;
UPDATE hosted_bots SET wide_messages = false WHERE wide_messages;
