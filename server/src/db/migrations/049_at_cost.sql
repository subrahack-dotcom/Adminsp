-- The admin can let one seller (any account type) pay the original price: what the supplier charged at the last Load.
ALTER TABLE users ADD COLUMN at_cost boolean NOT NULL DEFAULT false;
