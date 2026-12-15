-- A hosted bot the shop admin has allowed to sell straight from the real admin shop, with a real-shop API token its owner pastes in Manage My Shop.
-- Such a bot lists the real shop's products at the real shop's price (no margin of this shop) and orders with that token; the owner's wallet here is not used.
ALTER TABLE hosted_bots ADD COLUMN direct_api boolean NOT NULL DEFAULT false;
-- The real shop's catalogue as that bot's token sees it, saved when the owner presses Load products.
CREATE TABLE bot_direct_products (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  UNIQUE (bot_id, name)
);
CREATE TABLE bot_direct_plans (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES bot_direct_products(id) ON DELETE CASCADE,
  -- The real shop's own product_id for this duration.
  ref varchar(100) NOT NULL,
  label varchar(60) NOT NULL,
  cost_cents bigint NOT NULL CHECK (cost_cents BETWEEN 0 AND 9999999999),
  disabled boolean NOT NULL DEFAULT false,
  needs_guild_id boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  UNIQUE (bot_id, ref)
);
-- A purchase ordered straight from the real shop keeps the real shop's product_id; '' means it went through the owner's seller account.
ALTER TABLE bot_purchases ADD COLUMN direct_ref varchar(100) NOT NULL DEFAULT '';
-- A Glory launch ordered straight from the real shop: { id, state, refunded, detail } as the real shop last reported it.
ALTER TABLE bot_purchases ADD COLUMN launch jsonb;
ALTER TABLE bot_purchases ADD COLUMN checked_at timestamptz;
