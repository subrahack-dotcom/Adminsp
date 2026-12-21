import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, createProduct, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const P = '/api/admin/price-presets';
const prices = async (pool, name) => { const r = (await pool.query('SELECT pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents,pl.bot_price_paise,pl.bot_reseller_price_paise FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name=$1', [name])).rows[0];
  return [r.price_cents, r.reseller_price_cents, r.pro_price_cents, r.bot_price_paise, r.bot_reseller_price_paise].map(v => (v === null ? null : Number(v))); };
const plan = (price, resellerPrice = null, proPrice = null) => ({ label: '1 Day', price, resellerPrice, proPrice });

test('one master preset keeps User, Reseller, Pro Reseller and both default bot prices, and is tagged active', async () => {
  const { agent, pool } = await harness();
  const product = (await write(agent, 'post', '/api/admin/products', { name: 'Alpha', plans: [plan('5.00', '4.00', '3.00')] }).expect(201)).body;
  await pool.query('UPDATE product_plans SET bot_price_paise=45000,bot_reseller_price_paise=40000 WHERE id=$1', [product.plans[0].id]);
  const saved = (await write(agent, 'post', P, { name: 'Normal rates' }).expect(201)).body;
  assert.equal(saved.plans, 1);
  // Prices change afterwards (a sale, a typing mistake) ...
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { plans: [{ id: product.plans[0].id, ...plan('9.00', '8.00', '7.00') }] }).expect(200);
  await pool.query('UPDATE product_plans SET bot_price_paise=1,bot_reseller_price_paise=1 WHERE id=$1', [product.plans[0].id]);
  // ... and one tap puts all five back.
  const used = (await write(agent, 'post', `${P}/${saved.id}/apply`, {}).expect(200)).body;
  assert.deepEqual([used.set, used.missing, used.below_cost], [1, 0, 0]);
  assert.deepEqual(await prices(pool, 'Alpha'), [500, 400, 300, 45000, 40000]);
  const list = (await agent.get(P).expect(200)).body;
  assert.equal(list.active.name, 'Normal rates');
  assert.deepEqual(list.presets.map(p => [p.name, p.plans, p.live]), [['Normal rates', 1, 1]]);
});

test('a preset survives its product being deleted and connects again by product and plan name', async () => {
  const { agent, pool } = await harness();
  const first = await createProduct(agent, { name: 'Beta', price: '5.00', resellerPrice: '4.00', keys: [] });
  const saved = (await write(agent, 'post', P, { name: 'VIP' }).expect(201)).body;
  await agent.delete(`/api/admin/products/${first.id}`).set('Origin', 'https://admin.example.test').expect(204);
  let list = (await agent.get(P).expect(200)).body;
  assert.deepEqual(list.presets.map(p => [p.plans, p.live]), [[1, 0]]);          // kept, just not connected to a plan right now
  // The product comes back under the same name (case and spaces do not matter) with other prices and a new plan id.
  const again = await createProduct(agent, { name: ' beta ', price: '9.00', keys: [] });
  assert.notEqual(again.plans[0].id, first.plans[0].id);
  list = (await agent.get(P).expect(200)).body;
  assert.deepEqual(list.presets.map(p => [p.plans, p.live]), [[1, 1]]);
  await write(agent, 'post', `${P}/${saved.id}/apply`, {}).expect(200);
  assert.deepEqual((await prices(pool, 'beta')).slice(0, 2), [500, 400]);
});

test('a supplier Load keeps the active preset; a preset price below cost is never used; applying margins ends the preset', async () => {
  const items = [{ product_id: '62', product_name: 'Gamma', duration: '1 Day', price_usd: 2 }];
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: items } }) });
  const { agent, pool } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.example/api/v1', token: 'test-provider-key', markupPct: 50, markupFixed: 0 }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Gamma'] }).expect(200);
  assert.equal((await prices(pool, 'Gamma'))[0], 300);                              // cost $2 + 50%
  const product = (await agent.get('/api/admin/products').expect(200)).body.data[0];
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { plans: [{ id: product.plans[0].id, label: '1 Day', price: '4.50', resellerPrice: '4.00', proPrice: null, sourcePlanId: '62' }] }).expect(200);
  const saved = (await write(agent, 'post', P, { name: 'Mine' }).expect(201)).body;
  // A new Load would price by margin again; the active preset puts its prices back.
  const loaded = (await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Gamma'] }).expect(200)).body;
  assert.equal(loaded.preset, 1);
  assert.deepEqual((await prices(pool, 'Gamma')).slice(0, 2), [450, 400]);
  // The supplier's cost rises above the preset's price: the shop never sells below cost, so the margin price stays.
  items[0].price_usd = 6;
  assert.equal((await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Gamma'] }).expect(200)).body.preset, undefined);
  assert.equal((await prices(pool, 'Gamma'))[0], 900);
  assert.equal((await write(agent, 'post', `${P}/${saved.id}/apply`, {}).expect(200)).body.below_cost, 1);
  // Apply margins hands the prices back to the margins.
  await write(agent, 'post', '/api/admin/sources/upstream/apply-margins', {}).expect(200);
  assert.equal((await agent.get(P).expect(200)).body.active, null);
});

test('Products can be listed and bulk-deleted by key source', async () => {
  const { agent, pool } = await harness();
  await createProduct(agent, { name: 'Own One', keys: [] });
  const parent = await createProduct(agent, { name: 'Parent One', keys: [] });
  const banti = await createProduct(agent, { name: 'Banti One', keys: [] });
  await pool.query("UPDATE products SET source='upstream' WHERE id=$1", [parent.id]);
  await pool.query("UPDATE products SET source='bantibhaiya' WHERE id=$1", [banti.id]);
  const names = async source => (await agent.get('/api/admin/products').query(source ? { source } : {}).expect(200)).body.data.map(p => p.name).sort();
  assert.deepEqual(await names('upstream'), ['Parent One']);
  assert.deepEqual(await names('bantibhaiya'), ['Banti One']);
  assert.deepEqual(await names('stock'), ['Own One']);
  assert.equal((await names()).length, 3);
  await agent.get('/api/admin/products').query({ source: 'nowhere' }).expect(400);
  // "Select all" with a filter deletes only that source.
  assert.equal((await write(agent, 'post', '/api/admin/products/bulk-delete', { all: true, source: 'bantibhaiya' }).expect(200)).body.deleted, 1);
  assert.deepEqual(await names(), ['Own One', 'Parent One']);
});

test('a seller preset keeps a price whose plan was deleted and finds the plan again by name', async () => {
  const { agent, pool } = await harness();
  const product = await createProduct(agent, { name: 'Delta', price: '5.00', keys: [] });
  const presetId = '11111111-1111-4111-8111-111111111111';
  const user = (await write(agent, 'post', '/api/admin/users', { username: 'seller_one', password: 'seller-pass' }).expect(201)).body;
  await pool.query('INSERT INTO sub_price_presets(id,user_id,name) VALUES ($1,$2,$3)', [presetId, user.id, 'Sub VIP']);
  await pool.query('INSERT INTO sub_price_preset_prices(preset_id,plan_id,price_cents,product_name,plan_label) VALUES ($1,$2,700,$3,$4)', [presetId, product.plans[0].id, 'Delta', '1 Day']);
  await agent.delete(`/api/admin/products/${product.id}`).set('Origin', 'https://admin.example.test').expect(204);
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM sub_price_preset_prices WHERE preset_id=$1', [presetId])).rows[0].n), 1);
  const again = await createProduct(agent, { name: 'Delta', price: '6.00', keys: [] });
  const { relinkPresetPrices } = await import('../src/master-presets.js');
  await relinkPresetPrices(pool, 'sub_price_preset_prices');
  assert.equal((await pool.query('SELECT plan_id FROM sub_price_preset_prices WHERE preset_id=$1', [presetId])).rows[0].plan_id, again.plans[0].id);
});

test('the Load pop-up list carries each plan\'s original cost', async () => {
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [{ product_id: '7', product_name: 'Omega', duration: '7 days', price_usd: 2.5 }] } }) });
  const { agent } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.example/api/v1', token: 'test-provider-key' }).expect(200);
  const body = (await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body;
  assert.equal(body.prices.Omega[0].cost, 250);
});
