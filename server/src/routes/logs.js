import { Router } from 'express';
import { z } from 'zod';
import { pagination, paged } from '../validation.js';

export function logsRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const action = z.string().max(100).optional().parse(req.query.action || undefined);
    const search = p.q.toLowerCase();
    const filter = "WHERE ($1::text IS NULL OR action=$1) AND (strpos(lower(details::text),$2)>0 OR strpos(lower(actor),$2)>0 OR strpos(lower(COALESCE(ip,'')),$2)>0)";
    const count = await pool.query(`SELECT count(*) AS total FROM admin_logs ${filter}`, [action ?? null, search]);
    const result = await pool.query(`SELECT * FROM admin_logs ${filter} ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4`, [action ?? null, search, p.limit, p.offset]);
    const actions = await pool.query('SELECT DISTINCT action FROM admin_logs ORDER BY action');
    res.json({ ...paged(result.rows, count, p), actions: actions.rows.map(r => r.action) });
  });
  return router;
}
