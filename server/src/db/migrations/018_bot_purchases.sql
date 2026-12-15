-- Buying a key inside a hosted bot. The customer's rupee wallet is debited here first; the key then comes through
-- the bot owner's own seller account (own stock or the API). A row stays 'pending' until a key or a refund settles it.
CREATE TABLE bot_purchases (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  tg_user_id bigint NOT NULL,
  plan_id uuid NOT NULL,
  item varchar(300) NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 99999999999),
  coupon_code varchar(20) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','refunded')),
  seller_order_id uuid,
  key_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE INDEX bot_purchases_user ON bot_purchases(bot_id, tg_user_id, created_at DESC);
CREATE INDEX bot_purchases_pending ON bot_purchases(created_at) WHERE status = 'pending';
-- The one-time code of the Confirm & Buy button a customer was last shown, so one confirmation buys one key.
ALTER TABLE bot_users ADD COLUMN buy_nonce varchar(16) NOT NULL DEFAULT '';
-- The plan a UPI payment was opened for; when the money arrives that plan is bought at once.
ALTER TABLE bot_deposits ADD COLUMN plan_id uuid;
