import pg from 'pg';

export function createPool(config) {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, ssl: config.ssl,
    // min: a few connections stay open while the server is quiet, so the first requests after a pause do not each wait for a new one.
    max: 10, min: 4, keepAlive: true, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 10000, application_name: 'adminshops-server',
    // Keeps this app's tables apart when the database is shared with another app.
    ...(config.schema ? { options: `-c search_path=${config.schema}` } : {}) });
  pool.appSchema = config.schema;
  pool.on('error', error => console.error(`PostgreSQL idle connection failed (${describeDbError(error)})`));
  return pool;
}

export async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await work(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

/** Safe, credential-free description of a database error for logs. */
export function describeDbError(error) {
  const code = typeof error?.code === 'string' ? error.code : 'internal';
  const message = /^[0-9A-Z]{5}$/.test(code) ? String(error.message).slice(0, 200) : (error?.code ? '' : 'unexpected error');
  return `code=${code}${message ? ` ${message}` : ''}`;
}
