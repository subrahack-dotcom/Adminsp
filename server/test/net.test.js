import test from 'node:test';
import assert from 'node:assert/strict';
import { readFetch } from '../src/net.js';

test('a read-only question uses the kept-open connection, and is asked once more on a new one when that fails at once', async () => {
  const kept = { name: 'kept' };
  const seen = [];
  const ok = async (url, init) => { seen.push(init.dispatcher ?? null); return 'answer'; };
  assert.equal(await readFetch(ok, 'https://gateway.test/x', { method: 'GET' }, kept), 'answer');
  assert.deepEqual(seen, [kept]);

  seen.length = 0;
  const stale = async (url, init) => { seen.push(init.dispatcher ?? null); if (init.dispatcher) throw new Error('socket closed'); return 'fresh'; };
  assert.equal(await readFetch(stale, 'https://gateway.test/x', { method: 'GET' }, kept), 'fresh');
  assert.deepEqual(seen, [kept, null]);
});

test('a stand-in fetcher is called as before, and a failure on a new connection is not hidden', async () => {
  const calls = [];
  const plain = async (url, init) => { calls.push(init); return 'plain'; };
  assert.equal(await readFetch(plain, 'https://gateway.test/x', { method: 'GET' }), 'plain');
  assert.equal(calls.length, 1); assert.equal('dispatcher' in calls[0], false);
  let tries = 0;
  await assert.rejects(readFetch(async () => { tries += 1; throw new Error('down'); }, 'https://gateway.test/x', {}, { name: 'kept' }), /down/);
  assert.equal(tries, 2);
});
