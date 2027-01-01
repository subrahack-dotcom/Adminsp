import express from 'express';
import { SERVER_VERSION } from './version.js';
import { payPage } from './pay-page.js';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { createAuth, databaseRateLimit } from './auth.js';
import { ApiError, errorHandler } from './errors.js';
import { readSettings } from './settings.js';
import { describeDbError } from './db/pool.js';
import { usersRouter } from './routes/users.js';
import { productsRouter, stockRouter } from './routes/products.js';
import { marginsRouter } from './margins.js';
import { depositsRouter } from './routes/deposits.js';
import { keysRouter, apiMonitorRouter } from './routes/keys.js';
import { salesRouter } from './routes/sales.js';
import { logsRouter } from './routes/logs.js';
import { adminHostedBotsRouter } from './routes/hosting.js';
import { botCreditCodesRouter } from './bot-credit.js';
import { hostingPlansRouter, managersRouter, settingsRouter, sourcesRouter } from './routes/manage.js';
import { resellerRouter } from './routes/reseller.js';
import { portalRouter } from './routes/portal.js';
import { paymentWebhook } from './payments.js';
import { adminOrdersRouter } from './routes/orders.js';
import { adminComplaintsRouter, guestComplaintsRouter } from './complaints.js';
import { adminNoticesRouter, noticesRouter } from './notices.js';
import { createBotRuntime } from './bot/runtime.js';
import { createGuard, shared, visitorAddress } from './guard.js';
import { dbCopyRouter } from './db-copy.js';

export { SERVER_VERSION };
export function createApp({ pool, config, fetcher = fetch, env = process.env, readOld, guard = createGuard() }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);
  app.use((req, res, next) => { req.requestId = randomUUID(); res.set('X-Request-Id',req.requestId); next(); });
  app.use(helmet());
  // Floods are refused here, before a body is read or the database is asked.
  app.use(visitorAddress(config), guard.door);
  // Long lists (products, orders, users) travel several times smaller; tiny answers are left as they are.
  app.use(compression({ threshold: 1024 }));
  app.use(cors((req, callback) => {
    const origin = req.get('Origin');
    const trusted = !origin || config.origins.includes(origin);
    const wildcard = config.origins.includes('*');
    if (!trusted && !wildcard) return callback(new ApiError(403, 'Untrusted request origin'));
    // Wildcard access is for explicit bearer tokens, never ambient browser cookies.
    callback(null, { origin: trusted ? true : '*', credentials: trusted,
      methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
      allowedHeaders: ['Content-Type','Authorization','X-Session-Mode'] });
  }));
  app.post('/api/webhooks/famgateway', ...paymentWebhook(pool, env));
  const bots = createBotRuntime({ pool, fetcher, env, guard });
  app.locals.botRuntime = bots;
  // A bot's payment gateway says "this payment arrived": the bot then asks the gateway itself (nothing in the call is trusted or read,
  // so it sits before the JSON parser and takes any body).
  app.post('/api/webhooks/bot-pay/:id', (req, res, next) => bots.payHook(req, res).catch(next));
  const auth = createAuth(pool, config, guard);
  const { allow } = auth;
  app.use(cookieParser());
  // The one request that carries a file: an old bot's backup, read by the main admin only. Who is asking is checked before the file is
  // read, so a stranger cannot make this server take in 12 MB again and again.
  app.use(/^\/api\/admin\/hosted-bots\/[0-9a-f-]{36}\/import-file$/, auth.authenticate, allow(), express.json({ limit: '12mb', strict: true }));
  // The picture above a bot's purchase message (at most 700 KB, MAX_IMAGE_BYTES): the same, for any signed-in shop user.
  app.use(/^\/api\/me\/hosting\/bots\/[0-9a-f-]{36}\/ctl\/notify\/image$/, auth.authenticate, express.json({ limit: '1mb', strict: true }));
  app.use(express.json({ limit: '64kb', strict: true }));
  // version changes with every server release so a redeploy can be confirmed from outside; commit comes from Railway when it builds from GitHub.
  app.get('/health', (req, res) => res.json({ ok: true, version: SERVER_VERSION, commit: String(env.RAILWAY_GIT_COMMIT_SHA ?? '').slice(0, 7),
    // Where Railway runs this server (not a secret): the closer to Telegram (Europe), the faster every bot answers.
    region: String(env.RAILWAY_REPLICA_REGION ?? '').slice(0, 40) }));
  // Hosted Telegram bots: Telegram calls this address for each bot; the handler checks that bot's own secret.
  app.post('/api/telegram/:botId', bots.webhook);
  // The "Pay by link" button under a bot's payment QR.
  app.get('/pay/:id', guard.payPage, (req, res, next) => payPage(pool)(req, res).catch(next));
  const ready = shared(() => pool.query('SELECT name FROM schema_migrations WHERE name=$1', ['002_shop.sql']));
  app.get('/health/ready', async (req, res) => {
    try {
      await ready().then(r => { if (!r.rows[0]) throw new Error('Not migrated'); });
      res.json({ ok: true });
    } catch (error) { console.error(`readiness_failed ${describeDbError(error)}`); res.status(503).json({ ok: false }); }
  });
  app.use('/api', (req,res,next) => { res.set('Cache-Control','private, no-store'); next(); });
  app.use('/api/auth/login', databaseRateLimit(pool,'login',300,15*60*1000,{ visitorMax: 40 }));
  app.use('/api/auth', auth.router);
  // Complaint chat for someone who is not signed in. Every read and message needs that ticket's own secret; starting one is limited.
  app.use('/api/public/complaints/start', databaseRateLimit(pool,'complaint_start',30,60*60*1000,{ visitorMax: 6 }));
  app.use('/api/public/complaints', databaseRateLimit(pool,'complaint',600,60000,{ visitorMax: 120 }), guestComplaintsRouter(pool));
  // A call without a well-formed key is refused before the limit is counted, which costs a database write.
  app.use('/api/v1', (req, res, next) => { if (!/^(Bearer )?ask_[a-f0-9]{64}$/.test(req.get('Authorization') ?? '')) throw new ApiError(401, 'Valid API key required'); next(); },
    databaseRateLimit(pool,'catalog',600,60000), resellerRouter(pool, { fetcher, guard }));
  // Signed-in callers are counted each by themselves: they all come through the website's address, and one must not use up another's share.
  const account = { subject: req => (req.admin.role === 'user' ? `user:${req.admin.id}` : req.admin.username) };
  // Shop users are locked out completely while maintenance is on.
  app.use('/api/me', auth.authenticate, async (req, res, next) => {
    const st = await readSettings(pool, ['maintenance_on', 'maintenance_message']);
    if (st.maintenance_on) throw new ApiError(503, st.maintenance_message || 'The shop is under maintenance');
    next();
  }, databaseRateLimit(pool,'portal',600,60000,account), portalRouter(pool, { fetcher, env }));
  app.use('/api/admin', auth.authenticate, async (req, res, next) => {
    if (!['admin','manager'].includes(req.admin.role)) throw new ApiError(403, 'Admin account required');
    // Managers are locked out during maintenance too; only the main admin keeps working.
    if (req.admin.role === 'manager') {
      const st = await readSettings(pool, ['maintenance_on', 'maintenance_message']);
      if (st.maintenance_on) throw new ApiError(503, st.maintenance_message || 'The shop is under maintenance');
    }
    next();
  }, databaseRateLimit(pool,'admin',600,60000,account));
  app.use('/api/admin/account', auth.account);
  app.use('/api/admin/orders', allow(), adminOrdersRouter(pool, fetcher));
  app.use('/api/admin/users', allow('users'), usersRouter(pool, allow));
  // Supplier prices and margins: the main admin only.
  app.use('/api/admin/margins', allow(), marginsRouter(pool));
  app.use('/api/admin/products', allow('products'), productsRouter(pool));
  app.use('/api/admin/stock', allow('products'), stockRouter(pool));
  app.use('/api/admin/deposits', allow('deposits'), depositsRouter(pool));
  app.use('/api/admin/sales', allow('sales'), salesRouter(pool));
  app.use('/api/admin/keys', allow('api'), keysRouter(pool));
  app.use('/api/admin/api-monitor', allow('api'), apiMonitorRouter(pool));
  app.use('/api/admin/logs', allow('logs'), logsRouter(pool));
  app.use('/api/admin/settings', allow('settings'), settingsRouter(pool));
  app.use('/api/admin/hosting-plans', allow('settings'), hostingPlansRouter(pool));
  app.use('/api/admin/hosted-bots', allow('settings'), adminHostedBotsRouter(pool, { fetcher, ...(readOld ? { readOld } : {}) }));
  app.use('/api/admin/bot-credit-codes', allow('balances'), botCreditCodesRouter(pool));
  // Complaints are written to the main admin only; managers cannot read them.
  app.use('/api/admin/complaints', allow(), adminComplaintsRouter(pool));
  // Notifications to shop users are sent by the main admin only.
  app.use('/api/admin/notifications', allow(), adminNoticesRouter(pool));
  // The main admin's own bell: what the automatic Load found (price changes at the suppliers).
  app.use('/api/admin/inbox', allow(), noticesRouter(pool, { admin: true }));
  app.use('/api/admin/managers', allow(), managersRouter(pool));
  app.use('/api/admin/sources', allow(), sourcesRouter(pool, process.env, fetcher));
  app.use('/api/admin/db-copy', allow(), dbCopyRouter(pool, config));
  // Profit of one sale = what the buyer paid - the bonus paid to their seller - what the supplier charged (kept with the sale; an older sale uses the plan's cost of today; own stock costs nothing).
  const PROFIT = "COALESCE(sum(s.price_cents-s.bonus_cents-COALESCE(s.cost_cents,CASE WHEN p.source='stock' THEN 0 ELSE pl.cost_cents END,0)),0)";
  const PLAN = 'LEFT JOIN product_plans pl ON pl.id=s.plan_id LEFT JOIN products p ON p.id=pl.product_id';
  app.get('/api/admin/dashboard', allow('dashboard'), async (req, res) => {
    const row = (await pool.query(`SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM products) AS products,
      (SELECT COALESCE(sum(price_cents),0) FROM key_sales WHERE created_at>=date_trunc('day',now())) AS sales_cents,
      (SELECT count(*) FROM key_sales WHERE created_at>=date_trunc('day',now())) AS sales,
      (SELECT ${PROFIT} FROM key_sales s ${PLAN} WHERE s.created_at>=date_trunc('day',now())) AS key_profit,
      (SELECT ${PROFIT} FROM purchase_orders s ${PLAN} WHERE s.guild_id IS NOT NULL AND s.status='completed' AND s.updated_at>=date_trunc('day',now())) AS glory_profit,
      (SELECT ${PROFIT} FROM key_sales s ${PLAN}) AS key_profit_all,
      (SELECT ${PROFIT} FROM purchase_orders s ${PLAN} WHERE s.guild_id IS NOT NULL AND s.status='completed') AS glory_profit_all,
      (SELECT COALESCE(sum(amount_cents),0) FROM deposits WHERE status='approved' AND reviewed_at>=date_trunc('day',now())) AS deposit_cents,
      (SELECT count(*) FROM deposits WHERE status='pending') AS pending,
      (SELECT count(*) FROM api_usage WHERE day=current_date) AS active,
      (SELECT count(*) FROM stock_keys WHERE sale_id IS NULL) AS stock`)).rows[0];
    res.json({ totalUsers: Number(row.users), totalProducts: Number(row.products), salesTodayCents: String(row.sales_cents), salesToday: Number(row.sales),
      depositedTodayCents: String(row.deposit_cents), pendingDeposits: Number(row.pending), activeToday: Number(row.active), stockLeft: Number(row.stock),
      // The supplier's cost is the main admin's alone, so a manager never sees the profit. Glory orders deliver no key, so they are added from the orders.
      ...(req.admin.role === 'admin' ? { profitTodayCents: String(Number(row.key_profit) + Number(row.glory_profit)), profitCents: String(Number(row.key_profit_all) + Number(row.glory_profit_all)) } : {}) });
  });
  app.use((req,res) => res.status(404).json({ error: 'Endpoint not found' }));
  app.use(errorHandler);
  return app;
}