import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { COMPLAINT } from '../src/complaints.js';
import { createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const asUser = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  return { get: path => api.get(path).set('Authorization', `Bearer ${token}`),
    post: (path, body = {}) => api.post(path).set('Authorization', `Bearer ${token}`).send(body) };
};
const GUEST = { name: 'Ravi Kumar', telegram: '@ravi_k', phone: '+91 98765 43210', body: 'A reseller took my money.' };

test('a signed-in user chats with the admin by username alone, and nobody else can read the ticket', async () => {
  const { api, agent } = await harness();
  await createUser(agent, 'victim_one');
  await createUser(agent, 'other_one');
  const victim = await asUser(api, 'victim_one'), other = await asUser(api, 'other_one');
  const { id, number } = (await victim.post('/api/me/complaints', { body: 'I paid and got no key.\nPlease help.' }).expect(201)).body;
  assert.equal(number, 1);

  // Another shop user can neither see, read nor write in it.
  assert.equal((await other.get('/api/me/complaints').expect(200)).body.data.length, 0);
  await other.get(`/api/me/complaints/${id}`).expect(404);
  await other.post(`/api/me/complaints/${id}/messages`, { body: 'hello' }).expect(404);
  // A shop user cannot reach the admin's list.
  await victim.get('/api/admin/complaints').expect(403);

  assert.deepEqual((await agent.get('/api/admin/complaints/count').expect(200)).body, { open: 1, unread: 1 });
  const row = (await agent.get('/api/admin/complaints').expect(200)).body.data[0];
  assert.equal(row.username, 'victim_one'); assert.equal(row.subject, 'I paid and got no key.'); assert.equal(row.unread, true);
  const thread = (await agent.get(`/api/admin/complaints/${id}`).expect(200)).body;
  assert.equal(thread.messages[0].body, 'I paid and got no key.\nPlease help.');
  assert.equal((await agent.get('/api/admin/complaints/count').expect(200)).body.unread, 0);   // opening it marks it read

  await write(agent, 'post', `/api/admin/complaints/${id}/messages`, { body: 'I am checking this.' }).expect(201);
  assert.equal((await victim.get('/api/me/complaints').expect(200)).body.data[0].unread, true);
  const mine = (await victim.get(`/api/me/complaints/${id}`).expect(200)).body;
  assert.deepEqual(mine.messages.map(m => [m.from_admin, m.body]), [[false, 'I paid and got no key.\nPlease help.'], [true, 'I am checking this.']]);
  assert.equal((await victim.get('/api/me/complaints').expect(200)).body.data[0].unread, false);

  await victim.post(`/api/me/complaints/${id}/messages`, { body: 'Thank you' }).expect(201);
  assert.equal((await agent.get('/api/admin/complaints/count').expect(200)).body.unread, 1);

  // Solved: the chat is closed for both sides until the admin reopens it.
  await write(agent, 'post', `/api/admin/complaints/${id}/status`, { status: 'closed' }).expect(200);
  assert.equal((await victim.get(`/api/me/complaints/${id}`).expect(200)).body.status, 'closed');
  await victim.post(`/api/me/complaints/${id}/messages`, { body: 'again' }).expect(409);
  await write(agent, 'post', `/api/admin/complaints/${id}/messages`, { body: 'again' }).expect(409);
  await write(agent, 'post', `/api/admin/complaints/${id}/status`, { status: 'open' }).expect(200);
  await victim.post(`/api/me/complaints/${id}/messages`, { body: 'again' }).expect(201);
});

test('a sub-seller can complain about their reseller, the admin sees who they are under, and a manager cannot read complaints', async () => {
  const { api, agent, pool } = await harness();
  const reseller = await createUser(agent, 'the_reseller');
  const sub = await createUser(agent, 'the_sub');
  await pool.query('UPDATE users SET parent_id=$2 WHERE id=$1', [sub.id, reseller.id]);
  const subUser = await asUser(api, 'the_sub'), parent = await asUser(api, 'the_reseller');
  const { id } = (await subUser.post('/api/me/complaints', { body: 'My reseller kept my balance.' }).expect(201)).body;
  await parent.get(`/api/me/complaints/${id}`).expect(404);
  assert.equal((await agent.get('/api/admin/complaints').query({ q: 'the_reseller' }).expect(200)).body.data[0].parent_username, 'the_reseller');

  await write(agent, 'post', '/api/admin/managers', { username: 'helper_mgr', password: 'manager-pass-1' }).expect(201);
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'helper_mgr', password: 'manager-pass-1' }).expect(200)).body.token;
  await api.get('/api/admin/complaints').set('Authorization', `Bearer ${token}`).expect(403);
  await api.get(`/api/admin/complaints/${id}`).set('Authorization', `Bearer ${token}`).expect(403);
});

test('someone who is not signed in gives name, Telegram ID and phone, then chats with only their ticket secret', async () => {
  const { api, agent, pool } = await harness();
  const post = (path, body) => api.post(`/api/public/complaints${path}`).send(body);
  // All three details are needed before the chat starts.
  for (const missing of ['name', 'telegram', 'phone']) await post('/start', { ...GUEST, [missing]: '' }).expect(400);
  await post('/start', { ...GUEST, phone: 'call me' }).expect(400);
  const { token, number } = (await post('/start', GUEST).expect(201)).body;
  assert.match(token, /^ct_[0-9a-f]{64}$/);
  // Only a hash of the secret is stored.
  assert.equal((await pool.query('SELECT count(*) AS n FROM complaints WHERE guest_token_hash=$1', [token])).rows[0].n, '0');

  const row = (await agent.get('/api/admin/complaints').query({ q: '98765' }).expect(200)).body.data[0];
  assert.deepEqual([row.number, row.guest_name, row.guest_telegram, row.guest_phone, row.username], [String(number), 'Ravi Kumar', '@ravi_k', '+91 98765 43210', null]);
  await write(agent, 'post', `/api/admin/complaints/${row.id}/messages`, { body: 'Send me the payment screenshot on Telegram.' }).expect(201);

  const thread = (await post('/read', { token }).expect(200)).body;
  assert.deepEqual(thread.messages.map(m => m.body), ['A reseller took my money.', 'Send me the payment screenshot on Telegram.']);
  assert.equal(thread.id, undefined);            // the ticket's internal id is never handed out
  await post('/send', { token, body: 'Sent.' }).expect(201);

  // Without the right secret nothing can be read or written.
  const wrong = `ct_${'0'.repeat(64)}`;
  await post('/read', { token: wrong }).expect(404);
  await post('/send', { token: wrong, body: 'x' }).expect(404);
  await post('/read', {}).expect(400);
  await api.get('/api/public/complaints').expect(404);

  await write(agent, 'post', `/api/admin/complaints/${row.id}/status`, { status: 'closed' }).expect(200);
  assert.equal((await post('/read', { token }).expect(200)).body.status, 'closed');
  await post('/send', { token, body: 'more' }).expect(409);
});

test('complaints cannot be used to flood the admin', async () => {
  const { api, agent, pool } = await harness();
  await createUser(agent, 'loud_one');
  const user = await asUser(api, 'loud_one');
  await user.post('/api/me/complaints', { body: '   ' }).expect(400);
  await user.post('/api/me/complaints', { body: 'x'.repeat(COMPLAINT.bodyMax + 1) }).expect(400);
  let last;
  for (let i = 0; i < COMPLAINT.maxOpen; i++) last = (await user.post('/api/me/complaints', { body: `Complaint ${i}` }).expect(201)).body.id;
  await user.post('/api/me/complaints', { body: 'One too many' }).expect(409);
  for (let i = 1; i < COMPLAINT.burst; i++) await user.post(`/api/me/complaints/${last}/messages`, { body: `m${i}` }).expect(201);
  await user.post(`/api/me/complaints/${last}/messages`, { body: 'one more' }).expect(429);
  // The admin's own answers are never limited by it.
  await write(agent, 'post', `/api/admin/complaints/${last}/messages`, { body: 'ok' }).expect(201);

  // Guests: the number of open guest tickets is capped.
  await pool.query(`INSERT INTO complaints(id,guest_name,guest_telegram,guest_phone,guest_token_hash,subject)
    SELECT gen_random_uuid(),'n','t','123456','h'||g,'s' FROM generate_series(1,$1) g`, [COMPLAINT.guestOpenMax]);
  await api.post('/api/public/complaints/start').send(GUEST).expect(429);
});
