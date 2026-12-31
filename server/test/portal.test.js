import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { totpCode } from '../src/security.js';
import { createProduct, createUser, closeAll, harness, REAL, write, mapUpstream, providerKeys } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const login = async (api, username, password = 'seller-pass') => (await api.post('/api/auth/login')
  .set('X-Session-Mode', 'bearer').send({ username, password }).expect(200)).body;
const asUser = (api, token) => ({
  get: path => api.get(path).set('Authorization', `Bearer ${token}`),
  post: (path, body = {}) => api.post(path).set('Authorization', `Bearer ${token}`).send(body),
  delete: path => api.delete(path).set('Authorization', `Bearer ${token}`).send({}),
});

test('shop users use the same login but cannot reach admin APIs or another user\'s data', async () => {
  const { api, agent, pool } = await harness({fetcher:providerKeys(['PORTAL-KEY'])});
  const first = await createUser(agent, 'portal_first', { startingBalance: '10' });
  const second = await createUser(agent, 'portal_second', { startingBalance: '20' });
  const product = await createProduct(agent, { price: '4.00', keys: ['PORTAL-KEY'] });
  await mapUpstream(pool,product);
  const session = await login(api, 'PORTAL_FIRST');
  assert.equal(session.role, 'user');
  const as = asUser(api, session.token);
  const overview = (await as.get('/api/me/overview').expect(200)).body;
  assert.equal(overview.id, first.id);
  assert.equal(overview.balance_cents, '1000');
  assert.equal(overview.password_hash, undefined);
  await as.get('/api/admin/users').expect(403);
  await as.get('/api/admin/account').expect(403);
  await agent.get('/api/me/overview').expect(403);
  const purchase = (await as.post('/api/me/purchase', { planId: product.plans[0].id }).expect(201)).body;
  assert.equal(purchase.key, 'PORTAL-KEY');
  assert.equal(purchase.balance_cents, '600');
  assert.equal((await as.get('/api/me/sales').expect(200)).body.total, 1);
  assert.equal((await as.get('/api/me/sales').expect(200)).body.data[0].via, 'dashboard');
  const stats = (await as.get('/api/me/stats').expect(200)).body;
  assert.equal(stats.totalKeys, 1);
  assert.ok(Number.isInteger((await as.get('/api/me/catalog').expect(200)).body.data[0].plans[0].number));
  assert.equal(stats.dashboardKeys, 1);
  assert.equal(stats.products.find(p => p.id === product.id).keys, 1);
  const adminSales = (await agent.get('/api/admin/sales?via=dashboard').expect(200)).body;
  assert.equal(adminSales.total, 1);
  assert.equal(adminSales.data[0].username, first.username);
  const other = asUser(api, (await login(api, second.username)).token);
  assert.equal((await other.get('/api/me/sales').expect(200)).body.total, 0);
  assert.equal((await other.get('/api/me/stats').expect(200)).body.totalKeys, 0);
  assert.equal((await other.get('/api/me/overview').expect(200)).body.balance_cents, '2000');
});

test('portal deposits and sub-sellers follow the same permissions and wallet rules as the seller API', async () => {
  const { api, agent } = await harness();
  const parent = await createUser(agent, 'portal_parent', { startingBalance: '10' });
  await write(agent, 'put', '/api/admin/settings', { subseller_start_balance: 4 }).expect(200);
  const as = asUser(api, (await login(api, parent.username)).token);
  await as.post('/api/me/deposits', { amount: '5', method: 'upi', reference: 'PORTAL-UTR' }).expect(201);
  const deposits = (await as.get('/api/me/deposits').expect(200)).body;
  assert.equal(deposits.total, 1);
  assert.equal(deposits.data[0].status, 'pending');
  const child = (await as.post('/api/me/sub-sellers', { username: 'portal_child', password: 'child-pass' }).expect(201)).body;
  assert.equal(child.balance_cents, '400');
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '600');
  assert.equal((await as.get('/api/me/sub-sellers').expect(200)).body.data[0].id, child.id);
  await write(agent, 'patch', `/api/admin/users/${parent.id}`, { canAddFunds: false, canSubSellers: false }).expect(200);
  await as.post('/api/me/deposits', { amount: '5', method: 'upi', reference: 'PORTAL-BLOCKED' }).expect(403);
  await as.post('/api/me/sub-sellers', { username: 'blocked_child', password: 'child-pass' }).expect(403);
});

test('users manage only their own API tokens and changing their password signs out other devices', async () => {
  const { api, agent } = await harness();
  const user = await createUser(agent, 'portal_security');
  const otherUser = await createUser(agent, 'portal_other');
  const first = await login(api, user.username);
  const otherDevice = await login(api, user.username);
  const other = await login(api, otherUser.username);
  const as = asUser(api, first.token);
  const made = (await as.post('/api/me/keys').expect(201)).body;
  assert.match(made.token, /^ask_[a-f0-9]{64}$/);
  assert.equal((await api.get('/api/v1/balance').set('Authorization', `Bearer ${made.token}`).expect(200)).body.username, user.username);
  const stats = (await as.get('/api/me/stats').expect(200)).body;
  assert.ok(Number.isFinite(Date.parse(stats.lastCall.at)));
  assert.ok(stats.lastCall.ip);
  const otherStats = (await asUser(api, other.token).get('/api/me/stats').expect(200)).body;
  assert.equal(otherStats.lastCall, null);
  assert.equal((await as.get('/api/me/keys').expect(200)).body.data[0].token, undefined);
  await asUser(api, other.token).delete(`/api/me/keys/${made.id}`).expect(404);
  await as.post('/api/me/password', { current: 'wrong', next: 'new-user-pass' }).expect(400);
  await as.post('/api/me/password', { current: 'seller-pass', next: 'new-user-pass' }).expect(200);
  await as.get('/api/me/overview').expect(200);
  await api.get('/api/me/overview').set('Authorization', `Bearer ${otherDevice.token}`).expect(401);
  await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: user.username, password: 'seller-pass' }).expect(401);
  await login(api, user.username, 'new-user-pass');
  await as.delete(`/api/me/keys/${made.id}`).expect(204);
  await api.get('/api/v1/balance').set('Authorization', `Bearer ${made.token}`).expect(401);
});

test('a shop user turns on 2FA, must then give a code to sign in, and an admin password reset removes it', async () => {
  const { api, agent } = await harness();
  const user = await createUser(agent, 'portal_twofa');
  const as = asUser(api, (await login(api, 'portal_twofa')).token);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.two_factor, false);
  await as.post('/api/me/2fa/enable', { code: '123456' }).expect(409);
  const { secret } = (await as.post('/api/me/2fa/setup').expect(200)).body;
  await as.post('/api/me/2fa/enable', { code: '000000' }).expect(400);
  await as.post('/api/me/2fa/enable', { code: totpCode(secret) }).expect(200);
  const overview = (await as.get('/api/me/overview').expect(200)).body;
  assert.equal(overview.two_factor, true); assert.equal(overview.totp_secret, undefined);
  await as.post('/api/me/2fa/setup').expect(409);
  const signIn = body => api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'portal_twofa', password: 'seller-pass', ...body });
  const first = (await signIn({}).expect(200)).body;
  assert.equal(first.twoFactorRequired, true); assert.equal(first.token, undefined);
  await signIn({ code: '000000' }).expect(401);
  assert.equal((await signIn({ code: totpCode(secret) }).expect(200)).body.role, 'user');
  await as.post('/api/me/2fa/disable', { password: 'wrong-pass' }).expect(400);
  await write(agent, 'post', `/api/admin/users/${user.id}/password`, { password: 'seller-pass-2' }).expect(200);
  const again = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'portal_twofa', password: 'seller-pass-2' }).expect(200)).body;
  assert.equal(again.role, 'user');
});

test('a password set by the admin stops the old API keys, and an account holds at most 20 working keys', async () => {
  const { api, agent } = await harness();
  const user = await createUser(agent, 'portal_keys');
  const as = asUser(api, (await login(api, user.username)).token);
  const made = [];
  for (let i = 0; i < 20; i++) made.push((await as.post('/api/me/keys').expect(201)).body);
  await as.post('/api/me/keys').expect(409);
  await as.delete(`/api/me/keys/${made[0].id}`).expect(204);
  await as.post('/api/me/keys').expect(201);
  const balance = () => api.get('/api/v1/balance').set('Authorization', `Bearer ${made[5].token}`);
  await balance().expect(200);
  await write(agent, 'post', `/api/admin/users/${user.id}/password`, { password: 'fresh-pass' }).expect(200);
  await balance().expect(401);
  const again = asUser(api, (await login(api, user.username, 'fresh-pass')).token);
  const token = (await again.post('/api/me/keys').expect(201)).body.token;
  await api.get('/api/v1/balance').set('Authorization', `Bearer ${token}`).expect(200);
});
