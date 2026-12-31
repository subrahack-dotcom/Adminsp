import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { REAL, apiToken, closeAll, createProduct, createUser, harness, write } from './helper.js';
import { BANTI } from '../src/banti.js';
import { sellerCatalog } from '../src/routes/bot-shop.js';
import { hideGone, saveUpstream, syncCatalog, upstreamConfig } from '../src/upstream.js';
after(closeAll);

const item = (id, name) => ({ product_id: String(id), product_name: name, duration: '7 Days', price_usd: 1, price: 1, disabled: false });

test('a hidden product is in no shop list and cannot be bought, and showing it brings it back', { skip: !REAL }, async () => {
  const { agent, api, pool } = await harness();
  const user = await createUser(agent, 'buyer', { startingBalance: '20' });
  const product = await createProduct(agent, { name: 'Hide Me' }), other = await createProduct(agent, { name: 'Keep Me' });
  const token = await apiToken(agent, user.id);
  const names = async () => (await api.get('/api/v1/catalog').set('Authorization', `Bearer ${token}`).expect(200)).body.data.map(p => p.name).sort();
  assert.deepEqual(await names(), ['Hide Me', 'Keep Me']);

  assert.equal((await write(agent, 'post', '/api/admin/products/visibility', { ids: [product.id], show: false }).expect(200)).body.changed, 1);
  assert.deepEqual(await names(), ['Keep Me']);
  assert.deepEqual((await sellerCatalog(pool, user.id)).map(p => p.name), ['Keep Me']);   // what the seller's bot can sell
  await api.post('/api/v1/purchase').set('Authorization', `Bearer ${token}`).send({ planId: product.plans[0].id }).expect(404);
  const hidden = (await agent.get('/api/admin/products?hidden=yes').expect(200)).body;
  assert.deepEqual([hidden.total, hidden.data.map(p => [p.name, p.off])], [1, [['Hide Me', 'admin']]]);

  // "Select all" on the Hidden tab means the hidden ones only.
  assert.equal((await write(agent, 'post', '/api/admin/products/bulk-delete', { all: true, q: 'nothing like this', hidden: true }).expect(200)).body.deleted, 0);
  assert.equal((await write(agent, 'post', '/api/admin/products/visibility', { all: true, hidden: true, show: true }).expect(200)).body.changed, 1);
  assert.deepEqual(await names(), ['Hide Me', 'Keep Me']);
  await write(agent, 'patch', `/api/admin/products/${product.id}`, { active: false }).expect(200);
  assert.equal((await write(agent, 'post', '/api/admin/products/bulk-delete', { all: true, hidden: true }).expect(200)).body.deleted, 1);
  assert.equal((await agent.get(`/api/admin/products/${other.id}`).expect(200)).body.active, true);
});

test('no Load shows a product the admin hid, also when the supplier had dropped it first or it still waited for a margin', { skip: !REAL }, async () => {
  const { agent, pool } = await harness();
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 90 }).expect(200);
  await saveUpstream(pool, { url: 'https://parent.example/api/v1', token: 'test-key', usdInr: 90 });
  let products = [item(1, 'Alpha'), item(2, 'Beta'), item(3, 'Gamma')];
  const fetcher = async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, data: { products } }), text: async () => JSON.stringify({ ok: true, data: { products } }) });
  const load = async mode => syncCatalog(pool, await upstreamConfig(pool), fetcher, { mode });
  const state = async () => (await pool.query('SELECT name,active FROM products ORDER BY name')).rows.map(r => `${r.name}:${r.active}`);
  const idOf = async name => (await pool.query('SELECT id FROM products WHERE name=$1', [name])).rows[0].id;
  const hide = async name => write(agent, 'patch', `/api/admin/products/${await idOf(name)}`, { active: false }).expect(200);

  // Loaded before any margin exists: all wait. Gamma is hidden while it waits.
  await load('chosen');
  await hide('Gamma');
  await write(agent, 'put', '/api/admin/margins/default', { margins: { user: { kind: 'pct', value: 40 }, reseller: { kind: 'pct', value: 20 }, pro: { kind: 'pct', value: 12 }, bot: { kind: 'pct', value: 60 }, bot_reseller: { kind: 'pct', value: 35 } } }).expect(200);
  assert.deepEqual(await state(), ['Alpha:true', 'Beta:true', 'Gamma:false']);

  // Beta disappears at the supplier, then the admin says: keep it hidden. It returns at the supplier, not here.
  products = [item(1, 'Alpha'), item(3, 'Gamma')];
  await load('auto');
  assert.equal((await agent.get('/api/admin/products?hidden=yes&q=beta').expect(200)).body.data[0].off, 'supplier');
  await hide('Beta'); await hide('Alpha');
  products = [item(1, 'Alpha'), item(2, 'Beta'), item(3, 'Gamma')];
  for (const mode of ['auto', 'known', 'chosen']) assert.deepEqual((await load(mode)).back, []);
  assert.deepEqual(await state(), ['Alpha:false', 'Beta:false', 'Gamma:false']);
  await write(agent, 'patch', `/api/admin/products/${await idOf('Alpha')}`, { active: true }).expect(200);
  await load('auto');
  assert.deepEqual(await state(), ['Alpha:true', 'Beta:false', 'Gamma:false']);
  assert.deepEqual((await hideGone(pool, BANTI, ['x'])).hidden, []);
});
