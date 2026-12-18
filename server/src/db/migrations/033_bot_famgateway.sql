-- The admin's own switch per hosted bot: while it is on, that bot's Add Balance goes through famgateway.in
-- (the bot owner's own FamGateway key) and the PanelPay boxes are hidden; off = PanelPay, as before.
ALTER TABLE hosted_bots ADD COLUMN famgateway boolean NOT NULL DEFAULT false;
-- Which gateway one payment was opened with, so it is always checked there even after the switch changes.
ALTER TABLE bot_deposits ADD COLUMN gateway text NOT NULL DEFAULT 'panelpay' CHECK (gateway IN ('panelpay','famgateway'));
