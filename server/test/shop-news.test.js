import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { announceShop } from '../src/shop-news.js';
import { drainPush, pushPayload } from '../src/push.js';
import { createProduct, createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body) };
};
const told = async user => (await user.get('/api/me/notifications').expect(200)).body.data.map(n => [n.title, n.body]);
const tier = (pool, name, value) => pool.query('UPDATE users SET tier=$2 WHERE username=$1', [name, value]);

test('every user is told when the price of their own role goes up or down, and only then', async () => {
  const { api, agent, pool } = await harness();
  await createUser(agent, 'plain_user'); await createUser(agent, 'a_reseller'); await createUser(agent, 'a_pro');
  const special = await createUser(agent, 'own_price'); await createUser(agent, 'banned_one');
  await tier(pool, 'a_reseller', 'reseller'); await tier(pool, 'a_pro', 'pro');
  await pool.query("UPDATE users SET status='banned' WHERE username='banned_one'");
  const product = await createProduct(agent, { price: '5.00', resellerPrice: '4.00' });
  const plan = product.plans[0].id;
  await pool.query('INSERT INTO custom_prices(user_id,plan_id,price_cents) VALUES ($1,$2,350)', [special.id, plan]);
  const [user, reseller, pro, own] = await Promise.all(['plain_user', 'a_reseller', 'a_pro', 'own_price'].map(n => signIn(api, n)));

  // The first look tells about the new product only; its prices are just remembered.
  assert.deepEqual(await announceShop(pool), { moved: 0, fresh: 1 });
  assert.deepEqual(await told(user), [['New products', '1 new product(s) in the shop.\n• Test Product']]);
  assert.deepEqual(await announceShop(pool), { moved: 0, fresh: 0 });

  // Only the normal price goes up: users are told, resellers and pro resellers (who pay the reseller price) are not.
  await pool.query('UPDATE product_plans SET price_cents=600 WHERE id=$1', [plan]);
  assert.deepEqual(await announceShop(pool), { moved: 1, fresh: 0 });
  assert.deepEqual((await told(user))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▲ Test Product · 1 Day: $5.00 → $6.00']);
  assert.equal((await told(reseller)).length, 1); assert.equal((await told(pro)).length, 1);
  assert.equal((await told(own)).length, 1);   // pays their own $3.50 whatever the shop price is

  // The reseller price goes down: resellers and pro resellers are told, users are not.
  await pool.query('UPDATE product_plans SET reseller_price_cents=300 WHERE id=$1', [plan]);
  await announceShop(pool);
  assert.deepEqual((await told(reseller))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▼ Test Product · 1 Day: $4.00 → $3.00']);
  assert.deepEqual((await told(pro))[0][1], 'Your price changed for 1 plan(s) in the shop.\n▼ Test Product · 1 Day: $4.00 → $3.00');
  assert.equal((await told(user)).length, 2);

  // A pro price of its own from now on: only pro resellers are told.
  await pool.query('UPDATE product_plans SET pro_price_cents=250 WHERE id=$1', [plan]);
  await announceShop(pool);
  assert.match((await told(pro))[0][1], /▼ Test Product · 1 Day: \$3\.00 → \$2\.50/);
  assert.equal((await told(reseller)).length, 2);
  // Nothing moved: nobody is told again. A banned user was never told anything.
  assert.deepEqual(await announceShop(pool), { moved: 0, fresh: 0 });
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM user_notices c JOIN users u ON u.id=c.user_id WHERE u.username='banned_one'")).rows[0].n), 0);
  // The admin's "sent" list holds only what the admin wrote.
  assert.equal((await agent.get('/api/admin/notifications').expect(200)).body.data.length, 0);
});

test('a new product is told to everyone once it is on sale; a hidden, switched off or disabled one is not told', async () => {
  const { api, agent, pool } = await harness();
  const blind = await createUser(agent, 'cannot_see'); await createUser(agent, 'sees_all');
  const [hiddenFrom, all] = await Promise.all(['cannot_see', 'sees_all'].map(n => signIn(api, n)));
  const off = await createProduct(agent, { name: 'Switched Off' });
  await write(agent, 'patch', `/api/admin/products/${off.id}`, { active: false }).expect(200);
  const secret = await createProduct(agent, { name: 'Secret' });
  await pool.query('INSERT INTO hidden_products(user_id,product_id) VALUES ($1,$2)', [blind.id, secret.id]);
  await createProduct(agent, { name: 'Alpha' });

  assert.deepEqual(await announceShop(pool), { moved: 0, fresh: 2 });
  assert.deepEqual(await told(all), [['New products', '2 new product(s) in the shop.\n• Alpha\n• Secret']]);
  assert.deepEqual(await told(hiddenFrom), [['New products', '1 new product(s) in the shop.\n• Alpha']]);

  // A price move of the hidden product is not told to the user it is hidden from; a move while switched off is told to nobody.
  await pool.query('UPDATE product_plans SET price_cents=900 WHERE product_id = ANY($1::uuid[])', [[secret.id, off.id]]);
  assert.deepEqual(await announceShop(pool), { moved: 1, fresh: 0 });
  assert.equal((await told(all)).length, 2); assert.equal((await told(hiddenFrom)).length, 1);

  // Switched on later: now it is new for everyone, with its price of today and no "price update".
  await write(agent, 'patch', `/api/admin/products/${off.id}`, { active: true }).expect(200);
  assert.deepEqual(await announceShop(pool), { moved: 0, fresh: 1 });
  assert.deepEqual((await told(hiddenFrom))[0], ['New products', '1 new product(s) in the shop.\n• Switched Off']);
});

test('a notification is pushed once to the browsers its owner allowed, and a browser that left is forgotten', async () => {
  const { api, agent, pool } = await harness();
  const target = await createUser(agent, 'push_me'); await createUser(agent, 'no_push');
  const me = await signIn(api, 'push_me'), other = await signIn(api, 'no_push');
  const device = n => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, p256dh: 'BPublicKey_-', auth: 'authKey_-' });
  const key = (await me.get('/api/me/notifications/push').expect(200)).body.key;
  assert.match(key, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal((await agent.get('/api/admin/inbox/push').expect(200)).body.key, key);   // one key pair, kept in the database

  // Only real push services are accepted: the server never calls an address a user made up.
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x'])
    await me.post('/api/me/notifications/push', { ...device(1), endpoint }).expect(400);
  await me.post('/api/me/notifications/push', device(1)).expect(201);
  await me.post('/api/me/notifications/push', device(1)).expect(201);   // allowing twice keeps one row
  await me.post('/api/me/notifications/push', device(2)).expect(201);
  await write(agent, 'post', '/api/admin/inbox/push', device(3)).expect(201);
  assert.equal((await me.post('/api/me/notifications/push/check', { endpoint: device(1).endpoint }).expect(200)).body.on, true);
  assert.equal((await other.post('/api/me/notifications/push/check', { endpoint: device(1).endpoint }).expect(200)).body.on, false);
  await other.post('/api/me/notifications/push/off', { endpoint: device(1).endpoint }).expect(200);   // not theirs: stays
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM push_subscriptions')).rows[0].n), 3);

  const calls = [];
  const send = async (sub, payload) => { calls.push([sub.endpoint.split('-').pop(), JSON.parse(payload)]); if (sub.endpoint.endsWith('-2')) throw Object.assign(new Error('gone'), { statusCode: 410 }); };
  // One for everyone (two users), one for the main admin's own bell.
  await write(agent, 'post', '/api/admin/notifications', { title: 'Sale', body: 'Prices are lower today.' }).expect(201);
  await pool.query("INSERT INTO notices(id,title,body,to_all,to_username,recipients,created_by,auto) VALUES ('00000000-0000-4000-8000-000000000001','Price update: Parent Shop','x',false,'admin',1,'auto',true)");
  await pool.query("INSERT INTO user_notices(notice_id,user_id,for_admin) VALUES ('00000000-0000-4000-8000-000000000001',NULL,true)");
  assert.equal(await drainPush(pool, send), 2);
  assert.deepEqual(calls.map(c => [c[0], c[1].title, c[1].body]).sort(), [['1', 'Sale', 'Prices are lower today.'], ['2', 'Sale', 'Prices are lower today.'], ['3', 'Price update: Parent Shop', 'x']]);
  // Pushed once only, and the browser that answered "gone" is no longer kept.
  assert.equal(await drainPush(pool, send), 0); assert.equal(calls.length, 3);
  assert.equal((await me.post('/api/me/notifications/push/check', { endpoint: device(2).endpoint }).expect(200)).body.on, false);

  // Switched off: the next notification is not pushed there. Deleting the user removes their browsers too.
  await me.post('/api/me/notifications/push/off', { endpoint: device(1).endpoint }).expect(200);
  await write(agent, 'post', '/api/admin/notifications', { body: 'Second', userId: target.id }).expect(201);
  assert.equal(await drainPush(pool, send), 0); assert.equal(calls.length, 3);

  // The admin's switch: while it is off nothing is pushed to anybody, and turning it on again does not ring for what was missed.
  await me.post('/api/me/notifications/push', device(1)).expect(201);   // allowed again, so there is a browser to ring
  assert.equal((await agent.get('/api/admin/settings').expect(200)).body.push_on, true);
  await write(agent, 'put', '/api/admin/settings', { push_on: false }).expect(200);
  await write(agent, 'post', '/api/admin/notifications', { title: 'Quiet', body: 'Not pushed.' }).expect(201);
  assert.equal(await drainPush(pool, send), 0); assert.equal(calls.length, 3);
  await write(agent, 'put', '/api/admin/settings', { push_on: true }).expect(200);
  assert.equal(await drainPush(pool, send), 0); assert.equal(calls.length, 3);
  await write(agent, 'post', '/api/admin/notifications', { title: 'Loud', body: 'Pushed again.' }).expect(201);
  assert.equal(await drainPush(pool, send), 1); assert.equal(calls.at(-1)[1].title, 'Loud');
});

nodeTest('a long notification is cut for the push, and one without a title still gets one', () => {
  const long = JSON.parse(pushPayload({ title: '', body: 'x'.repeat(900) }, 7));
  assert.equal(long.title, 'Notification'); assert.equal(long.body.length, 240); assert.ok(long.body.endsWith('…')); assert.equal(long.tag, 'notice-7');
  assert.equal(JSON.parse(pushPayload({ title: 'Sale', body: 'short' }, 1)).body, 'short');
});
