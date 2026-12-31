// Flood protection held in memory, in front of the PostgreSQL limits (hitLimit in auth.js). Under an attack the database is the first
// thing to fall over, so a request that will be refused anyway must be refused without asking it. Everything here is per process and
// is lost on a restart; the PostgreSQL limits stay the real ones. A caller who proved who they are is never slowed down by it.
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { ApiError } from './errors.js';

const MINUTE = 60000;
export const GUARD = {
  anonymousPerMinute: 1200,   // requests a minute from one address that carry no sign-in or API key seen to be good before
  failedPerMinute: 300,       // wrong sign-ins / API keys / bot secrets a minute from one address before unknown ones are not looked up
  atOnce: 500,                // unknown requests being worked on at the same time, all addresses together
  payHooksPerMinute: 600,     // "a payment arrived" calls; one that is skipped is found by the ordinary payment check seconds later
  payPagesPerMinute: 600,
  knownMs: 60 * MINUTE, maxKnown: 20000, maxCounters: 50000,
};
const digest = value => createHash('sha256').update(String(value)).digest('hex');
const tooMany = (res, retryAfter) => { res.set('Retry-After', String(retryAfter)); return new ApiError(429, 'Too many requests; try again later'); };

export function createGuard({ limits = {}, now = Date.now } = {}) {
  const max = { ...GUARD, ...limits };
  const counters = new Map();   // name:key -> { n, until }
  const known = new Map();      // digest of a credential that was good -> until when it is remembered
  let working = 0;
  const live = key => { const c = counters.get(key); if (c && c.until > now()) return c; counters.delete(key); return null; };
  /** Counts one more and says whether that is too many. A full table is emptied: memory must never be what the attack uses up. */
  function hit(name, key, limit, windowMs = MINUTE) {
    const at = `${name}:${key}`;
    let c = live(at);
    if (!c) { if (counters.size >= max.maxCounters) counters.clear(); c = { n: 0, until: now() + windowMs }; counters.set(at, c); }
    c.n += 1;
    return { limited: c.n > limit, retryAfter: Math.max(1, Math.ceil((c.until - now()) / 1000)) };
  }
  const guard = {
    hit,
    /** This credential was checked in the database and is good. */
    remember(credential) {
      const at = digest(credential);
      known.delete(at);
      if (known.size >= max.maxKnown) known.delete(known.keys().next().value);
      known.set(at, now() + max.knownMs);
    },
    knows(credential) { const until = known.get(digest(credential)); return until !== undefined && until > now(); },
    /** Before looking a credential up: refuses an unknown one from an address that sent too many wrong ones this minute. */
    beforeLookUp(req, res, credential) {
      const c = live(`failed:${addressOf(req)}`);
      if (c && c.n >= max.failedPerMinute && !guard.knows(credential)) throw tooMany(res, Math.max(1, Math.ceil((c.until - now()) / 1000)));
    },
    failed(req) { hit('failed', addressOf(req), max.failedPerMinute); },
    /** First thing every request meets. Telegram, the gateways and the health checks have their own guards. */
    door(req, res, next) {
      if (/^\/(health|api\/telegram|api\/webhooks)(\/|$)/i.test(req.path)) return next();
      const bearer = /^Bearer (\S{1,200})$/.exec(req.get('Authorization') ?? '')?.[1];
      if (bearer && guard.knows(bearer)) return next();
      const seen = hit('door', addressOf(req), max.anonymousPerMinute);
      if (seen.limited) return next(tooMany(res, seen.retryAfter));
      if (working >= max.atOnce) { res.set('Retry-After', '5'); return next(new ApiError(503, 'The server is busy; try again in a moment')); }
      working += 1;
      res.once('close', () => { working -= 1; });
      next();
    },
    payHook: () => hit('pay-hook', 'all', max.payHooksPerMinute).limited,
    payPage(req, res, next) { const seen = hit('pay-page', addressOf(req), max.payPagesPerMinute); next(seen.limited ? tooMany(res, seen.retryAfter) : undefined); },
  };
  return guard;
}

/** The address limits are counted for: the visitor's own when the website vouches for it (visitorAddress), else the caller's. */
export const addressOf = req => req.visitorIp ?? req.callerIp ?? req.ip ?? 'unknown';
/**
 * The website signs people in and forwards their clicks, so without help every visitor looks like one address: the website's. When both
 * sides hold the same WEBSITE_KEY, the visitor's own address in X-Client-IP is used for the limits. Without the right key it is ignored.
 */
export function visitorAddress({ websiteKey, trustRealIp = false } = {}) {
  const want = websiteKey ? Buffer.from(digest(websiteKey)) : null;
  return (req, res, next) => {
    const real = trustRealIp ? req.get('X-Real-IP') : '';
    if (real && isIP(real)) req.callerIp = real;
    const given = req.get('X-Website-Key'), ip = req.get('X-Client-IP');
    if (want && given && ip && isIP(ip) && timingSafeEqual(Buffer.from(digest(given)), want)) req.visitorIp = ip;
    next();
  };
}
/** Many callers asking the same public question at the same moment share one database query. Nothing is kept after it is answered. */
export function shared(ask) {
  let asking = null;
  return () => (asking ??= Promise.resolve().then(ask).finally(() => { asking = null; }));
}
