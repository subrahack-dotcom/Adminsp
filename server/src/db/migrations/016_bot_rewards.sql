-- Referral, Lucky Spin and coupons inside a hosted bot. All money is that bot's own customer money, in paise.
-- Who invited this customer (another customer of the same bot); set once, on their first /start.
ALTER TABLE bot_users ADD COLUMN referred_by bigint;
ALTER TABLE bot_users ADD COLUMN ref_balance_paise bigint NOT NULL DEFAULT 0 CHECK (ref_balance_paise BETWEEN 0 AND 99999999999);
CREATE INDEX bot_users_referrer ON bot_users(bot_id, referred_by) WHERE referred_by IS NOT NULL;
-- One row per order that earned a referrer their commission, so an order can never pay twice.
CREATE TABLE bot_referral_earnings (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  referrer_id bigint NOT NULL,
  order_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 99999999999),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bot_id, order_id)
);
CREATE INDEX bot_referral_earnings_referrer ON bot_referral_earnings(bot_id, referrer_id);
-- One free spin per customer per IST day. prize_value is paise for 'balance' and a percent for 'coupon'.
CREATE TABLE bot_spins (
  bot_id uuid NOT NULL,
  tg_user_id bigint NOT NULL,
  spin_day date NOT NULL,
  prize_type text NOT NULL CHECK (prize_type IN ('none','balance','coupon')),
  prize_value bigint NOT NULL DEFAULT 0 CHECK (prize_value BETWEEN 0 AND 99999999999),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, tg_user_id, spin_day),
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE TABLE bot_coupons (
  bot_id uuid NOT NULL,
  code varchar(20) NOT NULL,
  tg_user_id bigint NOT NULL,
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 100),
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, code),
  FOREIGN KEY (bot_id, tg_user_id) REFERENCES bot_users(bot_id, tg_user_id) ON DELETE CASCADE
);
CREATE INDEX bot_coupons_user ON bot_coupons(bot_id, tg_user_id) WHERE used_at IS NULL;
