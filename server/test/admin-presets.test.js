import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, createProduct, createUser, harness, ORIGIN, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const P = '/api/admin/presets';
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const telegram = async () => ({ ok: true, json: async () => ({ ok: true, result: { is_bot: true, username: 'my_shop_bot' } }) });
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body) };
};
const tiers = async (pool, name) => { const r = (await pool.query('SELECT pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name=$1', [name])).rows[0];
  return [r.price_cents, r.reseller_price_cents, r.pro_price_cents].map(v => (v === null ? null : Number(v))); };
const save = (agent, kind, name, prices, extra = {}) => write(agent, 'post', P, { kind, name, prices, ...extra });
const list = async agent => (await agent.get(P).expect(200)).body.presets;

test('a User, Reseller and Pro Reseller preset each set only their own price, in one tap', async () => {
  const { agent, pool } = await harness();
  await createProduct(agent, { name: 'Alpha', price: '5.00', resellerPrice: '4.00', keys: [] });
  const row = { product: 'Alpha', label: '1 Day' };
  const user = (await save(agent, 'user', 'Sale', [{ ...row, price: 450 }]).expect(201)).body;
  const reseller = (await save(agent, 'reseller', 'Sale', [{ ...row, price: 350 }]).expect(201)).body;   // the same name in another type is another preset
  const pro = (await save(agent, 'pro', 'Sale', [{ ...row, price: 300 }]).expect(201)).body;
  assert.equal(new Set([user.id, reseller.id, pro.id]).size, 3);
  assert.deepEqual(await tiers(pool, 'Alpha'), [500, 400, null]);                      // saving a preset changes no price
  assert.deepEqual((await write(agent, 'post', `${P}/${reseller.id}/apply`, {}).expect(200)).body, { ok: true, set: 1, missing: 0, below_cost: 0 });
  assert.deepEqual(await tiers(pool, 'Alpha'), [500, 350, null]);
  await write(agent, 'post', `${P}/${user.id}/apply`, {}).expect(200);
  await write(agent, 'post', `${P}/${pro.id}/apply`, {}).expect(200);
  assert.deepEqual(await tiers(pool, 'Alpha'), [450, 350, 300]);
  // The plans the editor shows carry the shop's prices of this moment.
  const plans = (await agent.get(`${P}/plans`).expect(200)).body.plans;
  assert.deepEqual(plans.map(p => [p.product, p.label, p.price_cents, p.reseller_price_cents, p.pro_price_cents]), [['Alpha', '1 Day', 450, 350, 300]]);
});

test('a shop preset never prices below cost, keeps a plan that is not in the shop, and finds it again by name', async () => {
  const { agent, pool } = await harness();
  const first = await createProduct(agent, { name: 'Beta', price: '5.00', keys: [] });
  await pool.query('UPDATE product_plans SET cost_cents=400 WHERE id=$1', [first.plans[0].id]);
  const preset = (await save(agent, 'user', 'Low', [{ product: ' beta ', label: '1 DAY', price: 399 }, { product: 'Gone', label: '7 Days', price: 900 }]).expect(201)).body;
  assert.deepEqual((await list(agent)).map(p => [p.plans, p.live]), [[2, 1]]);
  assert.deepEqual((await write(agent, 'post', `${P}/${preset.id}/apply`, {}).expect(200)).body, { ok: true, set: 0, missing: 1, below_cost: 1 });
  assert.equal((await tiers(pool, 'Beta'))[0], 500);
  // Changing the preset keeps its id; the product is deleted and comes back with a new plan id.
  await save(agent, 'user', 'Low', [{ product: 'Beta', label: '1 Day', price: 400 }], { id: preset.id }).expect(201);
  await agent.delete(`/api/admin/products/${first.id}`).set('Origin', ORIGIN).expect(204);
  await createProduct(agent, { name: 'Beta', price: '9.00', keys: [] });
  assert.equal((await write(agent, 'post', `${P}/${preset.id}/apply`, {}).expect(200)).body.set, 1);
  assert.equal((await tiers(pool, 'Beta'))[0], 400);
});

test('saving: a name replaces the preset of that type, an empty or wrong list is refused, and only the main admin may use presets', async () => {
  const { api, agent } = await harness();
  const row = { product: 'Alpha', label: '1 Day' };
  const one = (await save(agent, 'sub', 'VIP', [{ ...row, price: 625 }]).expect(201)).body;
  const again = (await save(agent, 'sub', 'vip', [{ ...row, price: 700 }]).expect(201)).body;
  assert.deepEqual([again.id, again.replaced], [one.id, true]);
  assert.deepEqual((await agent.get(`${P}/${one.id}`).expect(200)).body.prices, [{ product: 'Alpha', label: '1 Day', price: 700, reseller: 0 }]);
  await save(agent, 'sub', 'Empty', [{ ...row, price: 0 }]).expect(400);
  await save(agent, 'sub', 'Bad', [{ ...row, price: 1.5 }]).expect(400);
  await save(agent, 'nope', 'Bad', [{ ...row, price: 1 }]).expect(400);
  await save(agent, 'user', 'Other type', [{ ...row, price: 1 }], { id: one.id }).expect(400);
  // Only a shop preset is put on the shop, and only a bot preset can be official.
  await write(agent, 'post', `${P}/${one.id}/apply`, {}).expect(400);
  await write(agent, 'patch', `${P}/${one.id}`, { official: true }).expect(400);
  // A manager and a shop user are refused.
  await write(agent, 'post', '/api/admin/managers', { username: 'helper_one', password: 'manager-pass-1' }).expect(201);
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'helper_one', password: 'manager-pass-1' }).expect(200)).body.token;
  await api.get(P).set('Authorization', `Bearer ${token}`).expect(403);
  await createUser(agent, 'shop_one');
  const seller = await signIn(api, 'shop_one');
  await seller.get(P).expect(403);
  await write(agent, 'delete', `${P}/${one.id}`).expect(204);
  assert.deepEqual(await list(agent), []);
});

test('a sub-seller preset has an SP- code: a seller who pastes it gets a copy with the plans of their shop', async () => {
  const { api, agent } = await harness();
  const product = await createProduct(agent, { name: 'Alpha', price: '5.00', keys: [] });
  await createUser(agent, 'shop_one');
  const preset = (await save(agent, 'sub', 'VIP Rates', [{ product: 'alpha', label: '1 day', price: 625 }, { product: 'Gone', label: '7 Days', price: 900 }]).expect(201)).body;
  const code = (await list(agent))[0].share_code;
  assert.match(code, /^SP-[A-HJ-NP-Z2-9]{10}$/);
  const seller = await signIn(api, 'shop_one');
  const copy = (await seller.post('/api/me/sub-sellers/presets/import', { code }).expect(201)).body;
  assert.deepEqual([copy.name, copy.plans], ['VIP Rates', 1]);
  assert.deepEqual((await seller.get(`/api/me/sub-sellers/presets/${copy.id}`).expect(200)).body.prices, [{ plan_id: product.plans[0].id, price_cents: 625 }]);
  // The code stays the same when the preset is changed, and stops working when it is deleted.
  await save(agent, 'sub', 'VIP Rates', [{ product: 'Alpha', label: '1 Day', price: 700 }], { id: preset.id }).expect(201);
  assert.equal((await list(agent))[0].share_code, code);
  await write(agent, 'delete', `${P}/${preset.id}`).expect(204);
  await seller.post('/api/me/sub-sellers/presets/import', { code }).expect(404);
});

test('an official bot preset shows in every bot and Use sets its prices, never below what the bot owner pays', async () => {
  const { api, agent } = await harness({ fetcher: telegram });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  const product = await createProduct(agent, { name: 'Alpha', price: '2.00' });       // costs the bot owner ₹50 ($2.00 x ₹25)
  const hosting = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(api, 'shop_one');
  const bot = (await as.post('/api/me/hosting/bots', { planId: hosting.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'official-1' }).expect(201)).body.bot;
  const base = `/api/me/hosting/bots/${bot.id}`;
  const plan = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  const preset = (await save(agent, 'bot', 'Official rates', [{ product: 'Alpha', label: '1 Day', price: 8000, reseller: 4000 }, { product: 'Gone', label: '7 Days', price: 9000 }]).expect(201)).body;
  assert.match((await list(agent))[0].share_code, /^BP-/);
  // Not official yet: no bot owner sees it or can use it.
  assert.deepEqual((await as.get(`${base}/ctl/presets`).expect(200)).body.official, []);
  await as.post(`${base}/ctl/presets/official/${preset.id}/apply`, {}).expect(404);
  await write(agent, 'patch', `${P}/${preset.id}`, { official: true }).expect(200);
  assert.deepEqual((await as.get(`${base}/ctl/presets`).expect(200)).body.official, [{ id: preset.id, name: 'Official rates', plans: 1 }]);
  // ₹80 user price is set; the ₹40 reseller price is below the owner's ₹50 cost and is raised to it.
  assert.deepEqual((await as.post(`${base}/ctl/presets/official/${preset.id}/apply`, {}).expect(200)).body, { ok: true, set: 1, missing: 1, raised: 1 });
  assert.deepEqual([(await plan()).price, (await plan()).reseller_price], [80, 50]);
  assert.equal(product.plans.length, 1);
  // Switched off again, it is gone from the bots; prices already set stay.
  await write(agent, 'patch', `${P}/${preset.id}`, { official: false }).expect(200);
  assert.deepEqual((await as.get(`${base}/ctl/presets`).expect(200)).body.official, []);
  await as.post(`${base}/ctl/presets/official/${preset.id}/apply`, {}).expect(404);
  assert.equal((await plan()).price, 80);
});
