-- Parent-shop items can be switched off; disabled products show as disabled with no plans and cannot be bought.
ALTER TABLE products ADD COLUMN disabled boolean NOT NULL DEFAULT false;
ALTER TABLE product_plans ADD COLUMN disabled boolean NOT NULL DEFAULT false;
