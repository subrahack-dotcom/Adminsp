-- Restore the seller's own last-call details on the API Access screen.
ALTER TABLE api_usage ADD COLUMN last_call_at timestamptz;
ALTER TABLE api_usage ADD COLUMN last_ip varchar(100);
