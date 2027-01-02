import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { announceShop } from '../src/shop-news.js';
import { sellerCatalog } from '../src/routes/bot-shop.js';
import { createProduct, createUser, closeAll, harness, REAL, write } from './helper.js';

// Owner's rules of 2026-12-21: who is told about a price, who a notification can be sent to, special prices on every
// account type, Secure Access for the main admin, and the user's list of logged-in devices.
after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const bearer = (api, token) => {
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { token, get: path => auth(api.get(path)), ...Object.fromEntries(['post', 'put', 'patch'].map(m => [m, (path, body = {}) => auth(api[m](path)).send(body)])) };
};
const signIn = async (api, username, password = 'seller-pass', headers = {}) =>
  bearer(api, (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').set(headers).send({ username, password }).expect(200)).body.token);
const told = async user => (await user.get('/api/me/notifications').expect(200)).body.data.map(n => [n.title, n.body]);
const price = async who => (await who.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents;
const sellerCatalogNames = async (pool, userId) => (await sellerCatalog(pool, userId)).map(p => p.name).sort();
const tier = (pool, name, value) => pool.query('UPDATE users SET tier=$2 WHERE username=$1', [name, value]);

async function shop() {
  const h = await harness();
  const product = await createProduct(h.agent, { price: '5.00', resellerPrice: '4.00' });
  await announceShop(h.pool);   // the product is "new" once; from here only price moves are told
  return { ...h, product, plan: product.plans[0] };
}
async function withSub(h, parentName = 'the_seller') {
  const parent = await createUser(h.agent, parentName, { startingBalance: '20' });
  const seller = await signIn(h.api, parentName);
  const child = (await seller.post('/api/me/sub-sellers', { username: `${parentName}_sub`, password: 'child-pass' }).expect(201)).body;
  const sub = await signIn(h.api, child.username, 'child-pass');
  return { parent, seller, child, sub };
}

test('a shop price change is told to a sub-seller with the price THEY pay, never with the price their seller pays', async () => {
  const h = await shop();
  const { seller, sub, child, parent } = await withSub(h);
  await tier(h.pool, parent.username, 'reseller');       // the seller buys at $4.00, the sub-seller at the normal $5.00
  await announceShop(h.pool);
  const start = (await told(sub)).length;

  await h.pool.query('UPDATE product_plans SET price_cents=600,reseller_price_cents=450 WHERE id=$1', [h.plan.id]);
  assert.deepEqual(await announceShop(h.pool), { moved: 1, fresh: 0 });
  assert.deepEqual((await told(seller))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▲ Test Product · 1 Day: $4.00 → $4.50']);
  assert.equal(await price(sub), 600);
  // The sub-seller reads their own old and new price; the seller's $4.00 and $4.50 are nowhere in it.
  assert.deepEqual((await told(sub))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▲ Test Product · 1 Day: $5.00 → $6.00']);
  assert.equal((await told(sub)).length, start + 1);
  assert.doesNotMatch((await told(sub)).map(n => n[1]).join(' '), /\$4\.00|\$4\.50/);

  // Only the seller's price moves: the sub-seller pays what they paid, so they are told nothing.
  await h.pool.query('UPDATE product_plans SET reseller_price_cents=480 WHERE id=$1', [h.plan.id]);
  assert.deepEqual(await announceShop(h.pool), { moved: 1, fresh: 0 });
  assert.match((await told(seller))[0][1], /\$4\.50 → \$4\.80/);
  assert.equal((await told(sub)).length, start + 1);

  // The seller sets this sub-seller's price: the sub-seller is told, with their own old and new price.
  await seller.put(`/api/me/sub-sellers/${child.id}/prices`, { prices: [{ planId: h.plan.id, price: '7.50' }] }).expect(200);
  const news = await told(sub);
  assert.deepEqual(news[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▲ Test Product · 1 Day: $6.00 → $7.50']);
  assert.equal(news.length, start + 2);
  // Saving the same price again tells nobody.
  await seller.put(`/api/me/sub-sellers/${child.id}/prices`, { prices: [{ planId: h.plan.id, price: '7.50' }] }).expect(200);
  assert.equal((await told(sub)).length, start + 2);
  // A new default price does not change what this sub-seller pays (their special price wins): nothing is told.
  await seller.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: h.plan.id, price: '9.00' }] }).expect(200);
  assert.equal((await told(sub)).length, start + 2);
  // A shop move below their special price changes nothing for them either.
  await h.pool.query('UPDATE product_plans SET price_cents=650 WHERE id=$1', [h.plan.id]);
  await announceShop(h.pool);
  assert.equal((await told(sub)).length, start + 2);
  assert.equal(news[0][1].includes('special'), false);
});

test("the admin's special price for a seller tells each sub-seller only the price that sub-seller pays", async () => {
  const h = await shop();
  const { seller, sub, parent } = await withSub(h);
  await seller.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'fixed', value: 1 } }).expect(200);   // sub-sellers pay the seller's price + $1.00
  assert.equal(await price(sub), 600);
  const start = (await told(sub)).length;
  await write(h.agent, 'put', `/api/admin/users/${parent.id}/prices`, { planId: h.plan.id, price: '3.00' }).expect(200);
  assert.deepEqual((await told(seller))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▼ Test Product · 1 Day: $5.00 → $3.00']);
  assert.deepEqual((await told(sub))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▼ Test Product · 1 Day: $6.00 → $4.00']);
  assert.equal((await told(sub)).length, start + 1);
  assert.doesNotMatch((await told(sub)).map(n => n[1]).join(' '), /\$3\.00/);
});

test('a product new in the shop stays hidden from sub-sellers until their seller shows it', async () => {
  const h = await shop();
  const { seller, sub, child } = await withSub(h);
  const names = async who => (await who.get('/api/me/catalog').expect(200)).body.data.map(p => p.name).sort();
  const list = async () => (await seller.get('/api/me/sub-sellers/products').expect(200)).body.data.map(p => [p.name, p.shown, p.is_new]);
  // What was in the shop before stays shown.
  assert.deepEqual(await names(sub), ['Test Product']);
  assert.deepEqual(await list(), [['Test Product', true, false]]);

  const fresh = await createProduct(h.agent, { name: 'Brand New', price: '2.00' });
  assert.deepEqual(await announceShop(h.pool), { moved: 0, fresh: 1 });
  // The seller sees it, buys it and is told about it; the sub-seller sees nothing, is told nothing and cannot buy it.
  assert.deepEqual(await names(seller), ['Brand New', 'Test Product']);
  assert.equal((await told(seller))[0][1], '1 new product(s) in the shop.\n• Brand New');
  assert.deepEqual(await names(sub), ['Test Product']);
  assert.doesNotMatch((await told(sub)).map(n => n.join(' ')).join(' '), /Brand New/);
  await sub.post('/api/me/purchase', { planId: fresh.plans[0].id }).expect(404);
  await seller.post('/api/me/purchase', { planId: fresh.plans[0].id }).expect(201);
  assert.deepEqual(await sellerCatalogNames(h.pool, child.id), ['Test Product']);
  assert.deepEqual(await list(), [['Brand New', false, true], ['Test Product', true, false]]);
  // A price move on it is not told to the sub-seller either.
  await h.pool.query('UPDATE product_plans SET price_cents=250 WHERE id=$1', [fresh.plans[0].id]);
  await announceShop(h.pool);
  assert.doesNotMatch((await told(sub)).map(n => n.join(' ')).join(' '), /Brand New/);

  // The seller sets their margin and shows it: now it is in the sub-seller's shop at the sub-seller's price, and they are told it is new.
  await seller.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'fixed', value: 1 } }).expect(200);
  await seller.put('/api/me/sub-sellers/products', { items: [{ productId: fresh.id, shown: true }] }).expect(200);
  assert.deepEqual(await names(sub), ['Brand New', 'Test Product']);
  assert.deepEqual((await told(sub))[0], ['New products', '1 new product(s) in the shop.\n• Brand New']);
  assert.equal((await sub.get('/api/me/catalog').expect(200)).body.data.find(p => p.name === 'Brand New').plans[0].price_cents, 350);
  assert.deepEqual(await list(), [['Brand New', true, false], ['Test Product', true, false]]);
  // The seller can hide any product from their sub-sellers again; only a seller can, and only their own products.
  await seller.put('/api/me/sub-sellers/products', { items: [{ productId: h.product.id, shown: false }] }).expect(200);
  assert.deepEqual(await names(sub), ['Brand New']);
  await sub.put('/api/me/sub-sellers/products', { items: [{ productId: fresh.id, shown: true }] }).expect(403);
  await seller.put('/api/me/sub-sellers/products', { items: [{ productId: '00000000-0000-4000-8000-00000000abcd', shown: true }] }).expect(404);
});

test('a default price set by the seller is told to each sub-seller it changes, and to nobody else', async () => {
  const h = await shop();
  const { seller, sub } = await withSub(h);
  const outsider = await signIn(h.api, (await createUser(h.agent, 'outsider')).username);
  await announceShop(h.pool);
  const before = [(await told(sub)).length, (await told(seller)).length, (await told(outsider)).length];
  await seller.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: h.plan.id, price: '8.00' }] }).expect(200);
  assert.deepEqual((await told(sub))[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▲ Test Product · 1 Day: $5.00 → $8.00']);
  assert.deepEqual([(await told(seller)).length, (await told(outsider)).length], [before[1], before[2]]);
});

test('a special price is told to that one user as a plain price update, and a silent update tells nobody', async () => {
  const h = await shop();
  const target = await createUser(h.agent, 'one_user'); await createUser(h.agent, 'other_user');
  const [me, other] = [await signIn(h.api, 'one_user'), await signIn(h.api, 'other_user')];
  const set = body => write(h.agent, 'put', `/api/admin/users/${target.id}/prices`, { planId: h.plan.id, ...body }).expect(200);

  assert.equal((await set({ price: '3.50' })).body.notified, true);
  const news = await told(me);
  assert.deepEqual(news[0], ['Price update', 'Your price changed for 1 plan(s) in the shop.\n▼ Test Product · 1 Day: $5.00 → $3.50']);
  assert.doesNotMatch(news.map(n => n.join(' ')).join(' '), /special|custom|margin/i);
  assert.equal((await told(other)).length, 0);

  // Silent update: the price changes, nobody is told.
  assert.equal((await set({ price: '3.00', silent: true })).body.notified, false);
  assert.equal(await price(me), 300);
  assert.equal((await told(me)).length, 1);
  // The same price again changes nothing, so nothing is told.
  await set({ price: '3.00' });
  assert.equal((await told(me)).length, 1);
});

test('a silent product update announces nothing; the same change without it is announced', async () => {
  const h = await shop();
  await createUser(h.agent, 'buyer'); const buyer = await signIn(h.api, 'buyer');
  const plans = cents => [{ id: h.plan.id, label: '1 Day', price: cents, resellerPrice: '4.00' }];
  await write(h.agent, 'patch', `/api/admin/products/${h.product.id}`, { plans: plans('6.00'), silent: true }).expect(200);
  assert.deepEqual(await announceShop(h.pool), { moved: 0, fresh: 0 });
  assert.equal(await price(buyer), 600);
  assert.equal((await told(buyer)).length, 0);
  await write(h.agent, 'patch', `/api/admin/products/${h.product.id}`, { plans: plans('7.00') }).expect(200);
  assert.deepEqual(await announceShop(h.pool), { moved: 1, fresh: 0 });
  assert.match((await told(buyer))[0][1], /\$6\.00 → \$7\.00/);
});

test('a special price is charged on every account type, also while Original price is on', async () => {
  const h = await shop();
  await h.pool.query('UPDATE product_plans SET cost_cents=320,pro_price_cents=380 WHERE id=$1', [h.plan.id]);
  for (const [name, kind] of [['sp_user', 'user'], ['sp_reseller', 'reseller'], ['sp_pro', 'pro']]) {
    const user = await createUser(h.agent, name, { startingBalance: '20' }); await tier(h.pool, name, kind);
    const as = await signIn(h.api, name);
    await write(h.agent, 'put', `/api/admin/users/${user.id}/prices`, { planId: h.plan.id, price: '3.40', silent: true }).expect(200);
    assert.equal(await price(as), 340, kind);
    // Original price on: the special price is still the one charged.
    await write(h.agent, 'patch', `/api/admin/users/${user.id}`, { atCost: true }).expect(200);
    assert.equal(await price(as), 340, `${kind} at original price`);
    // Removing the special price brings the original price back.
    await write(h.agent, 'put', `/api/admin/users/${user.id}/prices`, { planId: h.plan.id, price: null, silent: true }).expect(200);
    assert.equal(await price(as), 320, `${kind} without a special price`);
  }
});

test('a notification can be sent to one kind of account only', async () => {
  const h = await harness();
  for (const name of ['n_user', 'n_reseller', 'n_pro', 'n_seller']) await createUser(h.agent, name, { startingBalance: '20' });
  await tier(h.pool, 'n_reseller', 'reseller'); await tier(h.pool, 'n_pro', 'pro');
  const seller = await signIn(h.api, 'n_seller');
  await seller.post('/api/me/sub-sellers', { username: 'n_sub', password: 'child-pass' }).expect(201);
  const people = { user: await signIn(h.api, 'n_user'), reseller: await signIn(h.api, 'n_reseller'), pro: await signIn(h.api, 'n_pro'), sub: await signIn(h.api, 'n_sub', 'child-pass') };
  const send = body => write(h.agent, 'post', '/api/admin/notifications', { body: 'Hello', ...body });
  const got = async () => Object.fromEntries(await Promise.all(Object.entries(people).map(async ([k, who]) => [k, (await told(who)).map(n => n[0])])));

  assert.equal((await send({ title: 'R', audience: 'reseller' }).expect(201)).body.recipients, 1);
  assert.equal((await send({ title: 'P', audience: 'pro' }).expect(201)).body.recipients, 1);
  assert.equal((await send({ title: 'S', audience: 'sub' }).expect(201)).body.recipients, 1);
  assert.equal((await send({ title: 'U', audience: 'user' }).expect(201)).body.recipients, 2);   // n_user and n_seller
  assert.deepEqual(await got(), { user: ['U'], reseller: ['R'], pro: ['P'], sub: ['S'] });
  assert.equal((await send({ title: 'A' }).expect(201)).body.recipients, 5);
  assert.deepEqual((await h.agent.get('/api/admin/notifications').expect(200)).body.data.map(n => n.audience), ['all', 'user', 'sub', 'pro', 'reseller']);
  // One user and a group together, or an unknown group, is refused.
  await send({ audience: 'everyone' }).expect(400);
  const one = (await h.pool.query("SELECT id FROM users WHERE username='n_user'")).rows[0].id;
  await send({ audience: 'pro', userId: one }).expect(400);
});

test('Secure Access: a one-time ticket opens the user\'s dashboard for the main admin only, and the user never sees that session', async () => {
  const h = await harness();
  const user = await createUser(h.agent, 'watched', { startingBalance: '5' });
  const me = await signIn(h.api, 'watched', 'seller-pass', { 'X-Client-UA': 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36', 'X-Client-IP': '203.0.113.9', 'X-Client-City': 'Pune', 'X-Client-Country': 'IN' });
  const open = () => write(h.agent, 'post', `/api/admin/users/${user.id}/secure-access`, {});
  const redeem = token => h.api.post('/api/auth/access').set('X-Session-Mode', 'bearer').send({ token });

  const ticket = (await open().expect(201)).body;
  assert.match(ticket.token, /^[a-f0-9]{64}$/); assert.equal(ticket.expiresIn, 60);
  // Only its hash is stored.
  assert.equal(Number((await h.pool.query('SELECT count(*) AS n FROM access_tokens WHERE token_hash=$1', [ticket.token])).rows[0].n), 0);
  await h.api.post('/api/auth/access').send({ token: ticket.token }).expect(403);   // a browser cannot use it
  const session = (await redeem(ticket.token).expect(200)).body;
  assert.equal(session.username, 'watched'); assert.equal(session.role, 'user');
  await redeem(ticket.token).expect(401);                                           // works once
  const asAdmin = bearer(h.api, session.token);
  assert.equal((await asAdmin.get('/api/me/overview').expect(200)).body.username, 'watched');
  await asAdmin.get('/api/admin/users').expect(403);                                // it is a user session, nothing more

  // The user sees their own sign-in only; the admin's session is not there, not even from inside it.
  const devices = (await me.get('/api/me/sessions').expect(200)).body.data;
  assert.equal(devices.length, 1);
  assert.deepEqual([devices[0].city, devices[0].country, devices[0].ip, devices[0].current], ['Pune', 'IN', '203.0.113.9', true]);
  assert.match(devices[0].user_agent, /Android 14/);
  assert.ok(devices[0].created_at && devices[0].last_seen_at);
  const seenByAdmin = (await asAdmin.get('/api/me/sessions').expect(200)).body.data;
  assert.equal(seenByAdmin.length, 1); assert.equal(seenByAdmin[0].current, false);
  assert.equal(JSON.stringify(devices).includes(session.token), false);
  // Password and 2FA are untouched, and the user's own session keeps working.
  const row = (await h.pool.query('SELECT totp_enabled FROM users WHERE id=$1', [user.id])).rows[0];
  assert.equal(row.totp_enabled, false);
  await signIn(h.api, 'watched');
  assert.equal((await me.get('/api/me/sessions').expect(200)).body.data.length, 2);

  // The admin closing a pop-up through Secure Access leaves it unread for the user.
  await write(h.agent, 'post', '/api/admin/notifications', { body: 'For you', userId: user.id }).expect(201);
  const copy = (await asAdmin.get('/api/me/notifications').expect(200)).body.data[0];
  await asAdmin.post(`/api/me/notifications/${copy.id}/read`).expect(200);
  assert.equal((await me.get('/api/me/notifications').expect(200)).body.unread, 1);

  // An expired ticket, a banned account, a manager and a shop user are all refused.
  const late = (await open().expect(201)).body.token;
  await h.pool.query("UPDATE access_tokens SET expires_at=now() - interval '1 second'");
  await redeem(late).expect(401);
  await me.post(`/api/admin/users/${user.id}/secure-access`).expect(403);
  await write(h.agent, 'post', '/api/admin/managers', { username: 'helper', password: 'manager-pass-1' }).expect(201);
  await h.pool.query("UPDATE managers SET permissions='[\"users\",\"balances\"]' WHERE username='helper'");
  const manager = bearer(h.api, (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'helper', password: 'manager-pass-1' }).expect(200)).body.token);
  await manager.post(`/api/admin/users/${user.id}/secure-access`).expect(403);
  const fresh = (await open().expect(201)).body.token;
  await write(h.agent, 'patch', `/api/admin/users/${user.id}`, { status: 'banned', banReason: 'test' }).expect(200);
  await redeem(fresh).expect(409);
  await open().expect(409);
  // Both steps are in the admin's log.
  const log = (await h.pool.query("SELECT action,actor FROM admin_logs WHERE action LIKE 'secure_access%' ORDER BY id")).rows;
  assert.deepEqual(log.slice(0, 2), [{ action: 'secure_access', actor: 'admin' }, { action: 'secure_access_open', actor: 'admin' }]);
});

test('maintenance locks managers out as well as shop users; the main admin keeps working', async () => {
  const h = await harness();
  await write(h.agent, 'post', '/api/admin/managers', { username: 'helper', password: 'manager-pass-1' }).expect(201);
  await h.pool.query("UPDATE managers SET permissions='[\"users\"]' WHERE username='helper'");
  const manager = await signIn(h.api, 'helper', 'manager-pass-1');
  await manager.get('/api/admin/users').expect(200);
  await write(h.agent, 'put', '/api/admin/settings', { maintenance_on: true, maintenance_message: 'Back soon' }).expect(200);
  assert.equal((await manager.get('/api/admin/users').expect(503)).body.error, 'Back soon');
  await h.agent.get('/api/admin/users').expect(200);
  await write(h.agent, 'put', '/api/admin/settings', { maintenance_on: false }).expect(200);
  await manager.get('/api/admin/users').expect(200);
});
