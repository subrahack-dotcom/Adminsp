-- One payment adds balance once is now checked by the server (deposit-refs.js) whichever way the reference is written.
-- The old rule compared the exact text and also counted rejected deposits: it stopped a payer from sending a mistyped
-- payment again, and stopped a payment the gateway confirmed when anyone had already sent the same text.
ALTER TABLE deposits DROP CONSTRAINT IF EXISTS deposits_reference_key;
CREATE INDEX deposits_reference ON deposits(reference);
