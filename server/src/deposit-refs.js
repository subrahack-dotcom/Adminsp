import { ApiError } from './errors.js';

// One real payment adds balance once. The same payment is written in many ways ("UPI 4287 1234", "utr:42871234", "42871234"), so
// references are compared without the words in front, spaces, marks and letter case. A payment added by the gateway is known by its UTR and its order ID.
const plain = sql => `upper(regexp_replace(regexp_replace(${sql},'^\\s*((upi|utr|ref|txn|id|no)[\\s:.#-]+)+','','i'),'[\\s:.#_-]+','','g'))`;
export const GATEWAY_NOTE = 'Gateway order ';
const SAME = `(${plain('d.reference')}=${plain('$1::text')} OR (starts_with(d.note,'${GATEWAY_NOTE}') AND ${plain(`substr(d.note,${GATEWAY_NOTE.length + 1})`)}=${plain('$1::text')}))`;

/** Two requests with the same payment wait for each other until the transaction ends. Take it before any wallet row. */
export async function lockReferences(client, references) {
  const keys = (await client.query(`SELECT DISTINCT hashtextextended('deposit:' || ${plain('r')},0)::text AS key FROM unnest($1::text[]) r ORDER BY 1`, [references])).rows;
  for (const { key } of keys) await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [key]);
}

/** Refuses a payment that another deposit already has. `statuses`: which deposits count; `except`: the deposit being reviewed. */
export async function refuseUsed(client, reference, statuses, except = null) {
  await lockReferences(client, [reference]);
  const used = await client.query(`SELECT 1 FROM deposits d WHERE d.status=ANY($2::text[]) AND ($3::uuid IS NULL OR d.id<>$3) AND ${SAME} LIMIT 1`, [reference, statuses, except]);
  if (used.rows[0]) throw new ApiError(409, 'This payment reference was already used');
}

/** Balance this user already got by hand for a payment the gateway now confirms. Another user's claim never takes a payer's money. */
export async function addedByHand(client, userId, reference) {
  return (await client.query(`SELECT d.id,d.credited_cents FROM deposits d WHERE d.user_id=$2 AND d.status='approved' AND NOT starts_with(d.note,'${GATEWAY_NOTE}')
    AND NOT EXISTS (SELECT 1 FROM payment_orders o WHERE o.deposit_id=d.id) AND ${SAME}
    ORDER BY d.credited_cents DESC NULLS LAST LIMIT 1`, [reference, userId])).rows[0];
}
