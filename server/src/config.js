import { z } from 'zod';

export function loadConfig(env = process.env) {
  const schema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z.string().url().refine(v => /^postgres(ql)?:\/\//.test(v)),
    DATABASE_SSL: z.enum(['disable', 'verify-full']).default('disable'),
    DATABASE_CA: z.string().optional(),
    DATABASE_SCHEMA: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).optional(),
    ADMIN_LOGIN_PASSWORD: z.string().min(12).max(256),
    ALLOWED_ORIGINS: z.string().min(1),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('none'),
    // Optional; the same value is set on the website. See visitorAddress in guard.js.
    WEBSITE_KEY: z.string().min(32).max(256).optional().or(z.literal('').transform(() => undefined)),
    // 'true' only where the hosting itself sets X-Real-IP on every request (Railway's public address does), never on a server reached directly.
    TRUST_REAL_IP: z.enum(['true', 'false']).default('false'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  });
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Never include input values (especially connection strings/passwords).
    throw new Error(`Invalid server variables: ${[...new Set(parsed.error.issues.map(i => i.path[0]))].join(', ')}`);
  }
  const v = parsed.data;
  const origins = v.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
  for (const origin of origins) {
    if (origin === '*') continue;
    const url = new URL(origin);
    if (origin.includes('*') || url.origin !== origin || !['http:', 'https:'].includes(url.protocol) ||
      (v.NODE_ENV === 'production' && url.protocol !== 'https:')) {
      throw new Error('ALLOWED_ORIGINS must contain exact HTTPS origins in production');
    }
  }
  if (!origins.length) throw new Error('ALLOWED_ORIGINS is required');
  // pg connection-string SSL options otherwise override the explicit verified TLS configuration.
  const connection = new URL(v.DATABASE_URL);
  for (const key of ['sslmode','sslcert','sslkey','sslrootcert','uselibpqcompat','useLibpqCompat']) connection.searchParams.delete(key);
  return { port: v.PORT, production: v.NODE_ENV === 'production', databaseUrl: connection.toString(), schema: v.DATABASE_SCHEMA,
    ssl: v.DATABASE_SSL === 'verify-full' ? { rejectUnauthorized: true, ...(v.DATABASE_CA ? { ca: v.DATABASE_CA } : {}) } : false,
    adminPassword: v.ADMIN_LOGIN_PASSWORD, origins, sameSite: v.COOKIE_SAME_SITE,
    trustProxyHops: v.TRUST_PROXY_HOPS, trustRealIp: v.TRUST_REAL_IP === 'true', ...(v.WEBSITE_KEY ? { websiteKey: v.WEBSITE_KEY } : {}) };
}