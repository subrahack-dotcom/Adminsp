-- Owner's rule (2026-12-18): what is hidden keeps nothing saved. A seller without the admin's own-rate access
-- has no rate box, so a rate they typed while they had the access is erased.
UPDATE users SET sub_payment = sub_payment - 'inr_per_usd' WHERE NOT sub_own_rate AND sub_payment ? 'inr_per_usd';
