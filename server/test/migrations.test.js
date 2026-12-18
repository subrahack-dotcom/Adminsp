import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate } from '../src/db/migrate.js';

function fakeMigrationPool({ failDDL = false, checksum = undefined } = {}) {
  const calls = []; const applied = new Map();
  if (checksum !== undefined) applied.set('001_initial.sql',checksum);
  const client = {
    async query(sql,values = []) {
      calls.push(sql);
      if (sql.startsWith('SELECT checksum')) return { rows:applied.has(values[0]) ? [{ checksum:applied.get(values[0]) }] : [] };
      if (sql.startsWith('CREATE TABLE admin_sessions') && failDDL) throw new Error('DDL failed');
      if (sql.startsWith('INSERT INTO schema_migrations')) applied.set(values[0],values[1]);
      return { rows:[] };
    },
    release() { calls.push('release'); },
  };
  return { pool:{ async connect() { return client; } },calls,applied };
}
test('migration orchestration records checksums and is repeatable', async () => {
  const { pool,calls,applied } = fakeMigrationPool();
  await migrate(pool); await migrate(pool);
  assert.equal(applied.size,41); assert.match(applied.get('002_shop.sql'),/^[a-f0-9]{64}$/); assert.match(applied.get('001_initial.sql'),/^[a-f0-9]{64}$/);
  assert.equal(calls.filter(s => s.startsWith('CREATE TABLE admin_sessions')).length,1);
  assert.equal(calls.filter(s => s === 'COMMIT').length,41);
});
test('migration orchestration rejects modified applied SQL', async () => {
  const { pool,calls } = fakeMigrationPool({ checksum:'wrong' });
  await assert.rejects(migrate(pool),/Applied migration changed/);
  assert.equal(calls.includes('BEGIN'),false);
  assert.equal(calls.at(-1),'release');
});
test('failed migration rolls back, unlocks and releases the connection', async () => {
  const { pool,calls,applied } = fakeMigrationPool({ failDDL:true });
  await assert.rejects(migrate(pool),/DDL failed/);
  assert.equal(applied.size,0); assert.equal(calls.includes('ROLLBACK'),true);
  assert.equal(calls.includes('COMMIT'),false);
  assert.equal(calls.includes('SELECT pg_advisory_unlock(73148290)'),true);
  assert.equal(calls.at(-1),'release');
});
test('an edited 011 that already ran is accepted and reconciled by 013; other edits are still refused', async () => {
  const { pool,calls,applied } = fakeMigrationPool();
  applied.set('011_hosted_bots.sql','checksum-of-the-older-version');
  await migrate(pool);
  assert.equal(calls.filter(s => s.startsWith('UPDATE schema_migrations SET checksum')).length,1);
  assert.equal(applied.has('013_hosted_bots_reconcile.sql'),true);
  const other = fakeMigrationPool(); other.applied.set('012_bot_shop.sql','wrong');
  await assert.rejects(migrate(other.pool),/Applied migration changed: 012_bot_shop.sql/);
});
