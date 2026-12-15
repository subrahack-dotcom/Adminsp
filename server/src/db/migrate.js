import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadConfig } from '../config.js';
import { createPool, describeDbError } from './pool.js';

// A migration that was edited after an earlier version ran on a live database, mapped to the later
// migration that reconciles the schema for either version. Only these may differ from the recorded
// checksum; every other applied migration must stay byte-identical. Never edit an applied migration again:
// add a new numbered file instead.
const REBASELINED = { '011_hosted_bots.sql': '013_hosted_bots_reconcile.sql' };

export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(73148290)');
    if (pool.appSchema) await client.query(`CREATE SCHEMA IF NOT EXISTS "${pool.appSchema}"`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const directory = new URL('./migrations/', import.meta.url);
    const files = (await readdir(directory)).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = await client.query('SELECT checksum FROM schema_migrations WHERE name=$1', [name]);
      if (previous.rows[0]) {
        if (previous.rows[0].checksum !== checksum) {
          if (!REBASELINED[name] || !files.includes(REBASELINED[name])) throw new Error(`Applied migration changed: ${name}`);
          await client.query('UPDATE schema_migrations SET checksum=$2 WHERE name=$1', [name, checksum]);
          console.log(`Accepted edited ${name}; ${REBASELINED[name]} reconciles the tables`);
        }
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name,checksum) VALUES ($1,$2)', [name, checksum]);
        await client.query('COMMIT');
        console.log(`Applied ${name}`);
      } catch (error) { await client.query('ROLLBACK'); throw error; }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(73148290)').catch(() => {});
    client.release();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let pool;
  try { pool = createPool(loadConfig()); await migrate(pool); }
  catch (error) { console.error(error.message.startsWith('Invalid server variables') || error.message.startsWith('Applied migration changed') ? error.message : `Migration failed (${describeDbError(error)})`); process.exitCode = 1; }
  finally { await pool?.end(); }
}