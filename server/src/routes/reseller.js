import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hitLimit, tokenHash } from '../auth.js';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { hashPassword } from '../security.js';
import { pricing } from '../pricing.js';
import { publicSettings } from '../settings.js';
import { MAX_SUB_SELLERS } from './subsellers.js';
import { subStartCents } from '../sub-funds.js';
import { refuseUsed } from '../deposit-refs.js';
import { addressOf, createGuard } from '../guard.js';
import { upstreamCall, upstreamConfig } from '../upstream.js';
import { orderResult, placeOrder } from '../orders.js';
import { balanceAfter, heldFromSub, hiddenFrom, idSchema, money, one, paged, pagination, passwordSchema, toCents, usernameSchema } from '../validation.js';

// Seller operations shared by API tokens and the signed-in user's browser dashboard.
export function resellerRouter(pool, { portal = false, fetcher = fetch, guard = createGuard() } = {}) {
  const router = Router();
  router.use(async (req, res, next) => {
    let user;
    if (portal) {
      if (req.admin?.role !== 'user' || !req.admin.id) throw new ApiError(403, 'User account required');
      user = (await pool.query("SELECT * FROM users WHERE id=$1 AND status='active'", [req.admin.id])).rows[0];
      if (!user) throw new ApiError(401, 'Sign in required');
      req.portal = true;
    } else {
      const token = req.get('Authorization')?.replace(/^Bearer /, '');
      if (!token || !/^ask_[a-f0-9]{64}$/.test(token)) throw new ApiError(401, 'Valid API key required');
      guard.beforeLookUp(req, res, token);
      user = (await pool.query(`SELECT u.* FROM api_keys k JOIN users u ON u.id=k.user_id
        WHERE k.token_hash=$1 AND k.revoked_at IS NULL AND k.expires_at>now() AND u.status='active'`, [tokenHash(token)])).rows[0];
      if (!user) { guard.failed(req); throw new ApiError(401, 'Valid API key required'); }
      guard.remember(token);
      if (!user.api_enabled) throw new ApiError(403, 'API access is switched off for this account');
    }
    const settings = await publicSettings(pool);
    if (settings.maintenance_on) throw new ApiError(503, settings.maintenance_message || 'The shop is under maintenance');
    if (!portal) {
      // API limits and usage metrics do not count clicks in the user's own dashboard.
      const hit = await hitLimit(pool, 'seller', user.id, user.api_rate_limit ?? settings.api_default_limit, 60000);
      await pool.query(`INSERT INTO api_usage(user_id,day,calls,limited,last_call_at,last_ip) VALUES ($1,current_date,$2,$3,now(),$4)
        ON CONFLICT(user_id,day) DO UPDATE SET calls=api_usage.calls+$2,limited=api_usage.limited+$3,
        last_call_at=EXCLUDED.last_call_at,last_ip=EXCLUDED.last_ip`, [user.id, hit.limited ? 0 : 1, hit.limited ? 1 : 0, addressOf(req)]);
      if (hit.limited) { res.set('Retry-After', String(hit.retryAfter)); throw new ApiError(429, 'Too many requests; try again later'); }
    }
    req.user = user; req.settings = settings; next();
  });
  router.get('/shop', (req, res) => { const s = req.settings; res.json({ shopName: s.shop_name, inrPerUsd: s.inr_per_usd, usdtToInr: s.usdt_to_inr, proInrPerUsd: s.pro_inr_per_usd, addFundsMap: s.add_funds_map }); });
  router.get('/balance', (req, res) => res.json({ username: req.user.username, balance_cents: String(req.user.balance_cents) }));
  router.get('/catalog', async (req, res) => {
    const products = await pool.query(`SELECT pr.id,pr.name,pr.badge,pr.source,pr.disabled FROM products pr WHERE pr.active=true AND pr.source IN ('upstream','stock','bantibhaiya')
      AND NOT EXISTS (SELECT 1 FROM hidden_products h WHERE h.product_id=pr.id AND h.user_id IN ${hiddenFrom('$1')}) AND NOT ${heldFromSub('$1', 'pr')} ORDER BY pr.created_at DESC,pr.id`, [req.user.id]);
    const plans = await pool.query(`SELECT pl.*,(SELECT count(*) FROM stock_keys s WHERE s.plan_id=pl.id AND s.sale_id IS NULL) AS stock
      FROM product_plans pl ORDER BY pl.position,pl.cost_cents,pl.created_at`);
    const { quote } = await pricing(pool, req.user);
    // A disabled product is listed as disabled with no plans; disabled plans are left out.
    // Products are listed by their lowest product ID first (parent product_id for parent-shop items, else the plan #number).
    const idOf = pl => { const n = Number(pl.source_plan_id); return Number.isFinite(n) && n > 0 && pl.source_plan_id !== '' ? n : Number(pl.number ?? Infinity); };
    const rank = new Map(products.rows.map(p => [p.id, Math.min(Infinity, ...plans.rows.filter(pl => pl.product_id === p.id).map(idOf))]));
    products.rows.sort((a, b) => rank.get(a.id) - rank.get(b.id) || 0);
    res.json({ data: products.rows.map(p => ({ id: p.id, name: p.name, badge: p.badge, disabled: Boolean(p.disabled),
      plans: p.disabled ? [] : plans.rows.filter(pl => pl.product_id === p.id && !pl.disabled).map(pl => ({ id: pl.id, number: Number(pl.number), label: pl.label, needs_guild_id: p.source === 'upstream' && Boolean(pl.needs_guild_id), price_cents: quote(pl).price,
        stock: p.source === 'stock' ? Number(pl.stock) : null })) })) });
  });
  const purchase = async (req,res) => {
    const result = await placeOrder(pool, req, req.body, fetcher);
    res.status(result.status === 'pending' ? 202 : 201).json(result);
  };
  router.get('/orders', async (req,res) => {
    const p=pagination(req.query);
    const count=await pool.query("SELECT count(*) AS total,count(*) FILTER (WHERE status='pending') AS pending FROM purchase_orders WHERE user_id=$1",[req.user.id]);
    const rows=await pool.query('SELECT * FROM purchase_orders WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3',[req.user.id,p.limit,p.offset]);
    // `pending` is how many of the user's orders still wait, for the closed "Your orders" header on Key History.
    res.json({...paged(rows.rows.map(row=>({...orderResult(row, req.user.balance_cents),created_at:row.created_at,guild_id:row.guild_id})),count,p),pending:Number(count.rows[0].pending)});
  });
  router.get('/glory', async (req,res) => {
    const guild=z.string().regex(/^\d{1,30}$/).optional().parse(req.query.guild_id);
    const id=idSchema.optional().parse(req.query.id);
    if (guild && id) throw new ApiError(400,'Choose guild_id or id, not both');
    if (guild) {
      const data=await upstreamCall(await upstreamConfig(pool),'GET',`/glory?guild_id=${encodeURIComponent(guild)}`,null,fetcher);
      return res.json({ok:true,data:{guild_id:guild,valid:Boolean(data?.valid),message:typeof data?.message==='string'?data.message:''}});
    }
    const rows=await pool.query(`SELECT * FROM purchase_orders WHERE user_id=$1 AND guild_id IS NOT NULL ${id?'AND id=$2':''} ORDER BY created_at DESC,id LIMIT 100`,id?[req.user.id,id]:[req.user.id]);
    if(id && !rows.rows.length) throw new ApiError(404,'Record not found');
    res.json({ok:true,launches:rows.rows.map(row=>({id:row.id,state:row.status,guild_id:row.guild_id,price_cents:row.price_cents,refunded:row.status==='refunded',progress:row.upstream_state}))});
  });
  router.post('/purchase', purchase);
  router.post('/generate', purchase); // same purchase under the name API scripts use
  router.get('/sales', async (req, res) => {
    const p = pagination(req.query);
    const count = await pool.query('SELECT count(*) AS total FROM key_sales WHERE user_id=$1', [req.user.id]);
    const result = await pool.query('SELECT id,product_name,plan_label,key_text,price_cents,via,created_at FROM key_sales WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3', [req.user.id, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  // A seller reports a payment; the admin approves it before any balance is added.
  router.post('/deposits', async (req, res) => {
    if (!req.user.can_add_funds) throw new ApiError(403, 'Add Funds is switched off for this account');
    // A sub-seller's money goes to their seller, never to the shop.
    if (req.user.parent_id) throw new ApiError(403, 'Add funds through your seller');
    const input = z.object({ amount: money, method: z.enum(['upi','usdt']), reference: z.string().trim().min(1).max(100) }).strict().parse(req.body);
    const amount = toCents(input.amount); if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    // One payment is credited once: a reference already used (also by an automatic UPI payment) is refused.
    const row = await transaction(pool, async client => {
      await refuseUsed(client, input.reference, ['pending', 'approved']);
      return one(await client.query(`INSERT INTO deposits(id,user_id,amount_cents,reference,method) VALUES ($1,$2,$3,$4,$5)
      RETURNING id,amount_cents,reference,method,status,created_at`, [randomUUID(), req.user.id, amount, input.reference, input.method]));
    });
    res.status(201).json(row);
  });
  // A seller creates a sub-seller; the starting balance set by the admin moves from the seller's wallet.
  router.post('/sub-sellers', async (req, res) => {
    if (!req.user.can_sub_sellers || req.user.parent_id) throw new ApiError(403, 'Sub-Sellers is switched off for this account');
    const input = z.object({ username: usernameSchema, password: passwordSchema }).strict().parse(req.body);
    const start = subStartCents(req.settings); const id = randomUUID();
    await transaction(pool, async client => {
      const parent = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.user.id]));
      const count = await client.query('SELECT count(*) AS total FROM users WHERE parent_id=$1', [parent.id]);
      if (Number(count.rows[0].total) >= MAX_SUB_SELLERS) throw new ApiError(409, `You can have at most ${MAX_SUB_SELLERS} sub-sellers`);
      const after = balanceAfter(parent.balance_cents, start, 'debit');
      // A new sub-seller gets balance only from their seller until the seller opens API or Add Funds for them.
      await client.query('INSERT INTO users(id,username,name,password_hash,balance_cents,parent_id,api_enabled,can_add_funds,can_sub_sellers,locked_start_cents) VALUES ($1,$2,$3,$4,$5,$6,false,false,false,$5)', [id, input.username, input.username, hashPassword(input.password), start, parent.id]);
      if (start > 0) {
        await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [parent.id, after]);
        await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), parent.id, -start, after, `Sub-seller start: ${input.username}`]);
        await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), id, start, start, 'Starting balance']);
      }
    });
    res.status(201).json({ id, username: input.username, balance_cents: String(start) });
  });
  return router;
}
