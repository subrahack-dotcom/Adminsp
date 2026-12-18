-- The admin's switch per seller: on = that seller may set their own rupees-per-dollar for sub-seller payments.
-- Off (the default) = the box is hidden and the admin's own "rupees for $1 of balance" setting is charged.
ALTER TABLE users ADD COLUMN sub_own_rate boolean NOT NULL DEFAULT false;
