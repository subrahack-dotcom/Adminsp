-- Owner's rule (2026-12-29): every successful product order of a bot carries that bot's own running number: #1, #2, #3 ...
-- A reseller upgrade is not the purchase of a key, so it gets none. Orders made before this file are numbered oldest first.
CREATE TABLE bot_order_counters (
  bot_id uuid PRIMARY KEY REFERENCES hosted_bots(id) ON DELETE CASCADE,
  last_no integer NOT NULL
);
ALTER TABLE bot_orders ADD COLUMN order_no integer;

WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY bot_id ORDER BY created_at, id) AS n FROM bot_orders WHERE item <> 'Reseller upgrade'
)
UPDATE bot_orders o SET order_no = numbered.n FROM numbered WHERE o.id = numbered.id;
INSERT INTO bot_order_counters(bot_id, last_no) SELECT bot_id, max(order_no) FROM bot_orders WHERE order_no IS NOT NULL GROUP BY bot_id;
CREATE UNIQUE INDEX bot_orders_order_no ON bot_orders(bot_id, order_no);

-- A new order takes the next number in the same transaction that records it. The counter row makes two orders that finish together
-- wait for each other, and an order that is rolled back, or skipped because it is already there, uses up no number.
CREATE FUNCTION number_bot_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  INSERT INTO bot_order_counters AS c (bot_id, last_no) VALUES (NEW.bot_id, 1)
    ON CONFLICT (bot_id) DO UPDATE SET last_no = c.last_no + 1 RETURNING c.last_no INTO n;
  UPDATE bot_orders SET order_no = n WHERE id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER bot_orders_number AFTER INSERT ON bot_orders
  FOR EACH ROW WHEN (NEW.item <> 'Reseller upgrade' AND NEW.order_no IS NULL) EXECUTE FUNCTION number_bot_order();

-- Design: how product buttons are laid out ('auto' gives a long name or a product under maintenance a whole line),
-- and whether messages are widened to the width of their buttons. A bot set to "Full line" stays on full lines.
ALTER TABLE hosted_bots ADD COLUMN products_layout text NOT NULL DEFAULT 'auto' CHECK (products_layout IN ('auto', 'half', 'full'));
UPDATE hosted_bots SET products_layout = 'full' WHERE products_full_line;
ALTER TABLE hosted_bots ADD COLUMN wide_messages boolean NOT NULL DEFAULT true;
