import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { purgeReadNotices } from '../src/notices.js';
import { createUser, closeAll, harness, ORIGIN, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const asUser = async (api, username, password = 'seller-pass') => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password }).expect(200)).body.token;
  const as = method => (path, body = {}) => api[method](path).set('Authorization', `Bearer ${token}`).send(body);
  return { get: path => api.get(path).set('Authorization', `Bearer ${token}`), post: as('post'), del: as('delete') };
};
const mine = async user => (await user.get('/api/me/notifications').expect(200)).body;

test('a notification to all users reaches every user once, newest first, and each user reads and deletes only their own copy', async () => {
  const { api, agent } = await harness();
  await createUser(agent, 'user_one'); await createUser(agent, 'user_two');
  const one = await asUser(api, 'user_one'), two = await asUser(api, 'user_two');
  assert.equal((await write(agent, 'post', '/api/admin/notifications', { title: 'Sale', body: 'Prices are lower today.' }).expect(201)).body.recipients, 2);
  await write(agent, 'post', '/api/admin/notifications', { body: 'Second message' }).expect(201);

  const list = await mine(one);
  assert.deepEqual(list.data.map(n => [n.title, n.body, n.read_at]), [['', 'Second message', null], ['Sale', 'Prices are lower today.', null]]);
  assert.equal(list.unread, 2); assert.equal(list.keep_days, 2);

  // Reading (closing the pop-up) is remembered, counted once for the admin, and does not touch the other user's copy.
  await one.post(`/api/me/notifications/${list.data[0].id}/read`).expect(200);
  await one.post(`/api/me/notifications/${list.data[0].id}/read`).expect(200);
  assert.equal((await mine(one)).unread, 1);
  assert.equal((await mine(two)).unread, 2);
  const sent = (await agent.get('/api/admin/notifications').expect(200)).body.data;
  assert.deepEqual(sent.map(n => [n.body, n.to_all, n.recipients, n.read_count]), [['Second message', true, 2, 1], ['Prices are lower today.', true, 2, 0]]);

  // Nobody can read or delete another user's copy.
  await two.post(`/api/me/notifications/${list.data[1].id}/read`).expect(404);
  await two.del(`/api/me/notifications/${list.data[1].id}`).expect(404);
  await one.del(`/api/me/notifications/${list.data[1].id}`).expect(200);
  assert.equal((await mine(one)).data.length, 1);
  assert.equal((await two.del('/api/me/notifications').expect(200)).body.deleted, 2);
  assert.equal((await mine(two)).data.length, 0);
  assert.equal((await mine(one)).data.length, 1);
});

test('a notification to one user reaches only that user, and the admin can take it back', async () => {
  const { api, agent } = await harness();
  const target = await createUser(agent, 'only_me'); await createUser(agent, 'not_me');
  const me = await asUser(api, 'only_me'), other = await asUser(api, 'not_me');
  const { id, recipients } = (await write(agent, 'post', '/api/admin/notifications', { title: 'For you', body: 'Your balance was added.', userId: target.id }).expect(201)).body;
  assert.equal(recipients, 1);
  assert.equal((await mine(me)).data[0].title, 'For you');
  assert.equal((await mine(other)).data.length, 0);
  assert.equal((await agent.get('/api/admin/notifications').expect(200)).body.data[0].to_username, 'only_me');

  await write(agent, 'delete', `/api/admin/notifications/${id}`).expect(200);
  assert.equal((await mine(me)).data.length, 0);
});

test('a read notification disappears two days after it was read; an unread one stays', async () => {
  const { api, agent, pool } = await harness();
  await createUser(agent, 'reader');
  const reader = await asUser(api, 'reader');
  await write(agent, 'post', '/api/admin/notifications', { body: 'Old and read' }).expect(201);
  await write(agent, 'post', '/api/admin/notifications', { body: 'Read yesterday' }).expect(201);
  await write(agent, 'post', '/api/admin/notifications', { body: 'Old but unread' }).expect(201);
  const [unread, yesterday, old] = (await mine(reader)).data;
  await reader.post(`/api/me/notifications/${old.id}/read`).expect(200);
  await reader.post(`/api/me/notifications/${yesterday.id}/read`).expect(200);
  await pool.query("UPDATE user_notices SET read_at=now()-interval '49 hours' WHERE id=$1", [old.id]);
  await pool.query("UPDATE user_notices SET read_at=now()-interval '47 hours' WHERE id=$1", [yesterday.id]);
  await pool.query("UPDATE user_notices SET created_at=now()-interval '30 days' WHERE id=$1", [unread.id]);

  assert.deepEqual((await mine(reader)).data.map(n => n.body), ['Old but unread', 'Read yesterday']);
  // The server's timer does the same for users who never open the bell again.
  await pool.query("UPDATE user_notices SET read_at=now()-interval '3 days' WHERE id=$1", [yesterday.id]);
  assert.equal(await purgeReadNotices(pool), 1);
  // The admin's read count survives the clean-up.
  assert.deepEqual((await agent.get('/api/admin/notifications').expect(200)).body.data.map(n => n.read_count), [0, 1, 1]);
});

test('only the main admin sends notifications, and an empty or too long message is refused', async () => {
  const { api, agent } = await harness();
  await createUser(agent, 'plain_user');
  const user = await asUser(api, 'plain_user');
  await user.post('/api/admin/notifications', { body: 'hi' }).expect(403);
  await write(agent, 'post', '/api/admin/managers', { username: 'helper_mgr', password: 'manager-pass-1' }).expect(201);
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'helper_mgr', password: 'manager-pass-1' }).expect(200)).body.token;
  await api.post('/api/admin/notifications').set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN).send({ body: 'hi' }).expect(403);
  await write(agent, 'post', '/api/admin/notifications', { body: '   ' }).expect(400);
  await write(agent, 'post', '/api/admin/notifications', { body: 'x'.repeat(1001) }).expect(400);
  await write(agent, 'post', '/api/admin/notifications', { body: 'hi', userId: '00000000-0000-4000-8000-000000000000' }).expect(404);
});
