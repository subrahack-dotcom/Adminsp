-- A broadcast started inside the bot may be a photo, video, file or forwarded message instead of typed text:
-- the runtime then copies that one message (in the bot admin's chat) to every customer. Both NULL = a text broadcast.
ALTER TABLE bot_broadcasts ADD COLUMN copy_chat_id bigint, ADD COLUMN copy_message_id bigint;
