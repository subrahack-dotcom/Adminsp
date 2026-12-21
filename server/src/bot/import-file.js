// Reads the backup file (SQLite, .db) of a seller's older, separately built Telegram bot into the same rows `readOldBot` gives,
// so `importUsers`/`importHistory` bring it in by the same rules. The file is only read, lives on disk only while it is read
// and is never kept.
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '../errors.js';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_USERS = 50000, MAX_HISTORY = 200000, MAGIC = 'SQLite format 3\u0000';
// Such a bot writes its dates as text without a time zone, in UTC; they are marked as UTC so they are not read as local time.
const NAIVE = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)$/;
const utc = row => { for (const key of Object.keys(row)) { const m = typeof row[key] === 'string' && NAIVE.exec(row[key]); if (m) row[key] = `${m[1]}T${m[2]}Z`; } return row; };

export async function readOldFile(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.length > MAX_FILE_BYTES || bytes.subarray(0, 16).toString('latin1') !== MAGIC)
    throw new ApiError(400, 'This is not a backup file (.db) of an old bot, or it is larger than 8 MB. Nothing was changed.');
  const path = join(tmpdir(), `old-bot-${randomUUID()}.db`);
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    await writeFile(path, bytes, { mode: 0o600 });
    db = new DatabaseSync(path, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const all = (names, max, what) => {
      const table = names.find(name => tables.has(name));
      if (!table) return [];
      const rows = db.prepare(`SELECT * FROM ${table} LIMIT ${max + 1}`).all();
      if (rows.length > max) throw new ApiError(400, `The old bot has more than ${max} ${what}. Nothing was changed.`);
      return rows.map(row => utc({ ...row }));
    };
    if (!tables.has('users')) throw new ApiError(400, 'This file has no users table, so it is not a backup of an old bot. Nothing was changed.');
    return { users: all(['users'], MAX_USERS, 'users'), orders: all(['orders'], MAX_HISTORY, 'orders'), payments: all(['transactions'], MAX_HISTORY, 'payments'),
      wallet: all(['wallet_transactions'], MAX_HISTORY, 'wallet lines'), log: all(['admin_logs', 'activity_logs'], MAX_HISTORY, 'log lines') };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'The backup file could not be read. Nothing was changed.', `Old file: ${String(error?.code ?? error?.message ?? 'unreadable').slice(0, 120)}`);
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    await rm(path, { force: true }).catch(() => {});
  }
}
