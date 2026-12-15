import { Router } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { tokenHash } from '../auth.js';
import { ApiError } from '../errors.js';
import { transaction } from '../db/pool.js';
import { readSettings } from '../settings.js';
import { audit, idSchema, one, paged, pagination, text } from '../validation.js';

// API access tokens let a seller's own software call the seller API. They are not the keys being sold.
export function keysRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query); const userId = idSchema.optional().parse(req.query.userId);
    const count = await pool.query('SELECT count(*) AS total FROM api_keys WHERE ($1::uuid IS NULL OR user_id=$1)', [userId ?? null]);
    const result = await pool.query(`SELECT k.id,k.user_id,k.name,k.prefix,k.expires_at,k.revoked_at,k.created_at,u.username
      FROM api_keys k JOIN users u ON u.id=k.user_id WHERE ($1::uuid IS NULL OR k.user_id=$1) ORDER BY k.created_at DESC,k.id LIMIT $2 OFFSET $3`, [userId ?? null, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/', async (req, res) => {
    const input = z.object({ userId: idSchema, name: text, expiresInDays: z.number().int().min(1).max(365).default(90) }).strict().parse(req.body);
    const token = `ask_${randomBytes(32).toString('hex')}`; const id = randomUUID();
    const result = await transaction(pool, async client => {
      const user = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [input.userId]));
      if (user.status !== 'active') throw new ApiError(409, 'API keys require an active user');
      const row = one(await client.query(`INSERT INTO api_keys(id,user_id,name,token_hash,prefix,expires_at) VALUES ($1,$2,$3,$4,$5,$6)
        RETURNING id,user_id,name,prefix,expires_at,revoked_at,created_at`, [id, input.userId, input.name, tokenHash(token), token.slice(0, 12), new Date(Date.now() + input.expiresInDays * 86400000)]));
      await audit(client, req, 'api_key_create', 'api_key', id, { username: user.username }); return row;
    });
    res.status(201).json({ ...result, token }); // Shown once; raw token is never stored or logged.
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      one(await client.query('UPDATE api_keys SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 RETURNING id', [id]));
      await audit(client, req, 'api_key_revoke', 'api_key', id);
    });
    res.status(204).end();
  });
  return router;
}

// Who is using the seller API today.
export function apiMonitorRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const settings = await readSettings(pool, ['api_default_limit']);
    const totals = await pool.query(`SELECT (SELECT count(*) FROM users WHERE api_enabled=true) AS users,
      (SELECT COALESCE(sum(calls),0) FROM api_usage WHERE day=current_date) AS calls,
      (SELECT COALESCE(sum(limited),0) FROM api_usage WHERE day=current_date) AS limited`);
    const filter = 'WHERE u.api_enabled=true AND strpos(lower(u.username),$1)>0';
    const count = await pool.query(`SELECT count(*) AS total FROM users u ${filter}`, [p.q.toLowerCase()]);
    const result = await pool.query(`SELECT u.id,u.username,u.status,u.api_rate_limit,COALESCE(a.calls,0) AS calls,COALESCE(a.limited,0) AS limited
      FROM users u LEFT JOIN api_usage a ON a.user_id=u.id AND a.day=current_date ${filter} ORDER BY COALESCE(a.calls,0) DESC,u.username LIMIT $2 OFFSET $3`, [p.q.toLowerCase(), p.limit, p.offset]);
    res.json({ ...paged(result.rows, count, p), usersWithApi: Number(totals.rows[0].users), callsToday: Number(totals.rows[0].calls),
      limitedToday: Number(totals.rows[0].limited), defaultLimit: settings.api_default_limit });
  });
  return router;
}
