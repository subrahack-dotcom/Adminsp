import { Router } from 'express';
import { z } from 'zod';
import { paged, pagination } from '../validation.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
// Every key sold, searchable by key text, seller, date and where it was bought.
export function salesRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const input = z.object({ user: z.string().trim().max(80).default(''), from: day, to: day, via: z.enum(['api','dashboard']).optional() })
      .parse({ user: req.query.user, from: req.query.from || undefined, to: req.query.to || undefined, via: req.query.via || undefined });
    const from = input.from ? new Date(`${input.from}T00:00:00Z`) : null;
    const to = input.to ? new Date(new Date(`${input.to}T00:00:00Z`).getTime() + 86400000) : null;
    const filter = `WHERE strpos(lower(s.key_text),$1)>0 AND strpos(lower(u.username),$2)>0 AND ($3::timestamptz IS NULL OR s.created_at>=$3)
      AND ($4::timestamptz IS NULL OR s.created_at<$4) AND ($5::text IS NULL OR s.via=$5)`;
    const values = [p.q.toLowerCase(), input.user.toLowerCase(), from, to, input.via ?? null];
    const count = await pool.query(`SELECT count(*) AS total,COALESCE(sum(s.price_cents),0) AS amount_cents FROM key_sales s JOIN users u ON u.id=s.user_id ${filter}`, values);
    const result = await pool.query(`SELECT s.id,s.product_name,s.plan_label,s.key_text,s.price_cents,s.via,s.created_at,u.username
      FROM key_sales s JOIN users u ON u.id=s.user_id ${filter} ORDER BY s.created_at DESC,s.id LIMIT $6 OFFSET $7`, [...values, p.limit, p.offset]);
    res.json({ ...paged(result.rows, count, p), amountCents: String(count.rows[0].amount_cents) });
  });
  return router;
}
