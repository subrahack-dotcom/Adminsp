import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, createUser, harness, REAL, write } from './helper.js';

after(closeAll);
const signIn = (api, username, password) => api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password });

test('a banned user sees the ban and its reason at sign-in, only with the right password; an unban erases the reason', { skip: !REAL }, async () => {
  const { agent, api, pool } = await harness();
  const user = await createUser(agent, 'seller_one');
  await signIn(api, 'seller_one', 'seller-pass').expect(200);
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { status: 'banned', banReason: 'x'.repeat(201) }).expect(400);
  const banned = (await write(agent, 'patch', `/api/admin/users/${user.id}`, { status: 'banned', banReason: '  Shiv se baat kro ' }).expect(200)).body;
  assert.equal(banned.status, 'banned'); assert.equal(banned.ban_reason, 'Shiv se baat kro');
  // A stranger who only knows the username learns nothing.
  assert.deepEqual((await signIn(api, 'seller_one', 'wrong-pass').expect(401)).body, { error: 'Incorrect username or password' });
  assert.deepEqual((await signIn(api, 'seller_one', 'seller-pass').expect(403)).body, { error: 'This account has been banned', banned: true, reason: 'Shiv se baat kro' });
  // Another change to a banned user keeps the reason; a new reason replaces it.
  assert.equal((await write(agent, 'patch', `/api/admin/users/${user.id}`, { canAddFunds: false }).expect(200)).body.ban_reason, 'Shiv se baat kro');
  assert.equal((await write(agent, 'patch', `/api/admin/users/${user.id}`, { banReason: '' }).expect(200)).body.ban_reason, null);
  assert.equal((await signIn(api, 'seller_one', 'seller-pass').expect(403)).body.reason, '');
  await write(agent, 'patch', `/api/admin/users/${user.id}`, { banReason: 'Payment pending' }).expect(200);
  const open = (await write(agent, 'patch', `/api/admin/users/${user.id}`, { status: 'active' }).expect(200)).body;
  assert.equal(open.status, 'active'); assert.equal(open.ban_reason, null);
  assert.equal((await pool.query('SELECT ban_reason FROM users WHERE id=$1', [user.id])).rows[0].ban_reason, null);
  await signIn(api, 'seller_one', 'seller-pass').expect(200);
});

test('a seller bans their own sub-seller with a reason', { skip: !REAL }, async () => {
  const { agent, api } = await harness();
  const seller = await createUser(agent, 'big_seller', { startingBalance: '50.00' });
  await write(agent, 'patch', `/api/admin/users/${seller.id}`, { canSubSellers: true }).expect(200);
  const token = (await signIn(api, 'big_seller', 'seller-pass').expect(200)).body.token;
  const as = (method, path, body) => api[method](path).set('Authorization', `Bearer ${token}`).send(body);
  const child = (await as('post', '/api/me/sub-sellers', { username: 'small_one', password: 'child-pass' }).expect(201)).body;
  const id = child.id ?? (await as('get', '/api/me/sub-sellers').expect(200)).body.data[0].id;
  await as('patch', `/api/me/sub-sellers/${id}`, { status: 'banned', banReason: 'Rules tode' }).expect(200);
  assert.equal((await as('get', '/api/me/sub-sellers').expect(200)).body.data[0].ban_reason, 'Rules tode');
  assert.deepEqual((await signIn(api, 'small_one', 'child-pass').expect(403)).body, { error: 'This account has been banned', banned: true, reason: 'Rules tode' });
  await as('patch', `/api/me/sub-sellers/${id}`, { status: 'active' }).expect(200);
  assert.equal((await as('get', '/api/me/sub-sellers').expect(200)).body.data[0].ban_reason, null);
});
