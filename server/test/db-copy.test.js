import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { REAL, closeAll, harness, write } from './helper.js';
import { migrate } from '../src/db/migrate.js';
import { copyDatabase, inspect, place } from '../src/db-copy.js';

const BASE = process.env.TEST_DATABASE_URL;
const made = [];
after(async () => {
  await closeAll();
  if (!made.length) return;
  const admin = new pg.Client({ connectionString: BASE }); await admin.connect();
  for (const name of made) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});
// A fresh empty database beside the test one; returns its connection string.
async function database() {
  const name = `copy_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: BASE }); await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`); await admin.end();
  made.push(name);
  const url = new URL(BASE); url.pathname = `/${name}`;
  return url.toString();
}
async function using(url, work) { const db = new pg.Client({ connectionString: url }); await db.connect(); try { return await work(db); } finally { await db.end(); } }
// The shop's own tables plus one table with every kind of value that is easy to lose on the way.
async function shopDatabase() {
  const url = await database();
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  await migrate(pool); await pool.end();
  await using(url, async db => {
    await db.query(`CREATE TYPE mood AS ENUM ('ok','it''s bad');
      CREATE TABLE odd (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL, amount numeric(30,10), raw bytea, tags text[], doc jsonb, feel mood DEFAULT 'ok',
        "Mixed Name" text, twice bigint GENERATED ALWAYS AS (id * 2) STORED, parent bigint REFERENCES odd(id));
      CREATE INDEX odd_at ON odd (at DESC) WHERE amount IS NOT NULL;
      CREATE VIEW odd_view AS SELECT id, feel FROM odd;
      INSERT INTO odd (at, amount, raw, tags, doc, feel, "Mixed Name") VALUES
        ('2026-06-15 10:20:30.123456+05:30', 12345678901234567890.0123456789, '\\x00ff10', ARRAY['a,b','"q"',NULL], '{"k":[1,"two",null]}', 'it''s bad', E'line1\\nline2 \\\\ ''x'''),
        ('2001-01-01 00:00:00+00', NULL, NULL, '{}', NULL, 'ok', NULL);
      UPDATE odd SET parent = 1 WHERE id = 2;
      INSERT INTO settings(key,value) VALUES ('shop_name','"Copy Shop"') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
    for (let i = 0; i < 450; i++) await db.query('INSERT INTO odd (at, "Mixed Name") VALUES (now(), $1)', [`row ${i}`]);
  });
  return url;
}
// One line per thing a database holds; two databases with the same lines hold the same.
const picture = url => using(url, async db => {
  const one = async sql => (await db.query(sql)).rows.map(r => Object.values(r).join(' | '));
  const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")).rows.map(r => r.tablename);
  const data = [];
  for (const t of tables) data.push(`${t}: ${(await db.query(`SELECT count(*) AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS sum FROM "${t}" x`)).rows.map(r => `${r.n} ${r.sum}`)[0]}`);
  const sequences = [];
  for (const s of (await db.query("SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY 1")).rows)
    sequences.push(`${s.sequencename}: ${(await db.query(`SELECT last_value, is_called FROM "${s.sequencename}"`)).rows.map(r => `${r.last_value} ${r.is_called}`)[0]}`);
  return { tables, data, sequences,
    columns: await one("SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, is_identity, is_generated FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position"),
    constraints: await one("SELECT c.conrelid::regclass::text, c.conname, pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype IN ('p','u','c','x','f') ORDER BY 1,2"),
    indexes: await one("SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1"),
    views: await one("SELECT viewname, definition FROM pg_views WHERE schemaname='public' ORDER BY 1"),
    functions: await one("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY 1"),
    triggers: await one('SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE NOT t.tgisinternal ORDER BY 1'),
    enums: await one('SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid ORDER BY 1, e.enumsortorder') };
});

test('a whole database arrives in an empty one exactly as it was', { skip: !REAL }, async () => {
  const from = await shopDatabase(), to = await database();
  assert.deepEqual(await inspect(from, to).then(r => ({ empty: r.targetTables, some: r.sourceTables > 50 })), { empty: 0, some: true });
  const seen = [];
  const result = await copyDatabase(from, to, { onProgress: p => seen.push(p) });
  const before = await picture(from), after = await picture(to);
  assert.deepEqual(after, before);
  assert.equal(result.tables, before.tables.length);
  assert.ok(before.tables.includes('schema_migrations') && before.tables.includes('odd') && before.triggers.length > 0 && before.functions.length > 0);
  const last = seen.at(-1);
  assert.equal(last.rowsDone, last.rowsTotal); assert.equal(last.tablesDone, last.tablesTotal);
  // The copy is usable as a shop database: its counters go on where the source stopped, and the server's own start-up check accepts it.
  assert.equal(await using(to, async db => (await db.query(`INSERT INTO odd (at) VALUES (now()) RETURNING id, twice`)).rows[0].id), '453');
  const pool = new pg.Pool({ connectionString: to, max: 1 }); await migrate(pool); await pool.end();
});

test('a target that already holds tables is only emptied when the owner said so, and a failed copy leaves it as it was', { skip: !REAL }, async () => {
  const from = await shopDatabase(), to = await database();
  await using(to, db => db.query("CREATE TABLE keep_me (id int PRIMARY KEY); INSERT INTO keep_me VALUES (7); CREATE TABLE users (id int)"));
  assert.equal((await inspect(from, to)).targetTables, 2);
  await assert.rejects(copyDatabase(from, to), /already has tables/);
  assert.equal(await using(to, async db => (await db.query('SELECT id FROM keep_me')).rows[0].id), 7);
  // Stopped half way (here: after some rows): nothing of the copy stays and the old tables are still there.
  await assert.rejects(copyDatabase(from, to, { replace: true, onProgress: p => { if (p.rowsDone > 300) throw new Error('stopped'); } }), /stopped/);
  assert.deepEqual(await using(to, async db => (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")).rows.map(r => r.tablename)), ['keep_me', 'users']);
  await copyDatabase(from, to, { replace: true });
  assert.deepEqual(await picture(to), await picture(from));
});

test('strings are read as places: the same database is refused whatever its spelling', () => {
  assert.equal(place('postgresql://a:b@ep-cool-1-pooler.ap.aws.neon.tech/shop?sslmode=require').key, place('postgres://c:d@EP-cool-1.ap.aws.neon.tech:5432/shop').key);
  assert.notEqual(place('postgresql://a:b@host/one').key, place('postgresql://a:b@host/two').key);
  assert.equal(place('postgresql://user:secret@host/one').label, 'host/one');
  assert.throws(() => place('mysql://a:b@host/one'), /connection string/);
  assert.throws(() => place('postgresql://a:b@host'), /connection string/);
});

test('only the main admin copies, never into the database the shop runs on, and the strings never come back', { skip: !REAL }, async () => {
  const { agent, api, config } = await harness();
  const secret = url => { const next = new URL(url); next.password = 'never-shown-1'; return next.toString(); };
  const from = secret(await shopDatabase()), to = secret(await database());
  await write(agent, 'post', '/api/admin/db-copy/start', { from, to: config.databaseUrl }).expect(400);
  await write(agent, 'post', '/api/admin/db-copy/check', { from, to: from }).expect(400);
  await api.get('/api/admin/db-copy').expect(401);
  await write(agent, 'post', '/api/admin/managers', { username: 'helper', password: 'manager-pass-1' }).expect(201);
  const manager = (await api.post('/api/auth/login').set('Origin', 'https://admin.example.test').send({ username: 'helper', password: 'manager-pass-1' }).expect(200)).headers['set-cookie'];
  await api.get('/api/admin/db-copy').set('Cookie', manager).expect(403);

  const checked = (await write(agent, 'post', '/api/admin/db-copy/check', { from, to }).expect(200)).body;
  assert.equal(checked.targetTables, 0); assert.ok(checked.sourceTables > 50);
  const started = (await write(agent, 'post', '/api/admin/db-copy/start', { from, to }).expect(202)).body.job;
  assert.equal(started.state, 'running');
  let job;
  for (let i = 0; i < 200; i++) { job = (await agent.get('/api/admin/db-copy').expect(200)).body.job; if (job.state !== 'running') break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(job.state, 'done'); assert.equal(job.rowsDone, job.rowsTotal); assert.ok(job.finishedAt);
  assert.ok(!JSON.stringify([started, job, checked]).includes('never-shown-1'));
  assert.deepEqual(await picture(to), await picture(from));
  // A second copy into the now full target without the owner's yes fails and says why.
  await write(agent, 'post', '/api/admin/db-copy/start', { from, to }).expect(202);
  for (let i = 0; i < 200; i++) { job = (await agent.get('/api/admin/db-copy').expect(200)).body.job; if (job.state !== 'running') break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(job.state, 'failed'); assert.match(job.error, /already has tables/);
});

test('the two strings can be saved, changed and removed; they never come back, and a copy goes only where the owner said yes', { skip: !REAL }, async () => {
  const { agent, api, pool, config } = await harness();
  const secret = url => { const next = new URL(url); next.password = 'never-shown-2'; return next.toString(); };
  const from = secret(await database()), to = secret(await database()), later = secret(await database());
  const base = '/api/admin/db-copy', said = [];
  const send = async (method, path, body, status) => { const r = await write(agent, method, `${base}${path}`, body).expect(status); said.push(r.body); return r.body; };
  await using(from, db => db.query('CREATE TABLE mine (id int PRIMARY KEY); INSERT INTO mine VALUES (1),(2)'));
  await send('post', '/check', {}, 400);
  await send('put', '/strings', { from }, 200);
  await send('put', '/strings', { to: from }, 400);                 // both the same database
  await send('put', '/strings', { to: config.databaseUrl }, 400);   // the shop's own database
  assert.deepEqual((await send('put', '/strings', { to }, 200)).saved, { from: place(from).label, to: place(to).label });
  await api.put(`${base}/strings`).send({ to }).expect(401);

  const seen = await send('post', '/check', {}, 200), expect = { from: seen.from, to: seen.to };
  await send('post', '/start', {}, 400);                            // a saved string is used only with what the owner was shown
  await send('put', '/strings', { to: later }, 200);
  await send('post', '/start', { expect }, 409);                    // changed since the owner said yes
  await send('put', '/strings', { to }, 200);
  await send('post', '/start', { expect }, 202);
  let job;
  for (let i = 0; i < 200; i++) { job = (await agent.get(base).expect(200)).body.job; if (job.state !== 'running') break; await new Promise(r => setTimeout(r, 50)); }
  assert.equal(job.state, 'done', job.error);
  assert.equal(await using(to, async db => (await db.query('SELECT count(*)::int AS n FROM mine')).rows[0].n), 2);
  assert.equal(await using(later, async db => (await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n), 0);

  const everything = JSON.stringify([said, (await agent.get(base)).body, (await agent.get('/api/admin/settings')).body, (await agent.get('/api/admin/logs')).body, (await pool.query('SELECT * FROM admin_logs')).rows]);
  assert.ok(!everything.includes('never-shown-2'));
  await write(agent, 'delete', `${base}/strings`, {}).expect(200);
  assert.deepEqual((await agent.get(base).expect(200)).body.saved, { from: null, to: null });
});
