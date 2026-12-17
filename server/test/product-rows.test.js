import test from 'node:test';
import assert from 'node:assert/strict';
import { productRows } from '../src/bot/catalog.js';

const p = (id, extra = {}) => ({ id, full: false, maintenance: false, ...extra });
const ids = rows => rows.map(row => row.map(x => x.id));

test('half-line products sit two per row and full-line products take a row each', () => {
  assert.deepEqual(ids(productRows([p('a'), p('b'), p('c', { full: true }), p('d'), p('e'), p('f')])), [['a', 'b'], ['c'], ['d', 'e'], ['f']]);
});

test('a product under maintenance keeps its place in the list and its own width; it is not moved to the end', () => {
  // Half line: the maintenance product shares a row like any other, in the middle of the list.
  assert.deepEqual(ids(productRows([p('a'), p('m', { maintenance: true }), p('c'), p('d')])), [['a', 'm'], ['c', 'd']]);
  // Full line: it takes its own row, still in its place.
  assert.deepEqual(ids(productRows([p('a'), p('m', { maintenance: true, full: true }), p('c')])), [['a'], ['m'], ['c']]);
});
