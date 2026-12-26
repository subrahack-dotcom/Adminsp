import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { totpCode } from '../src/security.js';
import { ORIGIN, PASSWORD, REAL, apiToken, closeAll, createProduct, createUser, harness, write, mapUpstream, providerKeys } from './helper.js';

after(closeAll);
// The API uses real PostgreSQL features (locks, upserts, subqueries), so these run only against a real database.
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const balance = async (agent, id) => Number((await agent.get(`/api/admin/users/${id}`).expect(200)).body.balance_cents);
const seller = (api, token) => ({ get: path => api.get(path).set('Authorization', `Bearer ${token}`), post: (path, body) => api.post(path).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path, body) => api.patch(path).set('Authorization', `Bearer ${token}`).send(body), put: (path, body) => api.put(path).set('Authorization', `Bearer ${token}`).send(body) });

test('public health exposes no private data; all admin APIs require authentication', async () => {
  const { api } = await harness();
  const health = (await api.get('/health').expect(200)).body;   // only the release marker and the hosting region, so a redeploy can be confirmed
  assert.deepEqual(Object.keys(health).sort(), ['commit', 'ok', 'region', 'version']); assert.equal(health.ok, true); assert.match(health.version, /^\d{4}-\d{2}-\d{2}\./);
  await api.get('/health/ready').expect(200);
  for (const path of ['users','products','stock/summary','deposits','sales','keys','api-monitor','logs','settings','hosting-plans','managers','sources','account','dashboard']) await api.get(`/api/admin/${path}`).expect(401);
});
test('database failures expose no private connection details', async () => {
  const { config } = await harness();
  const pool = { async query() { throw Object.assign(new Error('postgres://private:secret@host/db'), { code: 'ECONNREFUSED' }); } };
  const api = request(createApp({ pool, config }));
  await api.get('/health/ready').expect(503);
  const response = await api.get('/api/admin/users').set('Authorization', `Bearer ${'a'.repeat(64)}`).expect(500);
  assert.equal(JSON.stringify(response.body).includes('secret'), false);
  assert.equal(response.body.error, 'Request could not be completed');
});
test('wrong login and forged origins fail; cookie session and logout work', async () => {
  const { api, agent, login } = await harness();
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'wrong' }).expect(401);
  await api.post('/api/auth/login').set('Origin', 'https://attacker.example').send({ username: 'admin', password: PASSWORD }).expect(403);
  await api.post('/api/auth/login').send({ username: 'admin', password: PASSWORD }).expect(403);
  assert.equal(login.body.token, undefined);
  assert.match(login.headers['set-cookie'][0], /HttpOnly/);
  await agent.get('/api/auth/session').expect(200);
  await agent.post('/api/admin/users').send({ username: 'other', password: 'secret-pass' }).expect(403);
  await write(agent, 'post', '/api/auth/logout', {}).expect(200);
  await agent.get('/api/admin/users').expect(401);
});
test('changing the configured password invalidates previous sessions', async () => {
  const { pool, config, login } = await harness();
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const changed = request(createApp({ pool, config: { ...config, adminPassword: 'different-long-password' } }));
  await changed.get('/api/auth/session').set('Cookie', cookie).expect(401);
});
test('bearer sign-in returns a token, sets no cookie and needs no browser origin', async () => {
  const { api } = await harness();
  const login = await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'admin', password: PASSWORD }).expect(200);
  assert.match(login.body.token, /^[a-f0-9]{64}$/); assert.equal(login.headers['set-cookie'], undefined);
  await api.post('/api/admin/users').set('Authorization', `Bearer ${login.body.token}`).send({ username: 'bearer_user', password: 'secret-pass' }).expect(201);
});
test('star accepts authenticated bearer calls from any website but protects cookie mutations', async () => {
  const { pool, config, login } = await harness();
  const api = request(createApp({ pool, config: { ...config, origins:['*', ORIGIN] } }));
  const other = 'https://other-website.example';
  const bearer = await api.post('/api/auth/login').set('Origin', other).set('X-Session-Mode', 'bearer')
    .send({ username:'admin', password:PASSWORD }).expect(200);
  assert.equal(bearer.headers['access-control-allow-origin'], '*');
  assert.equal(bearer.headers['access-control-allow-credentials'], undefined);
  assert.equal(bearer.headers['set-cookie'], undefined);
  await api.post('/api/admin/users').set('Origin', other).set('Authorization', `Bearer ${bearer.body.token}`)
    .send({ username:'wildcard_user', password:'secret-pass' }).expect(201);
  await api.post('/api/admin/users').set('Origin', other).set('Cookie', login.headers['set-cookie'][0].split(';')[0])
    .send({ username:'cookie_attacker', password:'secret-pass' }).expect(403);
});
test('login throttle is enforced using PostgreSQL buckets', async () => {
  const { api } = await harness();
  // Ten tries per account from one address; another account from the same address is not locked out with it.
  for (let i = 0; i < 9; i++) await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'wrong' }).expect(401);   // the harness already signed in once
  const response = await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'Admin', password: PASSWORD }).expect(429);
  assert.ok(Number(response.headers['retry-after']) > 0);
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'someone_else', password: 'wrong' }).expect(401);
});
test('changing the admin password keeps this device, signs out others and replaces the old password', async () => {
  const { api, agent } = await harness();
  const other = await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'admin', password: PASSWORD }).expect(200);
  await write(agent, 'post', '/api/admin/account/password', { current: 'wrong', next: 'new-password-1' }).expect(400);
  await write(agent, 'post', '/api/admin/account/password', { current: PASSWORD, next: 'new-password-1' }).expect(200);
  await agent.get('/api/admin/account').expect(200);
  await api.get('/api/admin/account').set('Authorization', `Bearer ${other.body.token}`).expect(401);
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD }).expect(401);
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'new-password-1' }).expect(200);
});
test('2FA: once on, sign-in needs the authenticator code; turning it off needs the password', async () => {
  const { api, agent } = await harness();
  const setup = (await write(agent, 'post', '/api/admin/account/2fa/setup', {}).expect(200)).body;
  await write(agent, 'post', '/api/admin/account/2fa/enable', { code: '000000' }).expect(400);
  // Not enabled yet: a pending secret must not block sign-in.
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD }).expect(200).expect(r => assert.equal(r.body.ok, true));
  await write(agent, 'post', '/api/admin/account/2fa/enable', { code: totpCode(setup.secret) }).expect(200);
  const first = await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD }).expect(200);
  assert.equal(first.body.twoFactorRequired, true); assert.equal(first.headers['set-cookie'], undefined);
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD, code: '123456' }).expect(401);
  await api.post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: PASSWORD, code: totpCode(setup.secret) }).expect(200);
  await write(agent, 'post', '/api/admin/account/2fa/disable', { password: 'wrong' }).expect(400);
  await write(agent, 'post', '/api/admin/account/2fa/disable', { password: PASSWORD }).expect(200);
  assert.equal((await agent.get('/api/admin/account').expect(200)).body.twoFactor, false);
});
test('managers reach only the areas ticked for them and never manager or source settings', async () => {
  const { api, agent } = await harness();
  const manager = (await write(agent, 'post', '/api/admin/managers', { username: 'Helper_One', password: 'manager-pass' }).expect(201)).body;
  await write(agent, 'post', '/api/admin/managers', { username: 'admin', password: 'manager-pass' }).expect(409);
  const login = () => api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'helper_one', password: 'manager-pass' });
  const token = (await login().expect(200)).body.token; const as = seller(api, token);
  await as.get('/api/admin/users').expect(403);
  await write(agent, 'patch', `/api/admin/managers/${manager.id}`, { permissions: ['users'] }).expect(200);
  const user = (await as.post('/api/admin/users', { username: 'made_by_manager', password: 'secret-pass' }).expect(201)).body;
  await as.post('/api/admin/users', { username: 'with_money', password: 'secret-pass', startingBalance: '5' }).expect(403);
  await as.post(`/api/admin/users/${user.id}/balance`, { amount: '1', direction: 'credit', note: 'x', idempotencyKey: 'manager_0001' }).expect(403);
  await as.get('/api/admin/products').expect(403); await as.get('/api/admin/managers').expect(403); await as.get('/api/admin/sources').expect(403);
  // Without the balances permission a manager cannot add balance by any other road, or change the money rates.
  await write(agent, 'patch', `/api/admin/managers/${manager.id}`, { permissions: ['users', 'deposits', 'settings', 'products'] }).expect(200);
  await as.post('/api/admin/deposits', { userId: user.id, amount: '50', reference: 'made-up' }).expect(403);
  await as.patch(`/api/admin/users/${user.id}`, { depositRate: '9' }).expect(403);
  await as.patch(`/api/admin/users/${user.id}`, { canAddFunds: false }).expect(200);
  await as.put(`/api/admin/users/${user.id}/prices`, { planId: randomUUID(), price: '0' }).expect(403);
  await as.put('/api/admin/settings', { inr_per_usd: 1 }).expect(403);
  await as.put('/api/admin/settings', { maintenance_message: 'Back soon' }).expect(200);
  await as.post(`/api/admin/hosted-bots/${randomUUID()}/direct`, { on: true }).expect(403);
  const listed = (await as.get('/api/admin/products').expect(200)).body.data;
  assert.equal(JSON.stringify(listed).includes('cost_cents'), false);
  await write(agent, 'patch', `/api/admin/managers/${manager.id}`, { permissions: ['users'] }).expect(200);
  assert.equal((await agent.get('/api/admin/logs?action=user_create').expect(200)).body.data[0].actor, 'helper_one');
  await write(agent, 'patch', `/api/admin/managers/${manager.id}`, { disabled: true }).expect(200);
  await as.get('/api/admin/users').expect(401); await login().expect(401);
});
test('users: create with password and starting balance, search, access, ban and delete; actions are audited', async () => {
  const { agent, pool } = await harness(); const user = await createUser(agent, 'seller_one', { startingBalance: '12.50' });
  assert.equal(Number(user.balance_cents), 1250); assert.equal(user.password_hash, undefined); assert.equal(user.can_add_funds, true);
  assert.match((await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id])).rows[0].password_hash, /^scrypt\$/);
  await write(agent, 'post', '/api/admin/users', { username: user.username, password: 'another-pass' }).expect(409);
  await write(agent, 'post', '/api/admin/users', { username: 'short_pw', password: '123' }).expect(400);
  const list = await agent.get('/api/admin/users?q=SELLER&limit=1').expect(200);
  assert.equal(list.body.total, 1); assert.equal(list.body.data[0].id, user.id);
  const changed = (await write(agent, 'patch', `/api/admin/users/${user.id}`, { status: 'banned', tier: 'pro', canAddFunds: false, apiRateLimit: 5, depositRate: '1.25' }).expect(200)).body;
  assert.equal(changed.status, 'banned'); assert.equal(changed.tier, 'pro'); assert.equal(changed.can_add_funds, false); assert.equal(changed.can_sub_sellers, true);
  assert.equal(changed.api_rate_limit, 5); assert.equal(changed.deposit_rate_bp, 12500);
  await write(agent, 'post', `/api/admin/users/${user.id}/password`, { password: 'changed-pass' }).expect(200);
  await write(agent, 'delete', `/api/admin/users/${user.id}`, {}).expect(409);
  const empty = await createUser(agent, 'empty_one');
  await write(agent, 'delete', `/api/admin/users/${empty.id}`, {}).expect(204);
  await agent.get(`/api/admin/users/${empty.id}`).expect(404);
  assert.equal((await agent.get('/api/admin/logs?action=user_create').expect(200)).body.total, 2);
  assert.ok((await agent.get('/api/admin/logs').expect(200)).body.actions.includes('user_ban'));
});
test('money adjustments are idempotent; conflicts and overdrafts are rejected', async () => {
  const { agent } = await harness(); const user = await createUser(agent);
  const credit = { amount: '12.34', direction: 'credit', note: 'Manual credit', idempotencyKey: 'credit_0001' };
  await write(agent, 'post', `/api/admin/users/${user.id}/balance`, credit).expect(200);
  await write(agent, 'post', `/api/admin/users/${user.id}/balance`, credit).expect(200);
  await write(agent, 'post', `/api/admin/users/${user.id}/balance`, { ...credit, amount: '12.35' }).expect(409);
  await write(agent, 'post', `/api/admin/users/${user.id}/balance`, { ...credit, amount: '20', direction: 'debit', idempotencyKey: 'debit_0001' }).expect(409);
  assert.equal(await balance(agent, user.id), 1234);
  assert.equal((await agent.get(`/api/admin/users/${user.id}/transactions`).expect(200)).body.total, 1);
});
test('deposits: pending adds nothing; approving twice credits once, at the seller deposit rate', async () => {
  const { agent } = await harness(); const user = await createUser(agent);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { depositRate: '1.5' }).expect(200);
  const deposit = (await write(agent, 'post', '/api/admin/deposits', { userId: user.id, amount: '4.25', reference: 'payment_01', method: 'upi' }).expect(201)).body;
  assert.equal(await balance(agent, user.id), 0);
  await write(agent, 'post', `/api/admin/deposits/${deposit.id}/review`, { status: 'approved' }).expect(200);
  await write(agent, 'post', `/api/admin/deposits/${deposit.id}/review`, { status: 'approved' }).expect(200);
  await write(agent, 'post', `/api/admin/deposits/${deposit.id}/review`, { status: 'rejected' }).expect(409);
  assert.equal(await balance(agent, user.id), 638); // $4.25 x 1.5 = $6.375, rounded to the cent
  const listed = (await agent.get('/api/admin/deposits?status=approved&q=payment_01').expect(200)).body;
  assert.equal(listed.total, 1); assert.equal(listed.data[0].method, 'upi'); assert.equal(Number(listed.data[0].credited_cents), 638);
  assert.equal(Number((await agent.get(`/api/admin/users/${user.id}`).expect(200)).body.deposited_cents), 425);
});
test('rejected deposits never credit a wallet and references are unique', async () => {
  const { agent } = await harness(); const user = await createUser(agent);
  const input = { userId: user.id, amount: '9.00', reference: 'payment_rejected' };
  const deposit = (await write(agent, 'post', '/api/admin/deposits', input).expect(201)).body;
  await write(agent, 'post', '/api/admin/deposits', input).expect(409);
  await write(agent, 'post', `/api/admin/deposits/${deposit.id}/review`, { status: 'rejected' }).expect(200);
  assert.equal(await balance(agent, user.id), 0);
});
// Owner's rule 2026-12-21: resellers and API users sell by this number, so a freed number must never reach another product.
test('a product number (PID) is never reused: after a delete, new products and plans only get higher numbers', async () => {
  const { agent } = await harness();
  const numberOf = product => Number(product.plans[0].number);
  const first = await createProduct(agent, { name: 'PID One', keys: [] }), second = await createProduct(agent, { name: 'PID Two', keys: [] });
  assert.ok(numberOf(first) > 0 && numberOf(second) > numberOf(first));
  await write(agent, 'delete', `/api/admin/products/${first.id}`, {}).expect(204);   // a gap in the middle
  const third = await createProduct(agent, { name: 'PID Three', keys: [] });
  assert.ok(numberOf(third) > numberOf(second));
  await write(agent, 'delete', `/api/admin/products/${third.id}`, {}).expect(204);   // the highest number is freed
  const fourth = await createProduct(agent, { name: 'PID Four', keys: [] });
  assert.ok(numberOf(fourth) > numberOf(third));
  // A plan replaced inside a product gets a new number too, and the plan that stays keeps its own.
  const edited = (await write(agent, 'patch', `/api/admin/products/${fourth.id}`, { plans: [{ id: fourth.plans[0].id, label: '1 Day', price: '5.00' }, { label: '7 Days', price: '9.00' }] }).expect(200)).body;
  const numbers = edited.plans.map(pl => Number(pl.number)).sort((a, b) => a - b);
  assert.equal(numbers[0], numberOf(fourth)); assert.ok(numbers[1] > numberOf(fourth));
  const again = (await write(agent, 'patch', `/api/admin/products/${fourth.id}`, { plans: [{ id: fourth.plans[0].id, label: '1 Day', price: '5.00' }, { label: '30 Days', price: '19.00' }] }).expect(200)).body;
  assert.ok(Math.max(...again.plans.map(pl => Number(pl.number))) > numbers[1]);
});
test('products keep plans, stock counts and switches; editing plans keeps the ones still listed', async () => {
  const { agent } = await harness();
  const product = await createProduct(agent, { price: '9.99', resellerPrice: '8.50', keys: ['A', 'B', 'B', ' A '] });
  assert.equal(Number(product.plans[0].price_cents), 999); assert.equal(Number(product.plans[0].reseller_price_cents), 850);
  const plan = product.plans[0];
  const edited = (await write(agent, 'patch', `/api/admin/products/${product.id}`, { name: 'Renamed', active: false,
    plans: [{ id: plan.id, label: '1 Day', price: '10' }, { label: '7 Days', price: '30' }] }).expect(200)).body;
  assert.equal(edited.active, false); assert.equal(edited.plans.length, 2); assert.equal(Number(edited.plans[0].stock), 2); assert.equal(edited.plans[0].reseller_price_cents, null);
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { plans: [{ id: randomUUID(), label: 'x', price: '1' }] }).expect(400);
  assert.equal((await agent.get('/api/admin/stock/summary').expect(200)).body.left, 2);
  const keys = (await agent.get(`/api/admin/stock?planId=${plan.id}`).expect(200)).body; assert.equal(keys.total, 2);
  await write(agent, 'delete', `/api/admin/stock/${keys.data[0].id}`, {}).expect(204);
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { resetEnabled: true }).expect(200);
  assert.equal((await agent.get('/api/admin/products?q=renamed').expect(200)).body.data[0].reset_enabled, true);
  await write(agent, 'delete', `/api/admin/products/${product.id}`, {}).expect(204);
  assert.equal((await agent.get('/api/admin/stock/summary').expect(200)).body.left, 0);
});
test('buying a real-API key debits the wallet once and records the sale without using legacy stock', async () => {
  const { agent, api, pool } = await harness({fetcher:providerKeys(['KEY-1','KEY-2'])}); const user = await createUser(agent, 'buyer', { startingBalance: '12' });
  const product = await createProduct(agent, { price: '5.00', keys: ['KEY-1', 'KEY-2', 'KEY-3'] }); const planId = product.plans[0].id;
  await mapUpstream(pool,product);
  await pool.query('UPDATE product_plans SET cost_cents=300 WHERE id=$1', [planId]); // the supplier charges $3 for a $5 key
  const as = seller(api, await apiToken(agent, user.id));
  assert.equal((await as.get('/api/v1/catalog').expect(200)).body.data[0].plans[0].stock, null);
  const first = (await as.post('/api/v1/purchase', { planId }).expect(201)).body;
  const second = (await as.post('/api/v1/purchase', { planId }).expect(201)).body;
  assert.equal(first.key, 'KEY-1'); assert.equal(second.key, 'KEY-2'); assert.equal(Number(second.balance_cents), 200);
  await as.post('/api/v1/purchase', { planId }).expect(409); // $2 left, key costs $5
  assert.equal(await balance(agent, user.id), 200);
  const sales = (await agent.get('/api/admin/sales?q=key-1&user=buy&via=api').expect(200)).body;
  assert.equal(sales.total, 1); assert.equal(sales.data[0].username, 'buyer'); assert.equal(Number(sales.data[0].price_cents), 500);
  assert.equal((await agent.get('/api/admin/sales?via=dashboard').expect(200)).body.total, 0);
  const stats = (await agent.get('/api/admin/dashboard').expect(200)).body;
  // Today's profit: two $5 keys that cost $3 each. A later cost change does not rewrite it.
  assert.equal(stats.profitTodayCents, '400');
  await pool.query('UPDATE product_plans SET cost_cents=450 WHERE id=$1', [planId]);
  assert.equal((await agent.get('/api/admin/dashboard').expect(200)).body.profitTodayCents, '400');
  assert.equal((await agent.get('/api/admin/dashboard').expect(200)).body.profitCents, '400');
  // One user's own order history.
  const other = await createUser(agent, 'quiet');
  const mine = (await agent.get(`/api/admin/orders?status=all&user=${user.id}`).expect(200)).body;
  assert.equal(mine.total, 2); assert.equal(mine.spentCents, '1000'); assert.ok(mine.data.every(o => o.username === 'buyer'));
  assert.equal((await agent.get(`/api/admin/orders?status=all&user=${other.id}`).expect(200)).body.total, 0);
  assert.equal(stats.salesTodayCents, '1000'); assert.equal(stats.stockLeft, 3); assert.equal(stats.activeToday, 1); assert.equal(stats.totalUsers, 1);
  assert.equal((await as.get('/api/v1/sales').expect(200)).body.total, 2);
  await write(agent, 'delete', `/api/admin/users/${user.id}`, {}).expect(409);
});
test('a seller pays their special price first, then the reseller price, then the normal price', async () => {
  const { agent, api, pool } = await harness({fetcher:providerKeys(['K1','K2','K3'])}); const user = await createUser(agent, 'priced', { startingBalance: '100' });
  const product = await createProduct(agent, { price: '10.00', resellerPrice: '8.00', keys: ['K1', 'K2', 'K3'] }); const planId = product.plans[0].id;
  await mapUpstream(pool,product);
  const as = seller(api, await apiToken(agent, user.id));
  assert.equal((await as.post('/api/v1/purchase', { planId }).expect(201)).body.price_cents, 1000);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { tier: 'reseller' }).expect(200);
  assert.equal((await as.post('/api/v1/purchase', { planId }).expect(201)).body.price_cents, 800);
  await write(agent, 'put', `/api/admin/users/${user.id}/prices`, { planId, price: '6.50' }).expect(200);
  assert.equal((await agent.get('/api/admin/users/custom-priced').expect(200)).body.data[0].username, 'priced');
  assert.equal(Number((await agent.get(`/api/admin/products/${product.id}/custom-prices`).expect(200)).body.data[0].custom_price_cents), 650);
  assert.equal((await as.post('/api/v1/purchase', { planId }).expect(201)).body.price_cents, 650);
  await as.post('/api/v1/purchase', { planId }).expect(202).expect(r => assert.equal(r.body.status, 'pending'));
  await write(agent, 'put', `/api/admin/users/${user.id}/prices`, { planId, price: null }).expect(200);
  assert.equal((await agent.get('/api/admin/users/custom-priced').expect(200)).body.data.length, 0);
});
test('hidden or disabled products, switched-off API access, bans and maintenance all block the seller API', async () => {
  const { agent, api, pool } = await harness(); const user = await createUser(agent, 'blocked', { startingBalance: '50' });
  const product = await createProduct(agent); const planId = product.plans[0].id; const token = await apiToken(agent, user.id); const as = seller(api, token);
  assert.match(token, /^ask_[a-f0-9]{64}$/);
  assert.notEqual((await pool.query('SELECT token_hash FROM api_keys')).rows[0].token_hash, token);
  assert.equal((await agent.get(`/api/admin/keys?userId=${user.id}`).expect(200)).body.data[0].token, undefined);
  await api.get('/api/v1/catalog').expect(401);
  await write(agent, 'put', `/api/admin/users/${user.id}/visibility`, { productId: product.id, hidden: true }).expect(200);
  assert.equal((await as.get('/api/v1/catalog').expect(200)).body.data.length, 0);
  await as.post('/api/v1/purchase', { planId }).expect(404);
  await write(agent, 'put', `/api/admin/users/${user.id}/visibility`, { productId: product.id, hidden: false }).expect(200);
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { source: 'haxxcker' }).expect(200);
  await as.post('/api/v1/purchase', { planId }).expect(409);
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { source: 'stock', active: false }).expect(200);
  await as.post('/api/v1/purchase', { planId }).expect(404);
  await write(agent, 'put', '/api/admin/settings', { maintenance_on: true, maintenance_message: 'Back soon' }).expect(200);
  await as.get('/api/v1/catalog').expect(503).expect(r => assert.equal(r.body.error, 'Back soon'));
  await write(agent, 'put', '/api/admin/settings', { maintenance_on: false }).expect(200);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { apiEnabled: false }).expect(200);
  await as.get('/api/v1/catalog').expect(403);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { apiEnabled: true, status: 'banned' }).expect(200);
  await as.get('/api/v1/catalog').expect(401);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { status: 'active' }).expect(200);
  await pool.query('UPDATE api_keys SET expires_at=$1', [new Date('2000-01-01')]);
  await as.get('/api/v1/catalog').expect(401);
  assert.equal(await balance(agent, user.id), 5000);
});
test('each seller has their own calls-per-minute limit and the API Monitor counts calls and blocks', async () => {
  const { agent, api } = await harness(); const user = await createUser(agent, 'limited');
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { apiRateLimit: 2 }).expect(200);
  const as = seller(api, await apiToken(agent, user.id));
  await as.get('/api/v1/balance').expect(200); await as.get('/api/v1/balance').expect(200); await as.get('/api/v1/balance').expect(429);
  const monitor = (await agent.get('/api/admin/api-monitor').expect(200)).body;
  assert.equal(monitor.usersWithApi, 1); assert.equal(monitor.callsToday, 2); assert.equal(monitor.limitedToday, 1); assert.equal(monitor.defaultLimit, 60);
  assert.equal(Number(monitor.data[0].calls), 2);
});
test('sellers report payments and create sub-sellers only when allowed; the start balance moves from the seller', async () => {
  const { agent, api } = await harness(); const user = await createUser(agent, 'parent', { startingBalance: '10' });
  const as = seller(api, await apiToken(agent, user.id));
  await write(agent, 'put', '/api/admin/settings', { subseller_start_balance: 4 }).expect(200);
  const child = (await as.post('/api/v1/sub-sellers', { username: 'child_one', password: 'child-pass' }).expect(201)).body;
  assert.equal(await balance(agent, user.id), 600); assert.equal(await balance(agent, child.id), 400);
  const listed = (await agent.get(`/api/admin/users?parent=${user.id}`).expect(200)).body;
  assert.equal(listed.total, 1); assert.equal(listed.data[0].parent_username, 'parent');
  assert.equal(Number((await agent.get(`/api/admin/users/${user.id}`).expect(200)).body.sub_count), 1);
  await as.post('/api/v1/sub-sellers', { username: 'child_two', password: 'child-pass' }).expect(201);
  await as.post('/api/v1/sub-sellers', { username: 'child_three', password: 'child-pass' }).expect(409); // only $2 left
  await as.post('/api/v1/deposits', { amount: '20', method: 'usdt', reference: 'TX1' }).expect(201);
  assert.equal(await balance(agent, user.id), 200);
  assert.equal((await agent.get('/api/admin/deposits?status=pending').expect(200)).body.data[0].method, 'usdt');
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { canAddFunds: false, canSubSellers: false }).expect(200);
  await as.post('/api/v1/deposits', { amount: '20', method: 'upi', reference: 'TX2' }).expect(403);
  await as.post('/api/v1/sub-sellers', { username: 'child_four', password: 'child-pass' }).expect(403);
});
test('settings save only known values; hosting plans are stored; sources report what is set up', async () => {
  const { agent, api } = await harness();
  const defaults = (await agent.get('/api/admin/settings').expect(200)).body;
  assert.equal(defaults.shop_name, 'Admin Shops'); assert.equal(defaults.maintenance_on, false); assert.equal(defaults.inr_per_usd, null);
  assert.equal(defaults.admin_password_hash, undefined);
  await write(agent, 'put', '/api/admin/settings', { admin_password_hash: 'x' }).expect(400);
  await write(agent, 'put', '/api/admin/settings', { add_funds_map: 'abc' }).expect(400);
  const saved = (await write(agent, 'put', '/api/admin/settings', { shop_name: 'My Shop', inr_per_usd: 50, add_funds_map: '100=3, 250=8' }).expect(200)).body;
  assert.equal(saved.shop_name, 'My Shop'); assert.equal(saved.inr_per_usd, 50);
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '30 Days', days: 30, price: '10' }).expect(201)).body;
  await write(agent, 'patch', `/api/admin/hosting-plans/${plan.id}`, { enabled: false }).expect(200);
  assert.equal((await agent.get('/api/admin/hosting-plans').expect(200)).body.data[0].enabled, false);
  await write(agent, 'delete', `/api/admin/hosting-plans/${plan.id}`, {}).expect(204);
  const sources = (await agent.get('/api/admin/sources').expect(200)).body;
  assert.equal(sources.providers.length, 6); assert.equal(sources.providers.every(p => p.configured === false), true);
  await write(agent, 'post', '/api/admin/sources/apex/test', {}).expect(409);
  void api;
});
test('expired admin sessions cannot access protected APIs', async () => {
  const { agent, pool } = await harness();
  await pool.query('UPDATE admin_sessions SET expires_at=$1', [new Date('2000-01-01')]);
  await agent.get('/api/admin/users').expect(401);
});
test('search treats percent and underscore as literal characters', async () => {
  const { agent } = await harness();
  await createProduct(agent, { name: 'Literal _ 20% product', keys: [] }); await createProduct(agent, { name: 'Other product', keys: [] });
  assert.equal((await agent.get('/api/admin/products').query({ q: '_ 20%' }).expect(200)).body.total, 1);
});
test('malformed inputs, unknown fields and missing records are rejected', async () => {
  const { agent } = await harness();
  await write(agent, 'post', '/api/admin/users', { username: 'safe_user', password: 'secret-pass', balance_cents: 999 }).expect(400);
  await write(agent, 'post', '/api/admin/products', { name: 'Bad', plans: [{ label: 'x', price: '-1' }] }).expect(400);
  await write(agent, 'post', '/api/admin/products', { name: 'No plans', plans: [] }).expect(400);
  await agent.get('/api/admin/users?limit=100000').expect(400);
  await agent.get('/api/admin/users/not-a-uuid').expect(400);
  await agent.get(`/api/admin/users/${randomUUID()}`).expect(404);
  await agent.post('/api/admin/products').set('Origin', ORIGIN).set('Content-Type', 'application/json').send('{').expect(400);
});
