import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { readSettings, writeSetting } from './settings.js';
import { audit } from './validation.js';

// Owner's rule (2026-12-31): the main admin gives two connection strings and presses a button; everything in the first PostgreSQL
// database is copied into the second. The strings can be kept (settings, write-only) and changed; nothing runs by itself, and this shop's own database is never the one written to.
// The copy is a snapshot of the source (one read-only transaction) written in one transaction: it arrives whole or not at all.

const q = name => `"${String(name).replaceAll('"', '""')}"`;
const full = (schema, name) => `${q(schema)}.${q(name)}`;
const lit = text => `'${String(text).replaceAll("'", "''")}'`;
const USER_NS = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'";
// Things an extension brought are made again by the extension, never copied one by one.
const own = (catalog, oid) => `NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid='${catalog}'::regclass AND x.objid=${oid} AND x.deptype='e')`;
const reason = error => String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);

/** A connection string as a place: `key` tells two strings for one database apart from two databases, `label` is safe to show (no user, no password). */
export function place(text) {
  let url;
  try { url = new URL(String(text).trim()); } catch { throw new ApiError(400, 'Enter a full PostgreSQL connection string (postgresql://user:password@host/database)'); }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!/^postgres(ql)?:$/.test(url.protocol) || !url.hostname || !database) throw new ApiError(400, 'Enter a full PostgreSQL connection string (postgresql://user:password@host/database)');
  // Neon gives one database two addresses: with and without "-pooler".
  const host = url.hostname.toLowerCase().replace('-pooler.', '.');
  return { url, key: `${host}:${url.port || 5432}/${database}`, label: `${url.hostname}${url.port && url.port !== '5432' ? `:${url.port}` : ''}/${database}` };
}

async function open(text, what) {
  const { url } = place(text);
  const mode = url.searchParams.get('sslmode');
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat', 'useLibpqCompat']) url.searchParams.delete(key);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  // As PostgreSQL's own tools read sslmode: verify-full insists on a known certificate, anything else accepts the provider's own.
  const tries = mode === 'disable' || (local && !mode) ? [false]
    : mode?.startsWith('verify') ? [{ rejectUnauthorized: true }]
    : [{ rejectUnauthorized: true }, { rejectUnauthorized: false }, ...(mode ? [] : [false])];
  let last;
  for (const ssl of tries) {
    const client = new pg.Client({ connectionString: url.toString(), ssl, connectionTimeoutMillis: 20000, keepAlive: true, application_name: 'adminshops-copy' });
    client.on('error', () => {});
    try { await client.connect(); return client; }
    catch (error) {
      last = error; await client.end().catch(() => {});
      if (/^[0-9A-Z]{5}$/.test(error?.code ?? '')) break;   // the database answered (wrong password, no such database): another try changes nothing
    }
  }
  throw new ApiError(400, `Could not open the ${what} database: ${reason(last)}`);
}

const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
const ISO = "SET LOCAL search_path TO ''; SET LOCAL datestyle TO ISO; SET LOCAL intervalstyle TO postgres; SET LOCAL statement_timeout TO 0";

/** What the copy cannot carry; a database that has any of it is refused rather than copied with a piece missing. */
async function unsupported(db) {
  return (await rows(db, `
    SELECT CASE WHEN c.relkind='p' OR c.relispartition THEN 'partitioned table' WHEN c.relkind='m' THEN 'materialized view' WHEN c.relkind='f' THEN 'foreign table' ELSE 'table with row security' END AS kind, c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE ${USER_NS} AND ${own('pg_class', 'c.oid')} AND (c.relkind IN ('p','m','f') OR c.relispartition OR (c.relkind='r' AND c.relrowsecurity))
    UNION ALL
    SELECT 'custom type', t.typname FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE ${USER_NS} AND ${own('pg_type', 't.oid')} AND (t.typtype IN ('d','r','m') OR (t.typtype='c' AND (SELECT k.relkind FROM pg_class k WHERE k.oid=t.typrelid)='c'))
    UNION ALL
    SELECT 'custom aggregate', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE ${USER_NS} AND ${own('pg_proc', 'p.oid')} AND p.prokind IN ('a','w')
    UNION ALL
    SELECT 'inherited table', c.relname FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${USER_NS} AND NOT c.relispartition
    LIMIT 8`)).map(r => `${r.kind} ${r.name}`);
}

const tablesOf = db => rows(db, `SELECT c.oid, n.nspname AS schema, c.relname AS name, c.relpersistence AS persistence FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE ${USER_NS} AND c.relkind='r' AND ${own('pg_class', 'c.oid')} ORDER BY n.nspname, c.relname`);

/** Everything the owner made in the target is removed, so the target ends as the source and nothing else. */
async function clear(db) {
  const relations = await rows(db, `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${USER_NS} AND c.relkind IN ('r','p','v','m','f','S') AND ${own('pg_class', 'c.oid')} ORDER BY (c.relkind='S'), c.oid DESC`);
  const KIND = { r: 'TABLE', p: 'TABLE', v: 'VIEW', m: 'MATERIALIZED VIEW', f: 'FOREIGN TABLE', S: 'SEQUENCE' };
  for (const r of relations) await db.query(`DROP ${KIND[r.kind]} IF EXISTS ${full(r.schema, r.name)} CASCADE`);
  for (const r of await rows(db, `SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${USER_NS} AND ${own('pg_proc', 'p.oid')}`))
    await db.query(`DROP ROUTINE IF EXISTS ${r.sig} CASCADE`);
  for (const r of await rows(db, `SELECT n.nspname AS schema, t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${USER_NS} AND ${own('pg_type', 't.oid')}
    AND (t.typtype IN ('e','d','r') OR (t.typtype='c' AND (SELECT k.relkind FROM pg_class k WHERE k.oid=t.typrelid)='c'))`))
    await db.query(`DROP TYPE IF EXISTS ${full(r.schema, r.name)} CASCADE`);
}

/** What the owner is shown before the copy starts. */
export async function inspect(from, to) {
  const source = await open(from, 'source');
  try {
    const target = await open(to, 'target');
    try {
      const missing = await unsupported(source);
      if (missing.length) throw new ApiError(422, `This copy cannot carry: ${missing.join(', ')}`);
      const size = (await rows(source, 'SELECT pg_database_size(current_database())::text AS bytes'))[0];
      return { sourceTables: (await tablesOf(source)).length, sourceBytes: Number(size.bytes), targetTables: (await tablesOf(target)).length };
    } finally { await target.end().catch(() => {}); }
  } finally { await source.end().catch(() => {}); }
}

/**
 * Copies every table, row, number counter, rule, index, view, function and trigger of `from` into `to`.
 * `replace` must be true when the target already holds tables; they are removed inside the same transaction, so a failed copy leaves them as they were.
 */
export async function copyDatabase(from, to, { replace = false, onProgress = () => {}, batch = 200 } = {}) {
  const source = await open(from, 'source');
  let target;
  try {
    target = await open(to, 'target');
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); await source.query(ISO);
    await target.query('BEGIN'); await target.query(`${ISO}; SET LOCAL check_function_bodies TO off`);
    const missing = await unsupported(source);
    if (missing.length) throw new ApiError(422, `This copy cannot carry: ${missing.join(', ')}`);
    if ((await tablesOf(target)).length) {
      if (!replace) throw new ApiError(409, 'The target database already has tables');
      onProgress({ step: 'Emptying the target' });
      await clear(target);
    }

    onProgress({ step: 'Reading the source' });
    const tables = await tablesOf(source);
    const oids = tables.map(t => t.oid);
    for (const table of tables) table.rows = Number((await rows(source, `SELECT count(*)::text AS n FROM ONLY ${full(table.schema, table.name)}`))[0].n);
    const progress = { tablesDone: 0, tablesTotal: tables.length, rowsDone: 0, rowsTotal: tables.reduce((sum, t) => sum + t.rows, 0) };
    onProgress({ step: 'Making the tables', ...progress });

    for (const s of await rows(source, `SELECT n.nspname AS name FROM pg_namespace n WHERE ${USER_NS} AND ${own('pg_namespace', 'n.oid')} ORDER BY 1`))
      await target.query(`CREATE SCHEMA IF NOT EXISTS ${q(s.name)}`);
    for (const e of await rows(source, "SELECT e.extname AS name, n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname<>'plpgsql' ORDER BY e.oid"))
      await target.query(`CREATE EXTENSION IF NOT EXISTS ${q(e.name)}${e.schema === 'pg_catalog' ? '' : ` WITH SCHEMA ${q(e.schema)}`}`);
    for (const t of await rows(source, `SELECT n.nspname AS schema, t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE ${USER_NS} AND ${own('pg_type', 't.oid')} GROUP BY t.oid, n.nspname, t.typname ORDER BY t.oid`))
      await target.query(`CREATE TYPE ${full(t.schema, t.name)} AS ENUM (${t.labels.map(lit).join(',')})`);

    // A counter that belongs to an "identity" column is made with its column; every other one is made first, because column defaults read it.
    const OWNER = kind => `(SELECT json_build_object('schema',tn.nspname,'table',tc.relname,'column',a.attname) FROM pg_depend d JOIN pg_class tc ON tc.oid=d.refobjid
      JOIN pg_namespace tn ON tn.oid=tc.relnamespace JOIN pg_attribute a ON a.attrelid=tc.oid AND a.attnum=d.refobjsubid
      WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.refclassid='pg_class'::regclass AND d.deptype='${kind}' LIMIT 1)`;
    const sequences = await rows(source, `SELECT n.nspname AS schema, c.relname AS name, format_type(s.seqtypid,NULL) AS type, s.seqstart::text AS start, s.seqincrement::text AS step,
      s.seqmax::text AS max, s.seqmin::text AS min, s.seqcache::text AS cache, s.seqcycle AS cycle, ${OWNER('a')} AS owned, ${OWNER('i')} AS identity
      FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${USER_NS} AND ${own('pg_class', 'c.oid')} ORDER BY c.oid`);
    for (const s of sequences) {
      Object.assign(s, (await rows(source, `SELECT last_value::text AS value, is_called AS called FROM ${full(s.schema, s.name)}`))[0]);
      if (!s.identity) await target.query(`CREATE SEQUENCE ${full(s.schema, s.name)} AS ${s.type} INCREMENT BY ${s.step} MINVALUE ${s.min} MAXVALUE ${s.max} START WITH ${s.start} CACHE ${s.cache}${s.cycle ? ' CYCLE' : ''}`);
    }
    for (const f of await rows(source, `SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${USER_NS} AND ${own('pg_proc', 'p.oid')} AND p.prokind IN ('f','p') ORDER BY p.oid`))
      await target.query(f.def);

    const columns = await rows(source, `SELECT a.attrelid AS oid, a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required, a.attidentity AS identity, a.attgenerated AS generated,
      pg_get_expr(d.adbin,d.adrelid) AS def,
      CASE WHEN a.attcollation<>t.typcollation THEN (SELECT quote_ident(cn.nspname)||'.'||quote_ident(co.collname) FROM pg_collation co JOIN pg_namespace cn ON cn.oid=co.collnamespace WHERE co.oid=a.attcollation) END AS collation
      FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attnum>0 AND NOT a.attisdropped AND a.attrelid=ANY($1::oid[]) ORDER BY a.attrelid, a.attnum`, [oids]);
    for (const table of tables) {
      table.columns = columns.filter(c => c.oid === table.oid);
      const lines = table.columns.map(c => `${q(c.name)} ${c.type}${c.collation ? ` COLLATE ${c.collation}` : ''}${
        c.generated ? ` GENERATED ALWAYS AS (${c.def}) STORED` : c.identity ? ` GENERATED ${c.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY` : c.def !== null ? ` DEFAULT ${c.def}` : ''}${c.required ? ' NOT NULL' : ''}`);
      await target.query(`CREATE ${table.persistence === 'u' ? 'UNLOGGED ' : ''}TABLE ${full(table.schema, table.name)} (${lines.join(', ')})`);
    }

    // Rows travel as text, so a time keeps its microseconds and a long number every digit.
    for (const table of tables) {
      const name = full(table.schema, table.name), kept = table.columns.filter(c => !c.generated);
      onProgress({ step: 'Copying rows', table: table.name, ...progress });
      let written = 0;
      if (kept.length && table.rows) {
        const insert = `INSERT INTO ${name} (${kept.map(c => q(c.name)).join(',')})${kept.some(c => c.identity) ? ' OVERRIDING SYSTEM VALUE' : ''}
          SELECT ${kept.map((c, i) => `(r->>${i})::${c.type}`).join(',')} FROM json_array_elements($1::json) AS r`;
        await source.query(`DECLARE copy_rows NO SCROLL CURSOR FOR SELECT ${kept.map(c => `${q(c.name)}::text`).join(',')} FROM ONLY ${name}`);
        for (;;) {
          const chunk = (await source.query({ text: `FETCH ${batch} FROM copy_rows`, rowMode: 'array' })).rows;
          if (!chunk.length) break;
          written += (await target.query(insert, [JSON.stringify(chunk)])).rowCount;
          progress.rowsDone += chunk.length;
          onProgress({ step: 'Copying rows', table: table.name, ...progress });
        }
        await source.query('CLOSE copy_rows');
      }
      if (kept.length && written !== table.rows) throw new Error(`Table ${table.name}: ${table.rows} rows in the source but ${written} arrived`);
      progress.tablesDone += 1;
    }

    onProgress({ step: 'Adding rules and indexes', ...progress });
    const constraints = await rows(source, `SELECT n.nspname AS schema, c.relname AS "table", k.conname AS name, k.contype AS kind, pg_get_constraintdef(k.oid) AS def
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE k.conrelid=ANY($1::oid[]) AND k.contype IN ('p','u','c','x','f') ORDER BY (k.contype<>'p'), c.relname, k.conname`, [oids]);
    const add = k => target.query(`ALTER TABLE ${full(k.schema, k.table)} ADD CONSTRAINT ${q(k.name)} ${k.def}`);
    for (const k of constraints.filter(k => k.kind !== 'f')) await add(k);
    for (const i of await rows(source, `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i WHERE i.indrelid=ANY($1::oid[])
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('p','u','x')) ORDER BY i.indexrelid`, [oids]))
      await target.query(i.def);
    for (const k of constraints.filter(k => k.kind === 'f')) await add(k);
    for (const v of await rows(source, `SELECT n.nspname AS schema, c.relname AS name, pg_get_viewdef(c.oid) AS def FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE ${USER_NS} AND c.relkind='v' AND ${own('pg_class', 'c.oid')} ORDER BY c.oid`))
      await target.query(`CREATE VIEW ${full(v.schema, v.name)} AS ${v.def}`);
    for (const t of await rows(source, 'SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t WHERE t.tgrelid=ANY($1::oid[]) AND NOT t.tgisinternal ORDER BY t.oid', [oids]))
      await target.query(t.def);
    for (const s of sequences) {
      if (s.identity) await target.query('SELECT setval(pg_get_serial_sequence($1,$2)::regclass,$3::bigint,$4)', [full(s.identity.schema, s.identity.table), s.identity.column, s.value, s.called]);
      else {
        await target.query('SELECT setval($1::regclass,$2::bigint,$3)', [full(s.schema, s.name), s.value, s.called]);
        if (s.owned) await target.query(`ALTER SEQUENCE ${full(s.schema, s.name)} OWNED BY ${full(s.owned.schema, s.owned.table)}.${q(s.owned.column)}`);
      }
    }
    onProgress({ step: 'Saving', ...progress });
    await target.query('COMMIT');
    await source.query('COMMIT');
    return { tables: progress.tablesTotal, rows: progress.rowsDone };
  } finally {
    // An unfinished copy is dropped with its connection, so the target keeps what it had.
    await target?.end().catch(() => {});
    await source.end().catch(() => {});
  }
}

/** `/api/admin/db-copy`: main admin only. One copy at a time; its progress lives in memory. Saved strings stay on this server: only where they point (`label`) is ever sent back or logged. */
export function dbCopyRouter(pool, config, { copy = copyDatabase, look = inspect } = {}) {
  const router = Router();
  let job = null;
  const KEYS = { from: 'db_copy_from', to: 'db_copy_to' };
  const string = z.string().trim().min(1).max(2000).optional();
  const strings = z.object({ from: string, to: string });
  const kept = async db => { const s = await readSettings(db, Object.values(KEYS)); return { from: s[KEYS.from], to: s[KEYS.to] }; };
  const labels = saved => ({ from: saved.from ? place(saved.from).label : null, to: saved.to ? place(saved.to).label : null });
  // What was typed now, else the saved string.
  const chosen = async input => {
    const saved = await kept(pool), from = input.from ?? saved.from, to = input.to ?? saved.to;
    if (!from || !to) throw new ApiError(400, 'Enter both connection strings first');
    return { from, to };
  };
  const checked = input => {
    const from = input.from && place(input.from), to = input.to && place(input.to);
    if (from && to && from.key === to.key) throw new ApiError(400, 'Both strings point at the same database');
    // Emptying the database this server is running on would stop the shop.
    if (to && to.key === place(config.databaseUrl).key) throw new ApiError(400, 'The target is the database this shop is running on. Copy into another database.');
    return { from, to };
  };
  const shown = () => job && { ...job };
  router.use((req, res, next) => { if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can copy a database'); next(); });
  router.get('/', async (req, res) => res.json({ job: shown(), saved: labels(await kept(pool)) }));
  // Saves one or both strings; the one that is left out stays as it is.
  router.put('/strings', async (req, res) => {
    const input = strings.strict().refine(v => v.from || v.to, 'Enter a connection string').parse(req.body);
    const saved = await transaction(pool, async client => {
      const next = { ...(await kept(client)), ...input };
      checked(next);
      for (const side of ['from', 'to']) if (input[side]) await writeSetting(client, KEYS[side], input[side]);
      await audit(client, req, 'db_copy_strings', 'setting', 'db_copy', { changed: Object.keys(input) });
      return next;
    });
    res.json({ saved: labels(saved) });
  });
  router.delete('/strings', async (req, res) => {
    await transaction(pool, async client => {
      for (const key of Object.values(KEYS)) await writeSetting(client, key, undefined);
      await audit(client, req, 'db_copy_strings', 'setting', 'db_copy', { removed: true });
    });
    res.json({ saved: { from: null, to: null } });
  });
  router.post('/check', async (req, res) => {
    const input = await chosen(strings.strict().parse(req.body)), { from, to } = checked(input);
    res.json({ ...(await look(input.from, input.to)), from: from.label, to: to.label });
  });
  router.post('/start', async (req, res) => {
    const { replace, expect, ...typed } = strings.extend({ replace: z.boolean().default(false), expect: z.object({ from: z.string().max(2000), to: z.string().max(2000) }).strict().optional() }).strict().parse(req.body);
    const input = await chosen(typed), { from, to } = checked(input);
    // `expect` is what the owner was shown and said yes to. A saved string changed since then (another tab, another phone) must never send the copy elsewhere.
    if ((!typed.from || !typed.to) && !expect) throw new ApiError(400, 'Check the copy first');
    if (expect && (expect.from !== from.label || expect.to !== to.label)) throw new ApiError(409, 'The saved strings were changed meanwhile. Press the button again.');
    if (job?.state === 'running') throw new ApiError(409, 'A copy is already running');
    const mine = job = { id: randomUUID(), state: 'running', step: 'Connecting', table: null, tablesDone: 0, tablesTotal: 0, rowsDone: 0, rowsTotal: 0,
      from: from.label, to: to.label, startedAt: new Date().toISOString(), finishedAt: null, error: null };
    console.log(`db_copy_started by=${req.admin.username ?? req.admin.role}`);
    copy(input.from, input.to, { replace, onProgress: update => Object.assign(mine, update) })
      .then(() => Object.assign(mine, { state: 'done', step: 'Done' }), error => Object.assign(mine, { state: 'failed', error: reason(error) }))
      .finally(() => { mine.finishedAt = new Date().toISOString(); console.log(`db_copy_${mine.state} tables=${mine.tablesDone} rows=${mine.rowsDone}`); });
    res.status(202).json({ job: shown() });
  });
  return router;
}
