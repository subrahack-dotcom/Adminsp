import test from 'node:test';
import assert from 'node:assert/strict';
import { createFamGateway, famPayPage } from '../src/famgateway.js';

// Owner's rule (2026-12-22): a bot's Pay by link opens famgateway.in's own payment page, never a bare UPI link.
const order = extra => async () => ({ ok: true, status: 200, json: async () => ({ status: 'success', data: { order_id: 'fg_A1', payable_amount: '50.00', upi_intent: 'upi://pay?pa=owner@fam&am=50.00', expires_at_ist: '01-01-2099 10:00:00', ...extra } }) });

test('a famgateway order carries the gateway payment page built from its order id', async () => {
  const made = await createFamGateway('key', order({})).create(5000);
  assert.equal(made.pageUrl, 'https://famgateway.in/pay.php?order_id=fg_A1');
  assert.equal(made.upiLink, 'upi://pay?pa=owner@fam&am=50.00');
});

test('a page address named by the gateway is used only when it is on famgateway.in', async () => {
  assert.equal((await createFamGateway('key', order({ checkout_url: 'https://famgateway.in/pay.php?order_id=fg_A1&t=9' })).create(5000)).pageUrl, 'https://famgateway.in/pay.php?order_id=fg_A1&t=9');
  assert.equal((await createFamGateway('key', order({ checkout_url: 'https://evil.example/pay' })).create(5000)).pageUrl, 'https://famgateway.in/pay.php?order_id=fg_A1');
  assert.equal(famPayPage({ data: { payment_url: 'http://famgateway.in/x' } }, 'fg_A1'), 'https://famgateway.in/pay.php?order_id=fg_A1');
});

test('an order id of another shape gets no gateway page', () => {
  assert.equal(famPayPage({}, 'ord_123456'), '');
});
