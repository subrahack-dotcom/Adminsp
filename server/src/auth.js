import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from './errors.js';
import { transaction } from './db/pool.js';
import { audit, passwordSchema } from './validation.js';
import { addressOf, createGuard, shared } from './guard.js';
import { hashPassword, newTotpSecret, totpUri, verifyPassword, verifyTotp } from './security.js';
import { readSettings, writeSetting } from './settings.js';

const COOKIE = 'adminshops_admin';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
// Secure Access: the admin's one-time ticket lives a minute; the session it opens lasts an hour and is never shown to the user.
export const ACCESS_TOKEN_MS = 60 * 1000;
export const ACCESS_SESSION_MS = 60 * 60 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000;
const clip = (value, max) => { const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''; return text || null; };
/** Where a sign-in came from, for the user's "Logged-in devices" list. The website signs in server-to-server, so it passes the
 *  visitor's own browser, address and place in X-Client-* headers; a direct caller is described by its own request. */
export function deviceOf(req, bearerMode) {
  const own = name => (bearerMode ? req.get(name) : undefined);
  return { userAgent: clip(own('X-Client-UA') ?? req.get('User-Agent'), 400), ip: clip(own('X-Client-IP') ?? req.ip, 100),
    city: clip(own('X-Client-City'), 100), country: clip(own('X-Client-Country'), 100) };
}
export const PERMISSIONS = ['dashboard','users','balances','products','sales','deposits','settings','logs','api'];
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const credentialDigest = password => scryptSync(password, 'adminshops-shared-admin-v1', 32);

export function createAuth(pool, config, guard = createGuard()) {
  const envDigest = credentialDigest(config.adminPassword);
  const cookieOptions = { httpOnly: true, secure: config.production, sameSite: config.production ? config.sameSite : 'lax', path: '/' };

  // The main admin's password comes from the server variable until it is changed in Account & Security.
  async function loadActor(db, username) {
    const name = String(username).trim().toLowerCase();
    if (name === 'admin') {
      const s = await readSettings(db, ['admin_password_hash', 'admin_totp']);
      return { username: 'admin', role: 'admin', permissions: PERMISSIONS, passwordHash: s.admin_password_hash,
        version: tokenHash(s.admin_password_hash ?? envDigest.toString('hex')), totp: s.admin_totp ?? null };
    }
    const row = (await db.query('SELECT * FROM managers WHERE username=$1', [name])).rows[0];
    if (!row || row.disabled) return null;
    const permissions = typeof row.permissions === 'string' ? JSON.parse(row.permissions) : row.permissions;
    return { username: row.username, role: 'manager', id: row.id, permissions, passwordHash: row.password_hash,
      version: tokenHash(row.password_hash), totp: row.totp_secret ? { secret: row.totp_secret, enabled: row.totp_enabled } : null };
  }
  const userActor = row => row && !row.disabled && row.status !== 'banned' ? { username: row.username, role: 'user', id: row.id, permissions: [],
    passwordHash: row.password_hash, version: tokenHash(row.password_hash ?? ''), totp: row.totp_secret ? { secret: row.totp_secret, enabled: row.totp_enabled } : null } : null;
  // Usernames identify the login; persisted user sessions use the immutable database id instead.
  async function loadLoginActor(db, username) {
    const staff = await loadActor(db, username);
    if (staff) return staff;
    const name = String(username).trim().toLowerCase();
    const row = (await db.query("SELECT * FROM users WHERE lower(username)=$1 AND status='active'", [name])).rows[0];
    return userActor(row);
  }
  async function loadSessionActor(db, actor) {
    if (!actor.startsWith('user:')) return loadActor(db, actor);
    const row = (await db.query("SELECT * FROM users WHERE id=$1 AND status='active'", [actor.slice(5)])).rows[0];
    return userActor(row);
  }
  const passwordMatches = (actor, password) => actor.passwordHash ? verifyPassword(password, actor.passwordHash)
    : actor.role === 'admin' ? timingSafeEqual(credentialDigest(password), envDigest) : false;
  async function saveTotp(db, actor, value) {
    if (actor.role === 'admin') await writeSetting(db, 'admin_totp', value ?? undefined);
    else await db.query('UPDATE managers SET totp_secret=$2,totp_enabled=$3 WHERE id=$1', [actor.id, value?.secret ?? null, Boolean(value?.enabled)]);
  }

  const authenticate = async (req, res, next) => {
    const header = req.get('Authorization');
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const token = bearer ?? req.cookies[COOKIE];
    if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new ApiError(401, 'Sign in required');
    guard.beforeLookUp(req, res, token);
    const session = (await pool.query('SELECT actor,credential_version,via_admin,last_seen_at FROM admin_sessions WHERE token_hash=$1 AND expires_at>now()', [tokenHash(token)])).rows[0];
    const actor = session && await loadSessionActor(pool, session.actor);
    if (!actor || actor.version !== session.credential_version) { guard.failed(req); throw new ApiError(401, 'Sign in required'); }
    guard.remember(token);
    req.admin = { ...actor, tokenHash: tokenHash(token), bearer: Boolean(bearer), viaAdmin: Boolean(session.via_admin) };
    // "Last active" in the devices list: written at most once every few minutes per session.
    if (!session.last_seen_at || Date.now() - new Date(session.last_seen_at).getTime() > SEEN_EVERY_MS) {
      await pool.query('UPDATE admin_sessions SET last_seen_at=now() WHERE token_hash=$1', [tokenHash(token)]);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !bearer && !config.origins.includes(req.get('Origin'))) {
      throw new ApiError(403, 'Untrusted request origin');
    }
    res.set('Cache-Control', 'private, no-store');
    next();
  };
  // Managers may use only the areas the admin ticked for them; shop users never reach admin routes.
  const allow = permission => (req, res, next) => {
    if (req.admin.role === 'admin' || (req.admin.role === 'manager' && permission && req.admin.permissions.includes(permission))) return next();
    throw new ApiError(403, 'You do not have access to this area');
  };

  const router = Router();
  // Public: the sign-in page shows the maintenance notice from this. Holds no private data.
  const readStatus = shared(() => readSettings(pool, ['maintenance_on', 'maintenance_message']));
  router.get('/status', async (req, res) => {
    const st = await readStatus();
    res.json({ maintenance: Boolean(st.maintenance_on), message: st.maintenance_message || '' });
  });
  router.post('/login', async (req, res) => {
    // Server-to-server callers ask for a bearer token and get no cookie, so no browser origin is involved.
    const bearerMode = req.get('X-Session-Mode') === 'bearer';
    if (!bearerMode && !config.origins.includes(req.get('Origin'))) throw new ApiError(403, 'Untrusted request origin');
    const { username, password, code, maintenance } = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(256), code: z.string().max(10).optional(), maintenance: z.boolean().optional() }).strict().parse(req.body);
    // During maintenance the normal sign-in is closed; only the main admin may enter, and only through the maintenance sign-in.
    const { maintenance_on: maintenanceOn, maintenance_message: maintenanceMessage } = await readSettings(pool, ['maintenance_on', 'maintenance_message']);
    if (maintenanceOn && !maintenance) throw new ApiError(503, maintenanceMessage || 'The shop is under maintenance');
    if (!maintenanceOn && maintenance) throw new ApiError(404, 'Maintenance sign-in is closed');
    // Guessing is limited per account, not only per address: the website's own servers share a few addresses.
    const who = username.trim().toLowerCase();
    const here = `${addressOf(req)}:${who}`;
    let blocked = await hitLimit(pool, 'login-ip-user', here, 10, 15 * 60 * 1000);
    if (!blocked.limited) {
      // Strangers guessing at one username must not lock its owner out: an address that signed in to it before keeps its own ten tries.
      const everybody = await hitLimit(pool, 'login-user', who, 60, 15 * 60 * 1000);
      if (everybody.limited && !(await signedInFrom(pool, here))) blocked = everybody;
    }
    if (blocked.limited) { res.set('Retry-After', String(blocked.retryAfter)); throw new ApiError(429, 'Too many requests; try again later'); }
    const actor = await loadLoginActor(pool, username);
    if (!actor) {
      // A banned user is told so, with the reason, but only after entering the right password: a stranger typing a username learns nothing.
      const banned = (await pool.query("SELECT password_hash,ban_reason FROM users WHERE lower(username)=$1 AND status='banned'", [who])).rows[0];
      if (banned?.password_hash && verifyPassword(password, banned.password_hash)) return res.status(403).json({ error: 'This account has been banned', banned: true, reason: banned.ban_reason ?? '' });
    }
    if (!actor || !passwordMatches(actor, password)) throw new ApiError(401, 'Incorrect username or password');
    if (maintenanceOn && actor.role !== 'admin') throw new ApiError(403, 'Only the admin can sign in during maintenance');
    if (actor.totp?.enabled) {
      if (!code) return res.json({ ok: false, twoFactorRequired: true });
      if (!verifyTotp(actor.totp.secret, code)) throw new ApiError(401, 'Incorrect authentication code');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_MS);
    req.admin = actor;
    const sessionActor = actor.role === 'user' ? `user:${actor.id}` : actor.username;
    await transaction(pool, async client => {
      await client.query('DELETE FROM admin_sessions WHERE expires_at <= now()');
      const old = req.cookies[COOKIE];
      if (typeof old === 'string') await client.query('DELETE FROM admin_sessions WHERE token_hash=$1', [tokenHash(old)]);
      const device = deviceOf(req, bearerMode);
      await client.query('INSERT INTO admin_sessions(token_hash,credential_version,expires_at,actor,user_agent,ip,city,country,last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())',
        [tokenHash(token), actor.version, expiresAt, sessionActor, device.userAgent, device.ip, device.city, device.country]);
      await rememberSignIn(client, here);
      if (actor.role === 'manager') await client.query('UPDATE managers SET last_login_at=now() WHERE id=$1', [actor.id]);
      await audit(client, req, actor.role === 'user' ? 'user_login' : 'admin_login', actor.role === 'user' ? 'user' : 'admin', actor.role === 'user' ? actor.id : actor.username);
    });
    if (!bearerMode) res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
    res.json({ ok: true, username: actor.username, role: actor.role, permissions: actor.permissions, expiresAt, ...(bearerMode ? { token } : {}) });
  });
  // Secure Access: swaps the main admin's one-time ticket (users.js POST /:id/secure-access) for a short session on that
  // user's dashboard. The ticket is deleted as it is read, so it works once. The session is marked via_admin: the user never
  // sees it among their devices, and their password, 2FA and other sessions are untouched. Server-to-server only.
  router.post('/access', async (req, res) => {
    if (req.get('X-Session-Mode') !== 'bearer') throw new ApiError(403, 'Untrusted request origin');
    const { token: ticket } = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    const tries = await hitLimit(pool, 'access', addressOf(req), 30, 15 * 60 * 1000);
    if (tries.limited) { res.set('Retry-After', String(tries.retryAfter)); throw new ApiError(429, 'Too many requests; try again later'); }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ACCESS_SESSION_MS);
    const actor = await transaction(pool, async client => {
      const used = (await client.query('DELETE FROM access_tokens WHERE token_hash=$1 AND expires_at>now() RETURNING user_id,created_by', [tokenHash(ticket)])).rows[0];
      if (!used) throw new ApiError(401, 'This access link has expired or was already used');
      const user = userActor((await client.query("SELECT * FROM users WHERE id=$1 AND status='active'", [used.user_id])).rows[0]);
      if (!user) throw new ApiError(409, 'This account cannot be opened');
      await client.query('INSERT INTO admin_sessions(token_hash,credential_version,expires_at,actor,via_admin,last_seen_at) VALUES ($1,$2,$3,$4,true,now())',
        [tokenHash(token), user.version, expiresAt, `user:${user.id}`]);
      req.admin = { username: used.created_by };
      await audit(client, req, 'secure_access_open', 'user', user.id, { username: user.username });
      return user;
    });
    res.json({ ok: true, username: actor.username, role: actor.role, expiresAt, token });
  });
  const identity = req => ({ username: req.admin.username, role: req.admin.role, permissions: req.admin.permissions, twoFactor: Boolean(req.admin.totp?.enabled) });
  router.get('/session', authenticate, (req, res) => res.json(identity(req)));
  router.post('/logout', authenticate, async (req, res) => {
    await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [req.admin.tokenHash]);
    res.clearCookie(COOKIE, cookieOptions);
    res.json({ ok: true });
  });

  // Each signed-in admin or manager manages only their own password and 2FA here.
  const account = Router();
  account.get('/', (req, res) => res.json(identity(req)));
  account.post('/password', async (req, res) => {
    const input = z.object({ current: z.string().min(1).max(256), next: passwordSchema.min(8) }).strict().parse(req.body);
    if (!passwordMatches(req.admin, input.current)) throw new ApiError(400, 'Current password is incorrect');
    const hash = hashPassword(input.next);
    await transaction(pool, async client => {
      if (req.admin.role === 'admin') await writeSetting(client, 'admin_password_hash', hash);
      else await client.query('UPDATE managers SET password_hash=$2 WHERE id=$1', [req.admin.id, hash]);
      // Other devices are signed out; this one stays signed in.
      await client.query('DELETE FROM admin_sessions WHERE actor=$1 AND token_hash<>$2', [req.admin.username, req.admin.tokenHash]);
      await client.query('UPDATE admin_sessions SET credential_version=$2 WHERE token_hash=$1', [req.admin.tokenHash, tokenHash(hash)]);
      await audit(client, req, 'password_change', 'admin', req.admin.username);
    });
    res.json({ ok: true });
  });
  account.post('/2fa/setup', async (req, res) => {
    if (req.admin.totp?.enabled) throw new ApiError(409, '2FA is already on');
    const secret = newTotpSecret();
    await saveTotp(pool, req.admin, { secret, enabled: false });
    res.json({ secret, uri: totpUri(secret, req.admin.username, 'Admin Shops') });
  });
  account.post('/2fa/enable', async (req, res) => {
    const { code } = z.object({ code: z.string().max(10) }).strict().parse(req.body);
    const pending = req.admin.totp;
    if (!pending || pending.enabled) throw new ApiError(409, 'Start 2FA setup first');
    if (!verifyTotp(pending.secret, code)) throw new ApiError(400, 'Incorrect authentication code');
    await transaction(pool, async client => { await saveTotp(client, req.admin, { secret: pending.secret, enabled: true }); await audit(client, req, 'twofa_on', 'admin', req.admin.username); });
    res.json({ ok: true });
  });
  account.post('/2fa/disable', async (req, res) => {
    const { password } = z.object({ password: z.string().min(1).max(256) }).strict().parse(req.body);
    if (!passwordMatches(req.admin, password)) throw new ApiError(400, 'Password is incorrect');
    await transaction(pool, async client => { await saveTotp(client, req.admin, null); await audit(client, req, 'twofa_off', 'admin', req.admin.username); });
    res.json({ ok: true });
  });
  return { router, account, authenticate, allow };
}

// Address + username pairs that signed in rightly in the last 30 days, kept as a hash beside the limits (and removed with them).
const signInKey = here => `signed-in:${tokenHash(here)}`;
const signedInFrom = async (db, here) => (await db.query('SELECT 1 FROM rate_limit_buckets WHERE bucket_key=$1 AND expires_at>now()', [signInKey(here)])).rowCount > 0;
const rememberSignIn = (db, here) => db.query(`INSERT INTO rate_limit_buckets(bucket_key,count,expires_at) VALUES ($1,1,now()+interval '30 days')
  ON CONFLICT(bucket_key) DO UPDATE SET expires_at=EXCLUDED.expires_at`, [signInKey(here)]);

// PostgreSQL-backed limits survive process restarts and work across replicas.
// Once a caller is over a limit, that is remembered until the window ends: a flood of refused calls no longer writes to the database.
const overLimit = new WeakMap();   // pool -> Map<bucket key, { max, until }>
export async function hitLimit(pool, namespace, subject, max, windowMs) {
  const now = Date.now();
  const bucket = Math.floor(now / windowMs);
  const expiresAt = new Date((bucket + 1) * windowMs);
  const key = `${namespace}:${bucket}:${tokenHash(subject)}`;
  if (!overLimit.has(pool)) overLimit.set(pool, new Map());
  const over = overLimit.get(pool), seen = over.get(key);
  const retryAfter = Math.ceil((expiresAt.getTime() - now) / 1000);
  // A limit the admin raised meanwhile is asked about again.
  if (seen && seen.max >= max) return { limited: true, retryAfter };
  const result = await pool.query(`INSERT INTO rate_limit_buckets(bucket_key,count,expires_at) VALUES ($1,1,$2)
    ON CONFLICT(bucket_key) DO UPDATE SET count=rate_limit_buckets.count+1 RETURNING count`, [key, expiresAt]);
  const limited = Number(result.rows[0].count) > max;
  if (limited) {
    if (over.size >= 10000) { for (const [k, v] of over) if (v.until <= now) over.delete(k); if (over.size >= 10000) over.clear(); }
    over.set(key, { max, until: expiresAt.getTime() });
  }
  return { limited, retryAfter };
}
/** `visitorMax`: the tighter limit for one visitor whose own address the website vouches for. `subject`: what is counted, the address if not given. */
export function databaseRateLimit(pool, namespace, max, windowMs, { visitorMax = max, subject = addressOf } = {}) {
  return async (req, res, next) => {
    const hit = await hitLimit(pool, namespace, subject(req), req.visitorIp ? visitorMax : max, windowMs);
    if (hit.limited) { res.set('Retry-After', String(hit.retryAfter)); throw new ApiError(429, 'Too many requests; try again later'); }
    next();
  };
}
