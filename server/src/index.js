import dns from 'node:dns';
// Railway's network often has no working IPv6 route; trying IPv4 first stops "Telegram could not be reached" hiccups.
dns.setDefaultResultOrder('ipv4first');
import { loadConfig } from './config.js';
import { createPool, describeDbError } from './db/pool.js';
import { createApp } from './app.js';
import { createHttpServer } from './http-server.js';
import { migrate } from './db/migrate.js';
import { purgeReadNotices } from './notices.js';
import { autoLoadTick } from './auto-load.js';
import { announceShop } from './shop-news.js';
import { drainPush } from './push.js';
import { checkOpenPayments } from './payments.js';
import { checkOpenSubDeposits } from './sub-funds.js';

let pool;
try {
  const config = loadConfig();
  pool = createPool(config);
  await pool.query('SELECT 1');
  // Applying pending migrations here keeps deploys working even when the pre-deploy step is not configured.
  await migrate(pool);
  const app = createApp({ pool, config });
  const server = createHttpServer(app).listen(config.port, '0.0.0.0', () => console.log(`Admin Shops API listening on port ${config.port}`));
  // Bounded cleanup; no application data is held in memory.
  const cleanup = setInterval(() => {
    pool.query('DELETE FROM rate_limit_buckets WHERE bucket_key IN (SELECT bucket_key FROM rate_limit_buckets WHERE expires_at<now() LIMIT 5000)').catch(error => console.error(`Rate limit cleanup failed (${describeDbError(error)})`));
    pool.query('DELETE FROM admin_sessions WHERE token_hash IN (SELECT token_hash FROM admin_sessions WHERE expires_at<now() LIMIT 5000)').catch(error => console.error(`Session cleanup failed (${describeDbError(error)})`));
    // Owner's rule: a notification is removed two days after its user read it.
    purgeReadNotices(pool).catch(error => console.error(`Notification cleanup failed (${describeDbError(error)})`));
  }, 15*60*1000);
  cleanup.unref();
  // Hosted bots: bring them online now, then keep checking for new, restarted and expired bots.
  const bots = app.locals.botRuntime;
  // A sweep that hangs (a stuck network call) must not stop every later sweep, or bots stay offline until a restart.
  let sweeping = 0;
  const sweepBots = async () => {
    if (sweeping && Date.now() - sweeping < 120000) return;
    const mine = sweeping = Date.now();
    try { await bots.sweep({ waitBroadcasts: false }); } catch (error) { console.error(`Bot check failed (${describeDbError(error)})`); } finally { if (sweeping === mine) sweeping = 0; }
  };
  if (!bots.enabled) console.error('Hosted bots cannot start: set PUBLIC_URL to this server\'s https address');
  void sweepBots();
  const botTimer = setInterval(sweepBots, 20000);
  botTimer.unref();
  // A broadcast starts within a few seconds of being queued and runs beside everything else; one already going out is left alone.
  const broadcastTimer = setInterval(() => { if (bots.enabled) bots.broadcasts().catch(error => console.error(`Broadcast check failed (${describeDbError(error)})`)); }, 3000);
  broadcastTimer.unref();
  // Waiting QR payments are checked every second, so a customer gets the key right after paying. Only the checks are waited for:
  // a key that takes long to arrive never delays the next round.
  let paying = 0;
  const checkPayments = async () => {
    if (!bots.enabled || (paying && Date.now() - paying < 60000)) return;
    const mine = paying = Date.now();
    try { await bots.paymentChecks(); } catch (error) { console.error(`Payment check failed (${describeDbError(error)})`); } finally { if (paying === mine) paying = 0; }
  };
  const payTimer = setInterval(checkPayments, 1000);
  payTimer.unref();
  // Website Add Funds (the shop's own and a sub-seller's): unpaid orders are asked about here too, so a payment is found
  // even when the user closed the pay screen, reloaded or cancelled after paying.
  let webPaying = 0;
  const checkWebPayments = async () => {
    if (webPaying && Date.now() - webPaying < 60000) return;
    const mine = webPaying = Date.now();
    try { await Promise.all([checkOpenPayments(pool), checkOpenSubDeposits(pool)]); }
    catch (error) { console.error(`Website payment check failed (${describeDbError(error)})`); } finally { if (webPaying === mine) webPaying = 0; }
  };
  const webPayTimer = setInterval(checkWebPayments, 2000);
  webPayTimer.unref();
  // Automatic Load: asked every minute, done once every 15 minutes (the time of the last round is kept in the database,
  // so a restart neither skips nor repeats one).
  let loading = 0;
  const autoLoad = async () => {
    if (loading && Date.now() - loading < 20 * 60000) return;
    const mine = loading = Date.now();
    try { const note = await autoLoadTick(pool); if (note) console.log(`Automatic load: ${note}`); }
    catch (error) { console.error(`Automatic load failed (${describeDbError(error)})`); } finally { if (loading === mine) loading = 0; }
  };
  const loadTimer = setInterval(autoLoad, 60000);
  loadTimer.unref();
  // Shop news: once a minute every user is told about the prices that moved for them and the products that are new.
  let telling = 0;
  const shopNews = async () => {
    if (telling && Date.now() - telling < 10 * 60000) return;
    const mine = telling = Date.now();
    try { const r = await announceShop(pool); if (r.moved || r.fresh) console.log(`Shop news: ${r.moved} price move(s), ${r.fresh} new product(s) told`); }
    catch (error) { console.error(`Shop news failed (${describeDbError(error)})`); } finally { if (telling === mine) telling = 0; }
  };
  const newsTimer = setInterval(shopNews, 60000);
  newsTimer.unref();
  // Browser push: every new notification is pushed within a few seconds to the browsers that allowed it.
  let pushing = 0;
  const push = async () => {
    if (pushing && Date.now() - pushing < 5 * 60000) return;
    const mine = pushing = Date.now();
    try { await drainPush(pool); } catch (error) { console.error(`Push failed (${describeDbError(error)})`); } finally { if (pushing === mine) pushing = 0; }
  };
  const pushTimer = setInterval(push, 10000);
  pushTimer.unref();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return; stopping = true; clearInterval(cleanup); clearInterval(botTimer); clearInterval(broadcastTimer); clearInterval(payTimer); clearInterval(webPayTimer); clearInterval(loadTimer); clearInterval(newsTimer); clearInterval(pushTimer);
    const timeout = setTimeout(() => process.exit(1), 10000); timeout.unref();
    server.close(async () => { await pool.end(); clearTimeout(timeout); process.exit(0); });
  };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
} catch (error) {
  console.error(error.message.startsWith('Invalid server variables') || error.message.startsWith('ALLOWED_ORIGINS') || error.message.startsWith('Applied migration changed') ? error.message : `Server startup failed; check PostgreSQL connectivity (${describeDbError(error)})`);
  await pool?.end(); process.exitCode = 1;
}