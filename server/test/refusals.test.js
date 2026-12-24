import test from 'node:test';
import assert from 'node:assert/strict';
import { refusalKind, refusalMessage, refusalTexts, shownRefusal } from '../src/refusals.js';
import { resellerEvent } from '../src/bot/role-banner.js';

test("only a supplier's clear out of stock or insufficient balance is read as such; every other answer is not", () => {
  for (const said of ['Out of stock', 'OUT_OF_STOCK', 'out-of-stock', 'Product is sold out', 'No stock available', 'Stock unavailable', 'Ask admin to add more stock', 'insufficient_inventory']) assert.equal(refusalKind(said), 'stock', said);
  for (const said of ['Insufficient balance', 'INSUFFICIENT_BALANCE', 'insufficient funds', 'Not enough credits', 'Your balance is too low', 'Low balance']) assert.equal(refusalKind(said), 'balance', said);
  for (const said of ['', 'Failed', 'No delivery', 'Invalid token', 'Product not found', 'Rate limited', 'Internal error', 'HTTP 400', 'Product disabled', 'Balance updated', 'stock', undefined, null]) assert.equal(refusalKind(said), '', String(said));
  assert.equal(refusalKind(refusalTexts({ ok: false, error: { code: 'OUT_OF_STOCK', message: 'Nothing left' } })), 'stock');
  assert.equal(refusalKind(refusalTexts({ status: 'error', msg: 'Insufficient credits' })), 'balance');
  assert.equal(refusalKind(refusalTexts({ ok: false, error: { message: 'Bad request' } })), '');
});
test("the supplier's \"Key service is temporarily unavailable\" is read as such; its exact words are kept, except insufficient balance", () => {
  const DOWN = 'Key service is temporarily unavailable. Please try again in a few minutes.';
  assert.equal(refusalKind(DOWN), 'unavailable');
  assert.equal(refusalKind(refusalTexts({ ok: false, error: { message: DOWN } })), 'unavailable');
  for (const said of ['Service unavailable', 'This service is temporarily unavailable. Please try again later.', 'Temporarily unavailable', 'Try again in a few minutes']) assert.equal(refusalKind(said), '', said);
  assert.equal(refusalMessage({ ok: false, error: { message: `  ${DOWN}\n` } }), DOWN);
  assert.equal(refusalMessage({ status: 'error', msg: 'Invalid token' }), 'Invalid token'); assert.equal(refusalMessage({ ok: false }), '');
  assert.equal(shownRefusal('unavailable', DOWN), DOWN); assert.equal(shownRefusal('', 'Invalid token'), 'Invalid token');
  assert.equal(shownRefusal('balance', 'Insufficient balance'), ''); assert.equal(shownRefusal('', 'Your balance is too low'), '');
});
test('a reseller role change is upgraded the first time, reactivated after that, deactivated when taken away, and nothing when unchanged', () => {
  assert.equal(resellerEvent(false, true, false), 'upgraded');
  assert.equal(resellerEvent(false, true, true), 'reactivated');
  assert.equal(resellerEvent(true, false, true), 'deactivated');
  assert.equal(resellerEvent(true, true, true), ''); assert.equal(resellerEvent(false, false, false), '');
});
