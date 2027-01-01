import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { saveUpstream } from '../src/upstream.js';
import { migrate } from '../src/db/migrate.js';

export const ORIGIN = 'https://admin.example.test';
export const PASSWORD = 'test-only-admin-password';
export const REAL = Boolean(process.env.TEST_DATABASE_URL);
const cleanups = [];

// API tests need a disposable real PostgreSQL (TEST_DATABASE_URL): each harness gets its own temporary schema.
async function realPool(config) {
  const schema = `adminshops_test_${randomUUID().replaceAll('-', '')}`;
  const bootstrap = new pg.Pool({ connectionString: config.databaseUrl, ssl: config.ssl, max: 1 });
  await bootstrap.query(`CREATE SCHEMA "${schema}"`);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, ssl: config.ssl, max: 5, options: `-c search_path=${schema}`, statement_timeout: 10000 });
  await migrate(pool);
  cleanups.push(async () => { await pool.end(); await bootstrap.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await bootstrap.end(); });
  return pool;
}
export async function closeAll() { for (const cleanup of cleanups.splice(0)) await cleanup(); }

export async function harness(options = {}) {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://unused:unused@localhost/test',
    DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'disable', ADMIN_LOGIN_PASSWORD: PASSWORD, ALLOWED_ORIGINS: ORIGIN });
  const pool = await realPool(config);
  const app = createApp({ pool, config, ...options });
  const api = request(app);
  const agent = request.agent(app);
  const login = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD }).expect(200);
  return { api, agent, pool, app, config, login };
}
export const write = (agent, method, path, input) => agent[method](path).set('Origin', ORIGIN).send(input);
export async function createUser(agent, name = 'seller_one', extra = {}) {
  return (await write(agent, 'post', '/api/admin/users', { username: name, password: 'seller-pass', ...extra }).expect(201)).body;
}
// A product with one plan sold from own stock, plus keys.
export async function createProduct(agent, { price = '5.00', resellerPrice = null, keys = ['KEY-1', 'KEY-2'], name = 'Test Product' } = {}) {
  const product = (await write(agent, 'post', '/api/admin/products', { name, plans: [{ label: '1 Day', price, resellerPrice }] }).expect(201)).body;
  if (keys.length) await write(agent, 'post', '/api/admin/stock', { planId: product.plans[0].id, keys }).expect(201);
  return product;
}
export async function apiToken(agent, userId) {
  return (await write(agent, 'post', '/api/admin/keys', { userId, name: 'Integration' }).expect(201)).body.token;
}

// A signed-in user's own Shop Collection API key, made the way they make it on the website.
export const ownKey = async as => (await as.post('/api/me/keys').expect(201)).body.token;

// Explicit real-API fixtures for new purchases; no production service is contacted.
export async function mapUpstream(pool, product) {
  await pool.query("UPDATE products SET source='upstream' WHERE id=$1",[product.id]);
  await pool.query("UPDATE product_plans SET source_plan_id='62' WHERE product_id=$1",[product.id]);
  await saveUpstream(pool,{url:'https://provider.example/api/v1',token:'test-provider-key'});
}
export function providerKeys(keys) {
  let index=0;
  return async()=>({ok:true,status:200,json:async()=>index<keys.length?{ok:true,data:{keys:[keys[index++]]}}:{ok:false,error:{message:'No delivery'}}});
}

// The default margin for every supplier product (margins.js). Percentages; 0 sells at the supplier's price.
export const pct = value => ({ kind: 'pct', value }), fixed = value => ({ kind: 'fixed', value });
export async function margins(agent, { user = pct(0), reseller = pct(0), pro = pct(0), ...bots } = {}) {
  return (await write(agent, 'put', '/api/admin/margins/default', { margins: { user, reseller, pro, ...bots } }).expect(200)).body;
}
