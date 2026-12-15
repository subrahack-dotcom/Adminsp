import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { settleOrder } from '../orders.js';
import { idSchema, one, paged, pagination } from '../validation.js';
import { upstreamCall, upstreamConfig } from '../upstream.js';

export function adminOrdersRouter(pool, fetcher = fetch) {
  const router = Router();
  router.use((req,res,next) => { if (req.admin?.role !== 'admin') throw new ApiError(403,'Owner account required'); next(); });
  router.get('/', async (req,res) => {
    const p = pagination(req.query);
    const status = z.enum(['pending','completed','refunded','all']).default('pending').parse(req.query.status);
    const values = [status,p.q.toLowerCase()];
    const filter = "WHERE ($1='all' OR o.status=$1) AND strpos(lower(o.product_name||' '||u.username||' '||o.id::text),$2)>0";
    const count = await pool.query(`SELECT count(*) AS total FROM purchase_orders o JOIN users u ON u.id=o.user_id ${filter}`,values);
    const rows = await pool.query(`SELECT o.*,u.username FROM purchase_orders o JOIN users u ON u.id=o.user_id ${filter} ORDER BY o.created_at DESC,o.id LIMIT $3 OFFSET $4`,[...values,p.limit,p.offset]);
    res.json(paged(rows.rows,count,p));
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