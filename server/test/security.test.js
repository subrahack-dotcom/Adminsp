import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hitLimit } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { createGuard, visitorAddress, addressOf } from '../src/guard.js';
import { TIMEOUTS, createHttpServer } from '../src/http-server.js';
import { apiToken, closeAll, createUser, harness, PASSWORD, REAL } from './helper.js';

after(closeAll);
const real = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const KEY = 'k'.repeat(40);
// A database stand-in that counts the questions it is asked and finds nothing.
function counting(limits, extra = {}) {
  const asked = [];
  const pool = { async query(sql) { asked.push(sql); return { rows: sql.includes('INSERT INTO rate_limit_buckets') ? [{ count: 1 }] : [] }; } };
  const config = loadConfig({ DATABASE_URL: 'postgres://test@localhost/test', ADMIN_LOGIN_PASSWORD: 'test-password-long-enough', ALLOWED_ORIGINS: '*', NODE_ENV: 'test', ...extra });
  return { asked, api: request(createApp({ pool, config, guard: createGuard({ limits }) })) };
}

nodeTest('a flood from one address is refused without asking the database', async () => {
  const { api, asked } = counting({ anonymousPerMinute: 3 });
  for (let i = 0; i < 3; i++) await api.get('/api/auth/status').expect(200);
  const before = asked.length;
  const refused = await api.get('/api/auth/status').expect(429);
  assert.ok(Number(refused.headers['retry-after']) > 0);
  assert.equal(asked.length, before);
  await api.get('/health').expect(200);   // Railway's health check is never refused
});
nodeTest('calls without a well-formed API key or bot secret never reach the database', async () => {
  const { api, asked } = counting();
  await api.get('/api/v1/catalog').expect(401);
  await api.get('/api/v1/catalog').set('Authorization', 'Bearer ask_wrong').expect(401);
  await api.post(`/api/telegram/${randomUUID()}`).send({}).expect(401);
  await api.post(`/api/telegram/${randomUUID()}`).set('X-Telegram-Bot-Api-Secret-Token', 'guess').send({}).expect(401);
  assert.deepEqual(asked, []);
});
nodeTest('after too many wrong sign-ins from one address, unknown ones are no longer looked up', async () => {
  const { api, asked } = counting({ failedPerMinute: 2 });
  const call = () => api.get('/api/me/overview').set('Authorization', `Bearer ${'a'.repeat(64)}`);
  await call().expect(401); await call().expect(401);
  const before = asked.length;
  await call().expect(429);
  assert.equal(asked.length, before);
});
nodeTest('payment calls anyone can send are answered but looked up only so often', async () => {
  const { api, asked } = counting({ payHooksPerMinute: 2 });
  for (let i = 0; i < 5; i++) await api.post(`/api/webhooks/bot-pay/${randomUUID()}`).expect(200, { ok: true });
  assert.equal(asked.length, 2);
});
nodeTest('a stranger cannot make the server read a 12 MB file', async () => {
  const { api } = counting();
  await api.post(`/api/admin/hosted-bots/${randomUUID()}/import-file`).set('Content-Type', 'application/json').send('{not json').expect(401);
});
nodeTest('a visitor address is believed only with the shared website key', async () => {
  const app = express();
  app.use(visitorAddress({ websiteKey: KEY })); app.get('/', (req, res) => res.json(addressOf(req)));
  const ask = headers => request(app).get('/').set(headers).then(r => r.body);
  const own = await ask({});
  assert.equal(await ask({ 'X-Website-Key': KEY, 'X-Client-IP': '203.0.113.7' }), '203.0.113.7');
  assert.equal(await ask({ 'X-Website-Key': 'x'.repeat(40), 'X-Client-IP': '203.0.113.7' }), own);
  assert.equal(await ask({ 'X-Client-IP': '203.0.113.7', 'X-Real-IP': '203.0.113.8' }), own);
  assert.equal(await ask({ 'X-Website-Key': KEY, 'X-Client-IP': 'not-an-address' }), own);
});
nodeTest('a caller over a database limit is refused from memory until the window ends', async () => {
  let writes = 0;
  const pool = { async query() { writes++; return { rows: [{ count: writes }] }; } };
  assert.equal((await hitLimit(pool, 't', 'a', 1, 3600000)).limited, false);
  assert.equal((await hitLimit(pool, 't', 'a', 1, 3600000)).limited, true);
  assert.equal((await hitLimit(pool, 't', 'a', 1, 3600000)).limited, true);
  assert.equal(writes, 2);
  await hitLimit(pool, 't', 'a', 5, 3600000);   // the admin raised it: asked again
  assert.equal(writes, 3);
});
nodeTest('a connection that never finishes its headers is closed', async () => {
  const app = express();
  const server = createHttpServer(app).listen(0, '127.0.0.1');
  assert.equal(server.headersTimeout, TIMEOUTS.headersTimeout);
  server.headersTimeout = 300; server.requestTimeout = 300;
  await new Promise(done => server.once('listening', done));
  const started = Date.now();
  const said = await new Promise(done => { let text = ''; const s = net.connect(server.address().port, '127.0.0.1', () => s.write('GET / HTTP/1.1\r\nHost: x\r\n')); s.on('data', d => { text += d; }); s.on('close', () => done(text)); });
  assert.match(said, /408/); assert.ok(Date.now() - started < 12000);
  server.close();
});

real('a signed-in user and a working API key pass during a flood that stops strangers', async () => {
  const h = await harness({ guard: createGuard({ limits: { anonymousPerMinute: 8, failedPerMinute: 2 } }) });
  const user = await createUser(h.agent, 'calm_user');
  const key = await apiToken(h.agent, user.id);
  const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'calm_user', password: 'seller-pass' }).expect(200)).body.token;
  const mine = () => h.api.get('/api/me/overview').set('Authorization', `Bearer ${token}`);
  const shop = () => h.api.get('/api/v1/balance').set('Authorization', `Bearer ${key}`);
  await mine().expect(200); await shop().expect(200);
  for (let i = 0; i < 10; i++) await h.api.get('/api/me/overview').set('Authorization', `Bearer ${'b'.repeat(64)}`);
  await h.api.get('/api/auth/status').expect(429);
  await mine().expect(200); await shop().expect(200);
});
real('one signed-in user using up their share does not stop another', async () => {
  const h = await harness();
  const [a, b] = [await createUser(h.agent, 'user_a'), await createUser(h.agent, 'user_b')];
  const open = async name => (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: name, password: 'seller-pass' }).expect(200)).body.token;
  const [ta, tb] = [await open('user_a'), await open('user_b')];
  await hitLimit(h.pool, 'portal', `user:${a.id}`, 600, 60000);
  await h.pool.query("UPDATE rate_limit_buckets SET count=600 WHERE bucket_key LIKE 'portal:%'");
  await h.api.get('/api/me/overview').set('Authorization', `Bearer ${ta}`).expect(429);
  await h.api.get('/api/me/overview').set('Authorization', `Bearer ${tb}`).expect(200);
  assert.ok(b.id);
});
real('a signed-out session stops working at once although it was good before', async () => {
  const h = await harness();
  const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'admin', password: PASSWORD }).expect(200)).body.token;
  const as = r => r.set('Authorization', `Bearer ${token}`);
  await as(h.api.get('/api/auth/session')).expect(200);
  await as(h.api.post('/api/auth/logout')).send({}).expect(200);
  await as(h.api.get('/api/auth/session')).expect(401);
});
real('strangers guessing at a username do not lock out an address that signed in to it before', async () => {
  const h = await harness();
  h.config.websiteKey = KEY;
  const api = request(createApp({ pool: h.pool, config: h.config }));
  const attempt = (ip, password) => api.post('/api/auth/login').set({ 'X-Session-Mode': 'bearer', 'X-Website-Key': KEY, 'X-Client-IP': ip }).send({ username: 'admin', password });
  await attempt('203.0.113.9', PASSWORD).expect(200);
  for (let i = 0; i < 70; i++) await attempt(`198.51.100.${1 + Math.floor(i / 5)}`, 'wrong');
  await attempt('198.51.100.200', PASSWORD).expect(429);   // a new address stays locked
  await attempt('203.0.113.9', PASSWORD).expect(200);
  // It keeps only its own ten tries, so it cannot guess on without end either.
  for (let i = 0; i < 8; i++) await attempt('203.0.113.9', 'wrong').expect(401);
  await attempt('203.0.113.9', PASSWORD).expect(429);
});
real('with the website key each visitor has their own sign-in limit', async () => {
  const h = await harness();
  h.config.websiteKey = KEY;
  const api = request(createApp({ pool: h.pool, config: h.config }));
  const attempt = ip => api.post('/api/auth/login').set({ 'X-Session-Mode': 'bearer', 'X-Website-Key': KEY, 'X-Client-IP': ip }).send({ username: 'nobody_here', password: 'wrong' });
  for (let i = 0; i < 10; i++) await attempt('203.0.113.1').expect(401);
  await attempt('203.0.113.1').expect(429);
  await attempt('203.0.113.2').expect(401);
});
