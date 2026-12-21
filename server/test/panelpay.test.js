import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { amountVerdict, createPanelPay, isFromPanelPay } from '../src/panelpay.js';

const SECRET = 'endpoint-secret';
const NOW = 1_800_000_000_000;
const sign = (t, body, secret = SECRET) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

test('a PanelPay callback is accepted only with the right signature and a timestamp within 5 minutes', () => {
  const body = '{"order_id":"ord_1"}';
  const t = String(NOW / 1000);
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: t, signature: sign(t, body) }, SECRET, NOW), true);
  // Signed with another secret, or a body changed after signing.
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: t, signature: sign(t, body, 'other') }, SECRET, NOW), false);
  assert.equal(isFromPanelPay(Buffer.from('{"order_id":"ord_2"}'), { timestamp: t, signature: sign(t, body) }, SECRET, NOW), false);
  // Correctly signed but replayed: 301 seconds old is refused, 300 is still accepted.
  const old = String(NOW / 1000 - 301), edge = String(NOW / 1000 - 300);
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: old, signature: sign(old, body) }, SECRET, NOW), false);
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: edge, signature: sign(edge, body) }, SECRET, NOW), true);
  // Nothing passes without a secret, a timestamp or a signature.
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: t, signature: sign(t, body, '') }, '', NOW), false);
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: undefined, signature: sign(t, body) }, SECRET, NOW), false);
  assert.equal(isFromPanelPay(Buffer.from(body), { timestamp: t, signature: undefined }, SECRET, NOW), false);
});

test('a captured PanelPay order counts as paid only when the reply names exactly the amount asked', async () => {
  assert.equal(amountVerdict({ amount: '249.50' }, 24950), 'match');
  assert.equal(amountVerdict({ amount: 249.5 }, 24950), 'match');
  assert.equal(amountVerdict({ amount: '1.00' }, 24950), 'amount_mismatch');
  assert.equal(amountVerdict({ amount: '249.50', payable_amount: '1.00' }, 24950), 'amount_mismatch');
  for (const reply of [{}, { amount: null }, { amount: '' }, { amount: 'abc' }, { amount: {} }]) assert.equal(amountVerdict(reply, 24950), 'no_amount');
  let reply;
  const gateway = createPanelPay('key', async () => ({ ok: true, status: 200, json: async () => ({ data: reply }) }));
  // Captured, but no amount in the reply: never paid.
  reply = { order_id: 'ord_A1', status: 'captured' };
  assert.equal(await gateway.check('ord_A1', 24950), 'pending');
  reply = { order_id: 'ord_A1', status: 'captured', amount: '1.00' };
  assert.equal(await gateway.check('ord_A1', 24950), 'pending');
  reply = { order_id: 'ord_A1', status: 'captured', amount: '249.50' };
  assert.equal(await gateway.check('ord_A1', 24950), 'paid');
  assert.equal(await gateway.check('ord_OTHER', 24950), 'pending');
  reply = { order_id: 'ord_A1', status: 'created', amount: '249.50' };
  assert.equal(await gateway.check('ord_A1', 24950), 'pending');
});
