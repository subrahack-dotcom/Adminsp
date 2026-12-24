import * as webpush from 'web-push';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { readSettings, writeSetting } from './settings.js';

// Browser push (owner's rule, 2026-12-21): every notification under the bell is also pushed to the browsers whose owner
// allowed it (Settings on the admin side, Account & Security for a shop user). The website's public/push-sw.js shows it.
// src/lib/push.ts mirrors the routes and the body sent here; change both together.
export const PUSH = { devicesMax: 20, bodyMax: 240, batch: 500 };
// The address a browser gives is called by this server, so only the real push services are accepted.
const SERVICES = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];
export const pushEndpoint = z.string().max(1000).refine(value => {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.port && SERVICES.some(host => host.test(url.hostname)); } catch { return false; }
}, 'This browser\'s notification service is not supported');
const key = z.string().regex(/^[A-Za-z0-9_-]+=*$/);
export const subscribeSchema = z.object({ endpoint: pushEndpoint, p256dh: key.max(200), auth: key.max(100) }).strict();
export const endpointSchema = z.object({ endpoint: pushEndpoint }).strict();

/** The server's own key pair for push, made once and kept in the database, so a redeploy keeps every browser subscribed. */
export async function vapidKeys(pool) {
  const saved = (await readSettings(pool, ['push_vapid'])).push_vapid;
  if (saved?.publicKey && saved?.privateKey) return saved;
  return transaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('push-vapid'))");
    const again = (await readSettings(client, ['push_vapid'])).push_vapid;
    if (again?.publicKey && again?.privateKey) return again;
    const made = webpush.generateVAPIDKeys();
    await writeSetting(client, 'push_vapid', made);
    return made;
  });
}
const subject = () => (/^https:\/\//.test(process.env.PUBLIC_URL ?? '') ? process.env.PUBLIC_URL : 'mailto:admin@adminshop.app');
const sendOne = (sub, payload, keys) => webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload,
  { TTL: 24 * 60 * 60, timeout: 10000, vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey } });
/** What the browser shows: the title, and the text cut to a few lines. */
export function pushPayload(notice, copyId) {
  const body = String(notice.body ?? '');
  return JSON.stringify({ title: notice.title || 'Notification', body: body.length > PUSH.bodyMax ? `${body.slice(0, PUSH.bodyMax - 1)}…` : body, tag: `notice-${copyId}` });
}

/**
 * Pushes every notification copy that was not pushed yet, once. A copy is claimed first, so two server copies never push
 * it twice and a failing push service never blocks the next ones. A browser that withdrew its permission is forgotten.
 */
export async function drainPush(pool, send = sendOne) {
  const copies = (await pool.query(`UPDATE user_notices SET pushed_at=now() WHERE id IN
    (SELECT id FROM user_notices WHERE pushed_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING id,notice_id,user_id,for_admin,read_at`, [PUSH.batch])).rows
    .filter(c => !c.read_at);   // already seen on the website: no need to ring
  if (!copies.length) return 0;
  // Switched off by the admin: the copies above stay marked, so turning it on again does not ring for old notifications.
  if ((await readSettings(pool, ['push_on'])).push_on === false) return 0;
  const subs = (await pool.query('SELECT id,user_id,for_admin,endpoint,p256dh,auth FROM push_subscriptions WHERE (for_admin AND $2) OR user_id = ANY($1::uuid[])',
    [copies.filter(c => c.user_id).map(c => c.user_id), copies.some(c => c.for_admin)])).rows;
  if (!subs.length) return 0;
  const notices = new Map((await pool.query('SELECT id,title,body FROM notices WHERE id = ANY($1::uuid[])', [[...new Set(copies.map(c => c.notice_id))]])).rows.map(n => [n.id, n]));
  const keys = await vapidKeys(pool);
  const jobs = [];
  for (const copy of copies) {
    const notice = notices.get(copy.notice_id);
    if (!notice) continue;
    for (const sub of subs) if (copy.for_admin ? sub.for_admin : sub.user_id === copy.user_id) jobs.push({ sub, payload: pushPayload(notice, copy.id) });
  }
  let sent = 0;
  const gone = new Set();
  for (let i = 0; i < jobs.length; i += 25) {
    await Promise.all(jobs.slice(i, i + 25).map(async job => {
      try { await send(job.sub, job.payload, keys); sent++; }
      catch (error) { if (error?.statusCode === 404 || error?.statusCode === 410) gone.add(job.sub.id); else console.warn(`push_failed ${error?.statusCode ?? error?.code ?? error?.message}`); }
    }));
  }
  if (gone.size) await pool.query('DELETE FROM push_subscriptions WHERE id = ANY($1::bigint[])', [[...gone]]);
  return sent;
}

/** The push routes of one bell (a shop user's, or the main admin's): `mine` is the SQL that matches the owner, `me` its value. */
export function pushRoutes(router, pool, { mine, me, admin }) {
  router.get('/push', async (req, res) => res.json({ key: (await vapidKeys(pool)).publicKey }));
  router.post('/push', async (req, res) => {
    const input = subscribeSchema.parse(req.body);
    await transaction(pool, async client => {
      // A browser has one address: signing in as someone else and allowing again moves it to them.
      await client.query(`INSERT INTO push_subscriptions(user_id,for_admin,endpoint,p256dh,auth) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,for_admin=EXCLUDED.for_admin,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth`,
        [admin ? null : me(req), admin, input.endpoint, input.p256dh, input.auth]);
      await client.query(`DELETE FROM push_subscriptions WHERE ${mine} AND id NOT IN (SELECT id FROM push_subscriptions WHERE ${mine} ORDER BY id DESC LIMIT ${PUSH.devicesMax})`, [me(req)]);
    });
    res.status(201).json({ ok: true });
  });
  router.post('/push/check', async (req, res) => {
    const { endpoint } = endpointSchema.parse(req.body);
    res.json({ on: (await pool.query(`SELECT 1 FROM push_subscriptions WHERE ${mine} AND endpoint=$2`, [me(req), endpoint])).rowCount > 0 });
  });
  router.post('/push/off', async (req, res) => {
    const { endpoint } = endpointSchema.parse(req.body);
    await pool.query(`DELETE FROM push_subscriptions WHERE ${mine} AND endpoint=$2`, [me(req), endpoint]);
    res.json({ ok: true });
  });
}
