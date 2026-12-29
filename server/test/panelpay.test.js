import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { amountVerdict, CHECK_TIMEOUT_MS, createPanelPay, failureDetail, isFromPanelPay, PanelPayError } from '../src/panelpay.js';
import { CHECK_TIMEOUT_MS as FAM_CHECK_TIMEOUT_MS, createFamGateway } from '../src/famgateway.js';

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

// Owner's rule (2026-12-29): a slow gateway is waited for 25 seconds, and an unanswered check says what really went wrong.
test('a question about an order waits 25 seconds on both gateways, and a check that gets no answer names the real reason without the API key', async () => {
  assert.equal(CHECK_TIMEOUT_MS, 25000); assert.equal(FAM_CHECK_TIMEOUT_MS, 25000);
  const KEY = 'owner-secret-key-123';
  const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  // What Node's fetch throws for a broken connection; its message here even carries the asked address with the key.
  const network = code => Object.assign(new TypeError(`fetch failed https://famgateway.in/api/verify-order.php?api_key=${KEY}`), { cause: Object.assign(new Error(`connect ${code} ${KEY}`), { code }) });
  const failing = (make, error) => make(KEY, async () => { throw error; });
  const detailOf = async run => { try { await run(); } catch (error) { assert.ok(error instanceof PanelPayError); assert.equal(error.code, 'unreachable'); return error.detail; } throw new Error('the call did not fail'); };

  for (const make of [createPanelPay, createFamGateway]) {
    const id = make === createPanelPay ? 'ord_A1' : 'fg_A1';
    // A check: the full 25 seconds were waited.
    assert.equal(await detailOf(() => failing(make, timeout()).check(id, 24950)), 'the gateway did not answer within 25 seconds (timeout)');
    // Creating an order keeps its own 15 seconds.
    assert.equal(await detailOf(() => failing(make, timeout()).create(24950, 'ref')), 'the gateway did not answer within 15 seconds (timeout)');
    assert.equal(await detailOf(() => failing(make, network('ECONNRESET')).check(id, 24950)), 'could not connect to the gateway (network error ECONNRESET)');
    assert.equal(await detailOf(() => failing(make, network('ENOTFOUND')).check(id, 24950)), 'could not connect to the gateway (network error ENOTFOUND)');
    // A connection that could not even be opened in time is a timeout too.
    assert.match(await detailOf(() => failing(make, network('UND_ERR_CONNECT_TIMEOUT')).check(id, 24950)), /^the gateway did not answer within 25 seconds \(timeout, UND_ERR_CONNECT_TIMEOUT\)$/);
    // Whatever the failure says, the key never appears.
    for (const error of [timeout(), network('ECONNRESET'), new Error(`boom ${KEY}`), Object.assign(new Error('x'), { code: `bad code ${KEY}` })]) {
      assert.ok(!(await detailOf(() => failing(make, error).check(id, 24950))).includes(KEY));
    }
  }
  assert.equal(failureDetail(new Error('anything'), 25000), 'could not connect to the gateway (network error)');
  assert.equal(failureDetail(undefined, 25000), 'could not connect to the gateway (network error)');
});

test('a slow answer is waited for instead of being counted as none: the 25 second limit reaches the request itself', async () => {
  // AbortSignal.timeout is stood in for, so the limit each call asks for is seen without waiting for it.
  const real = AbortSignal.timeout; const asked = [];
  AbortSignal.timeout = ms => { asked.push(ms); return real.call(AbortSignal, ms); };
  try {
    const panel = createPanelPay('key', async () => ({ ok: true, status: 200, json: async () => ({ data: { order_id: 'ord_A1', status: 'captured', amount: '249.50' } }) }));
    assert.equal(await panel.check('ord_A1', 24950), 'paid');
    const fam = createFamGateway('key', async () => ({ ok: true, status: 200, json: async () => ({ status: 'success', data: { order_id: 'fg_A1', status: 'success', utr: '4287', amount: '249.50' } }) }));
    assert.equal(await fam.check('fg_A1', 24950), 'paid');
    assert.deepEqual(asked, [25000, 25000]);
  } finally { AbortSignal.timeout = real; }
});
