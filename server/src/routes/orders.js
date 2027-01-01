import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { pendingReason, settleOrder } from '../orders.js';
import { idSchema, one, paged, pagination } from '../validation.js';
import { upstreamCall, upstreamConfig } from '../upstream.js';

export function adminOrdersRouter(pool, fetcher = fetch) {
  const router = Router();
  router.use((req,res,next) => { if (req.admin?.role !== 'admin') throw new ApiError(403,'Owner account required'); next(); });
  router.get('/', async (req,res) => {
    const p = pagination(req.query);
    const status = z.enum(['pending','completed','refunded','all']).default('pending').parse(req.query.status);
    // `user`: one user's own order history (the Users page).
    const user = req.query.user ? idSchema.parse(req.query.user) : null;
    const values = [status,p.q.toLowerCase(),user];
    const filter = "WHERE ($1='all' OR o.status=$1) AND strpos(lower(o.product_name||' '||u.username||' '||o.id::text),$2)>0 AND ($3::uuid IS NULL OR o.user_id=$3)";
    const count = await pool.query(`SELECT count(*) AS total,COALESCE(sum(o.price_cents) FILTER (WHERE o.status='completed'),0) AS spent FROM purchase_orders o JOIN users u ON u.id=o.user_id ${filter}`,values);
    // Who, where, why: the buyer and their seller, the channel (a hosted bot's order is placed under 'bot-<purchase id>'), and the reason it waits.
    const rows = await pool.query(`SELECT o.*,u.username,u.username AS buyer_username,u.name AS buyer_name,par.username AS parent_reseller_username,
      CASE WHEN bp.id IS NOT NULL THEN 'bot' ELSE o.via END AS source,b.bot_username,b.name AS bot_name,bp.tg_user_id AS bot_customer_id
      FROM purchase_orders o JOIN users u ON u.id=o.user_id LEFT JOIN users par ON par.id=u.parent_id
      LEFT JOIN bot_purchases bp ON bp.id=CASE WHEN o.idempotency_key ~ '^bot-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(o.idempotency_key,5)::uuid END
      LEFT JOIN hosted_bots b ON b.id=bp.bot_id AND COALESCE(bp.payer_id,b.user_id)=o.user_id
      ${filter} ORDER BY o.created_at DESC,o.id LIMIT $4 OFFSET $5`,[...values,p.limit,p.offset]);
    res.json({ ...paged(rows.rows.map(row => ({ ...row, bot_customer_id: row.bot_customer_id == null ? null : String(row.bot_customer_id), pending_reason: pendingReason(row) })),count,p), spentCents: String(count.rows[0].spent) });
  });
  router.post('/:id/review',async(req,res) => {
    const input=z.object({action:z.enum(['complete','refund','pending']),key:z.string().trim().max(10000).optional(),note:z.string().trim().min(1).max(1000)}).strict().parse(req.body);
    res.json(await settleOrder(pool,idSchema.parse(req.params.id),input,req));
  });
  router.get('/:id/evidence',async(req,res) => {
    const order=one(await pool.query('SELECT * FROM purchase_orders WHERE id=$1',[idSchema.parse(req.params.id)]));
    if (!order.upstream_launch_id) return res.json({message:'Check the real API account using this order ID as the idempotency key. No automatic retry or refund.',order_id:order.id});
    const data=await upstreamCall(await upstreamConfig(pool),'GET',`/glory?id=${encodeURIComponent(order.upstream_launch_id)}`,null,fetcher);
    const launch=data?.launch ?? (Array.isArray(data?.launches)?data.launches.find(item=>String(item.id)===order.upstream_launch_id):data);
    res.json({id:launch?.id ?? order.upstream_launch_id,state:typeof launch?.state==='string'?launch.state:'unknown',guild_id:order.guild_id,refunded:launch?.refunded === true}); // Whitelisted read-only evidence, never private provider fields.
  });
  return router;
}