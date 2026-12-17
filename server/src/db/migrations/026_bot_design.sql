-- A bot owner's own look for their bot: the text and the buttons of the screens listed in server/src/bot/design.js.
-- { screens: { <screen id>: { text, rows: [[{ id, label, color }]] } } }. Only screens that differ from the standard design are saved,
-- so an empty object means the bot looks exactly as the standard one. Nothing here changes what a button does.
ALTER TABLE hosted_bots ADD COLUMN design jsonb NOT NULL DEFAULT '{}';
