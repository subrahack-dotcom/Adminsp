-- The shop admin's default categories for hosted bots: when a bot owner loads products, these categories are made in
-- their bot by themselves and each loaded product goes into the category the admin put it in.
CREATE TABLE bot_default_categories (
  id uuid PRIMARY KEY,
  name varchar(30) NOT NULL,
  emoji_id varchar(90) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bot_default_categories_name ON bot_default_categories(lower(name));
CREATE TABLE bot_default_category_products (
  category_id uuid NOT NULL REFERENCES bot_default_categories(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  -- One product sits in one default category, so Load always knows where it goes.
  PRIMARY KEY (product_id)
);
CREATE INDEX bot_default_category_products_cat ON bot_default_category_products(category_id);
