-- Owner's rule (2026-12-18): the hidden gateway does not work at all and nothing of it stays saved.
-- Removes what was saved for the gateway that is hidden right now, and closes its unpaid payments.
UPDATE hosted_bots SET settings = settings - 'fampay_api_key' - 'paytm_gateway_api_key' - 'payment_provider' WHERE famgateway;
UPDATE hosted_bots SET settings = settings - 'famgateway_api_key' WHERE NOT famgateway;
UPDATE users SET sub_payment = sub_payment - 'panelpay_api_key' WHERE sub_famgateway;
UPDATE users SET sub_payment = sub_payment - 'famgateway_api_key' WHERE NOT sub_famgateway;
UPDATE bot_deposits d SET status='expired', checked_at=now() FROM hosted_bots b
  WHERE b.id=d.bot_id AND d.status='pending' AND d.gateway <> (CASE WHEN b.famgateway THEN 'famgateway' ELSE 'panelpay' END);
UPDATE sub_deposits d SET status='cancelled', checked_at=now() FROM users u
  WHERE u.id=d.parent_id AND d.status='pending' AND d.gateway <> (CASE WHEN u.sub_famgateway THEN 'famgateway' ELSE 'panelpay' END);
