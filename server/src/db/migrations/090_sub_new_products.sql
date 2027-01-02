-- Owner's rule (2027-01-02): a product that is new in the shop stays hidden from every sub-seller until their own seller
-- shows it (after setting their margin or prices for it). Everything that is in the shop today stays as it is.
-- A product added after `sub_hold_from` is held back from that seller's sub-sellers, unless the seller said otherwise.
ALTER TABLE users ADD COLUMN sub_hold_from timestamptz NOT NULL DEFAULT now();
-- What a seller decided for one product: shown to their sub-sellers, or hidden from them. No row = the rule above.
CREATE TABLE sub_product_shows (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  shown boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
