-- Owner's rule (2026-12-23): the supplier's exact answer to an order that was not delivered is kept with the order and shown to the
-- main admin and the bot owner only (waiting reason, bot log, admin alerts). "Insufficient balance" is never kept (server/src/refusals.js).
ALTER TABLE purchase_orders ADD COLUMN supplier_message varchar(300) NOT NULL DEFAULT '';
ALTER TABLE bot_purchases ADD COLUMN supplier_message varchar(300) NOT NULL DEFAULT '';
