import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createProduct, createUser, closeAll, harness, REAL, write, mapUpstream, providerKeys } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const login = async (api, username, password = 'seller-pass') => (await api.post('/api/auth/login')
  .set('X-Session-Mode', 'bearer').send({ username, password }).expect(200)).body;
const asUser = (api, token) => Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method =>
  [method, (path, body) => { const call = api[method](path).set('Authorization', `Bearer ${token}`); return method === 'get' ? call : call.send(body ?? {}); }]));
const balance = async as => (await as.get('/api/me/overview').expect(200)).body.balance_cents;

async function family(start = 4) {
  const h = await harness({fetcher:providerKeys(['K-1','K-2','K-3'])});
  const parent = await createUser(h.agent, 'fam_parent', { startingBalance: '20' });
  await write(h.agent, 'put', '/api/admin/settings', { subseller_start_balance: start }).expect(200);
  const product = await createProduct(h.agent, { price: '5.00', keys: ['K-1', 'K-2', 'K-3'] });
  await mapUpstream(h.pool,product);
  const as = asUser(h.api, (await login(h.api, parent.username)).token);
  const child = (await as.post('/api/me/sub-sellers', { username: 'fam_child', password: 'child-pass' }).expect(201)).body;
  const kid = asUser(h.api, (await login(h.api, 'fam_child', 'child-pass')).token);
  return { ...h, parent, product, plan: product.plans[0], as, child, kid };
}

test('a sub-seller pays the default price and the seller earns the difference straight away', async () => {
  const { as, kid, child, plan } = await family();
  // No default yet: the sub-seller pays the normal price and there is no bonus.
  assert.equal((await kid.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents, 500);
  await as.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: plan.id, price: '4.99' }] }).expect(400);
  await as.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: plan.id, price: '6.50' }] }).expect(200);
  assert.equal((await kid.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents, 650);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '10', direction: 'give' }).expect(200);
  assert.equal(await balance(as), '600');
  const bought = (await kid.post('/api/me/purchase', { planId: plan.id }).expect(201)).body;
  assert.equal(bought.price_cents, 650);
  assert.equal(bought.balance_cents, '750');
  assert.equal(await balance(as), '750');
  const list = (await as.get('/api/me/sub-sellers').expect(200)).body;
  assert.equal(list.bonus_cents, '150');
  assert.equal(list.sub_keys, 1);
  assert.equal(list.max, 50);
  // The seller's home shows that bonus as profit (all time and today), and counts only their own keys.
  const home = (await as.get('/api/me/stats').expect(200)).body;
  assert.deepEqual([home.profitCents, home.profitTodayCents, home.totalKeys, home.keysToday], ['150', '150', 0, 0]);
  const kidHome = (await kid.get('/api/me/stats').expect(200)).body;
  assert.deepEqual([kidHome.profitCents, kidHome.profitTodayCents, kidHome.totalKeys, kidHome.keysToday], ['0', '0', 1, 1]);
  // Spent is what each paid for their own keys: the sub-seller's $6.50, nothing for the seller.
  assert.deepEqual([kidHome.spentCents, kidHome.spentTodayCents, home.spentCents, home.spentTodayCents], ['650', '650', '0', '0']);
  assert.equal(list.data[0].keys, 1);
  assert.equal(list.data[0].spent_cents, '650');
  assert.match((await as.get('/api/me/transactions').expect(200)).body.data[0].note, /^Sub-seller bonus:/);
});

test('a special price beats the default, and "Your price" charges the seller\'s own price with no bonus', async () => {
  const { as, kid, child, plan } = await family();
  await as.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: plan.id, price: '6.50' }] }).expect(200);
  await as.put(`/api/me/sub-sellers/${child.id}/prices`, { prices: [{ planId: plan.id, price: '4' }] }).expect(400);
  await as.put(`/api/me/sub-sellers/${child.id}/prices`, { prices: [{ planId: plan.id, price: '5.75' }] }).expect(200);
  assert.equal((await kid.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents, 575);
  await as.patch(`/api/me/sub-sellers/${child.id}`, { useParentPrice: true }).expect(200);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '6', direction: 'give' }).expect(200);
  const before = await balance(as);
  assert.equal((await kid.post('/api/me/purchase', { planId: plan.id }).expect(201)).body.price_cents, 500);
  assert.equal(await balance(as), before);
  assert.equal((await as.get('/api/me/sub-sellers').expect(200)).body.bonus_cents, '0');
});

test('balance only moves between the two wallets and never goes below zero', async () => {
  const { as, kid, child } = await family();
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '100', direction: 'give' }).expect(409);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '6', direction: 'give' }).expect(200);
  assert.equal(await balance(as), '1000');
  assert.equal(await balance(kid), '1000');
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '10.01', direction: 'take' }).expect(409);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '3', direction: 'take' }).expect(200);
  assert.equal(await balance(as), '1300');
  assert.equal(await balance(kid), '700');
});

test('a seller bans, re-opens, resets the password of and deletes only their own sub-sellers', async () => {
  const { api, agent, as, kid, child } = await family();
  const stranger = await createUser(agent, 'fam_stranger', { startingBalance: '5' });
  const other = asUser(api, (await login(api, stranger.username)).token);
  await other.patch(`/api/me/sub-sellers/${child.id}`, { status: 'banned' }).expect(404);
  await other.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '1', direction: 'take' }).expect(404);
  await other.delete(`/api/me/sub-sellers/${child.id}`).expect(404);
  // A sub-seller cannot manage sub-sellers, and starts with API and Add Funds closed.
  await kid.get('/api/me/sub-sellers/default-prices').expect(403);
  const row = (await as.get('/api/me/sub-sellers').expect(200)).body.data[0];
  assert.equal(row.api_enabled, false);
  assert.equal(row.can_add_funds, false);
  await kid.post('/api/me/deposits', { amount: '5', method: 'upi', reference: 'KID-UTR' }).expect(403);
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true, apiEnabled: true }).expect(200);
  await as.post(`/api/me/sub-sellers/${child.id}/password`, { password: 'fresh-pass' }).expect(200);
  await kid.get('/api/me/overview').expect(401);
  await login(api, 'fam_child', 'fresh-pass');
  await as.patch(`/api/me/sub-sellers/${child.id}`, { status: 'banned' }).expect(200);
  await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'fam_child', password: 'fresh-pass' }).expect(res => assert.notEqual(res.status, 200));
  await as.delete(`/api/me/sub-sellers/${child.id}`).expect(204);
  assert.equal(await balance(as), '2000');
  assert.equal((await as.get('/api/me/sub-sellers').expect(200)).body.total, 0);
});

test('a sub-seller with sales cannot be deleted', async () => {
  const { as, kid, child, plan } = await family(6);
  await kid.post('/api/me/purchase', { planId: plan.id }).expect(201);
  await as.delete(`/api/me/sub-sellers/${child.id}`).expect(409);
});

test('a saved price preset belongs to the seller: it survives deleting the sub-seller and fills another one', async () => {
  const { as, kid, child, plan, api, agent } = await family();
  await as.post('/api/me/sub-sellers/presets', { name: 'VIP Rates', prices: [{ planId: plan.id, price: '4.99' }] }).expect(400);
  await as.post('/api/me/sub-sellers/presets', { name: '  ', prices: [{ planId: plan.id, price: '6' }] }).expect(400);
  const preset = (await as.post('/api/me/sub-sellers/presets', { name: 'VIP Rates', prices: [{ planId: plan.id, price: '6.25' }] }).expect(201)).body;
  assert.equal(preset.plans, 1);
  // The same name again replaces the prices instead of making a second preset.
  await as.post('/api/me/sub-sellers/presets', { name: 'vip rates', prices: [{ planId: plan.id, price: '6.40' }] }).expect(201);
  let list = (await as.get('/api/me/sub-sellers/presets').expect(200)).body;
  assert.deepEqual(list.data.map(row => [row.id, row.name, row.plans]), [[preset.id, 'vip rates', 1]]);
  // Saving a preset changes nobody's price by itself.
  assert.equal((await kid.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents, 500);
  await as.delete(`/api/me/sub-sellers/${child.id}`).expect(204);
  const kept = (await as.get(`/api/me/sub-sellers/presets/${preset.id}`).expect(200)).body;
  assert.deepEqual(kept.prices, [{ plan_id: plan.id, price_cents: 640 }]);
  // A new sub-seller gets the preset's prices through the normal price save.
  const next = (await as.post('/api/me/sub-sellers', { username: 'fam_second', password: 'child-pass' }).expect(201)).body;
  await as.put(`/api/me/sub-sellers/${next.id}/prices`, { prices: kept.prices.map(row => ({ planId: row.plan_id, price: (row.price_cents / 100).toFixed(2) })) }).expect(200);
  const second = asUser(api, (await login(api, 'fam_second', 'child-pass')).token);
  assert.equal((await second.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents, 640);
  // Another seller can neither read nor delete it.
  const other = await createUser(agent, 'fam_other', { startingBalance: '20' });
  const stranger = asUser(api, (await login(api, other.username)).token);
  const refused = (await stranger.get(`/api/me/sub-sellers/presets/${preset.id}`)).status;
  assert.ok(refused === 403 || refused === 404);
  await as.delete(`/api/me/sub-sellers/presets/${preset.id}`).expect(204);
  list = (await as.get('/api/me/sub-sellers/presets').expect(200)).body;
  assert.equal(list.data.length, 0);
});

test('original price: the admin lets one seller pay the supplier price; their sub-seller never pays less, and a sub-seller cannot get it', async () => {
  const { agent, pool, parent, as, kid, child, plan } = await family();
  await pool.query('UPDATE product_plans SET cost_cents=320 WHERE id=$1', [plan.id]);
  const price = async who => (await who.get('/api/me/catalog').expect(200)).body.data[0].plans[0].price_cents;
  assert.equal(await price(as), 500);
  assert.equal((await write(agent, 'patch', `/api/admin/users/${parent.id}`, { atCost: true }).expect(200)).body.at_cost, true);
  assert.equal(await price(as), 320);
  const bought = (await as.post('/api/me/purchase', { planId: plan.id }).expect(201)).body;
  assert.equal(bought.price_cents, 320);
  // The sub-seller still pays the normal price; the seller earns the difference.
  assert.equal(await price(kid), 500);
  await write(agent, 'patch', `/api/admin/users/${child.id}`, { atCost: true }).expect(400);
  await write(agent, 'patch', `/api/admin/users/${parent.id}`, { atCost: false }).expect(200);
  assert.equal(await price(as), 500);
});

test('every preset has a code: whoever pastes it gets a copy of their own, and the copy is a snapshot', async () => {
  const { as, plan, api, agent } = await family();
  const preset = (await as.post('/api/me/sub-sellers/presets', { name: 'VIP Rates', prices: [{ planId: plan.id, price: '6.25' }] }).expect(201)).body;
  const other = await createUser(agent, 'fam_taker', { startingBalance: '20' });
  const taker = asUser(api, (await login(api, other.username)).token);
  // The code is there by itself and stays the same.
  const code = (await as.get('/api/me/sub-sellers/presets').expect(200)).body.data[0].share_code;
  assert.match(code, /^SP-[A-Z2-9]{10}$/);
  assert.equal((await as.get('/api/me/sub-sellers/presets').expect(200)).body.data[0].share_code, code);
  // A wrong code and a bot preset's code are refused.
  await taker.post('/api/me/sub-sellers/presets/import', { code: 'SP-AAAAAAAAAA' }).expect(404);
  await taker.post('/api/me/sub-sellers/presets/import', { code: 'BP-AAAAAAAAAA' }).expect(400);
  await taker.post('/api/me/sub-sellers/presets/import', { code: 'hello' }).expect(400);
  // The taker gets a copy with a code of its own; pasting again gives a second name.
  const copy = (await taker.post('/api/me/sub-sellers/presets/import', { code: ` ${code.toLowerCase()} ` }).expect(201)).body;
  assert.deepEqual([copy.name, copy.plans], ['VIP Rates', 1]);
  assert.deepEqual((await taker.get(`/api/me/sub-sellers/presets/${copy.id}`).expect(200)).body.prices, [{ plan_id: plan.id, price_cents: 625 }]);
  assert.equal((await taker.post('/api/me/sub-sellers/presets/import', { code }).expect(201)).body.name, 'VIP Rates (2)');
  const codes = (await taker.get('/api/me/sub-sellers/presets').expect(200)).body.data.map(row => row.share_code);
  assert.equal(new Set([...codes, code]).size, 3);
  // The owner's later change does not reach the copy, and a deleted preset's code stops working.
  await as.post('/api/me/sub-sellers/presets', { name: 'VIP Rates', prices: [{ planId: plan.id, price: '9' }] }).expect(201);
  assert.equal((await taker.get(`/api/me/sub-sellers/presets/${copy.id}`).expect(200)).body.prices[0].price_cents, 625);
  await as.delete(`/api/me/sub-sellers/presets/${preset.id}`).expect(204);
  await taker.post('/api/me/sub-sellers/presets/import', { code }).expect(404);
});

test('one default margin, a percentage or dollars, prices every product for all sub-sellers', async () => {
  const { as, kid, child, plan, agent } = await family();
  await createProduct(agent, { price: '2.00', keys: ['S-1'], name: 'Second Product' });
  const prices = async () => Object.fromEntries((await kid.get('/api/me/catalog').expect(200)).body.data.map(p => [p.name, p.plans[0].price_cents]));
  assert.deepEqual((await as.get('/api/me/sub-sellers/default-margin').expect(200)).body, { margin: null });
  // A margin is never negative and a percentage stops at 1000%.
  await as.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'pct', value: -1 } }).expect(400);
  await as.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'pct', value: 1001 } }).expect(400);
  // 10% on the seller's own price, on every product.
  await as.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'pct', value: 10 } }).expect(200);
  assert.deepEqual(await prices(), { 'Test Product': 550, 'Second Product': 220 });
  assert.deepEqual((await as.get('/api/me/sub-sellers').expect(200)).body.margin, { kind: 'pct', value: 10 });
  // A fixed amount in dollars replaces it: there is only one default margin.
  await as.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'fixed', value: 0.75 } }).expect(200);
  assert.deepEqual(await prices(), { 'Test Product': 575, 'Second Product': 275 });
  // The sale charges that price and the margin is the seller's bonus.
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '10', direction: 'give' }).expect(200);
  const bought = (await kid.post('/api/me/purchase', { planId: plan.id }).expect(201)).body;
  assert.equal(bought.price_cents, 575);
  assert.equal((await as.get('/api/me/sub-sellers').expect(200)).body.bonus_cents, '75');
  // A default price for one plan beats the margin, a special price beats both, and "Your price" has no margin.
  await as.put('/api/me/sub-sellers/default-prices', { prices: [{ planId: plan.id, price: '6.50' }] }).expect(200);
  assert.deepEqual(await prices(), { 'Test Product': 650, 'Second Product': 275 });
  await as.put(`/api/me/sub-sellers/${child.id}/prices`, { prices: [{ planId: plan.id, price: '5.25' }] }).expect(200);
  assert.equal((await prices())['Test Product'], 525);
  await as.patch(`/api/me/sub-sellers/${child.id}`, { useParentPrice: true }).expect(200);
  assert.deepEqual(await prices(), { 'Test Product': 500, 'Second Product': 200 });
  await as.patch(`/api/me/sub-sellers/${child.id}`, { useParentPrice: false }).expect(200);
  // Removing the margin puts the other products back on the normal price.
  await as.put('/api/me/sub-sellers/default-margin', { margin: null }).expect(200);
  assert.equal((await prices())['Second Product'], 200);
  // A sub-seller cannot set one.
  await kid.put('/api/me/sub-sellers/default-margin', { margin: { kind: 'pct', value: 5 } }).expect(403);
});
