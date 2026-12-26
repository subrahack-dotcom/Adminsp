-- Owner's rule (2026-12-26): the main admin sees what really came back from the supplier for an order that got no key: the HTTP status,
-- how long it took and the answer as it was sent, or that nothing came back (timeout / connection failed). Main admin only: it is never
-- copied to a bot or shown to a buyer, seller or bot owner (those keep supplier_message, 065).
ALTER TABLE purchase_orders ADD COLUMN supplier_reply varchar(700) NOT NULL DEFAULT '';
