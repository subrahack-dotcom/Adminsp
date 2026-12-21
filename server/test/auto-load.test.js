import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { autoLoadTick, fitBody, refreshBot, refreshSupplier, runAutoLoad } from '../src/auto-load.js';
import { saveUpstream, syncCatalog, upstreamConfig } from '../src/upstream.js';
import { publicSettings } from '../src/settings.js';
import { createProduct, createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
// One fetcher for Telegram and for the parent shop, whose catalogue the test can change.
const world = () => {
  const state = { products: [] };
  const fetcher = async url => (String(url).includes('parent.example')
    ? { ok: true, status: 200, json: async () => ({ ok: true, data: { products: state.products } }) }
    : { ok: true, json: async () => ({ ok: true, result: { is_bot: true, username: 'my_shop_bot' } }) });
  return { state, fetcher };
};
const item = (id, name, usd) => ({ product_id: id, product_name: name, duration: '1 Day', price_usd: usd });
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body) };
};

plain('a long list is cut at whole lines and says how many are missing', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `▲ Product ${i} · 1 Day: $1.00 → $2.00`);
  const body = fitBody('200 changed', lines);
  assert.ok(body.length <= 1000);
  assert.match(body, /…and \d+ more$/);
  assert.equal(fitBody('2 changed', ['a', 'b']), '2 changed\na\nb');
});

test('the automatic load refreshes only the products the admin loaded and tells the admin which original changed', async () => {
  const { state, fetcher } = world();
  const { agent, pool } = await harness({ fetcher });
  await saveUpstream(pool, { url: 'https://parent.example', token: 'parent-token' });
  state.products = [item(1, 'Alpha', 1), item(2, 'Beta', 2)];
  await syncCatalog(pool, await upstreamConfig(pool), fetcher, { only: ['Alpha'] });
  const supplier = { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: c => Boolean(c.url && c.token), sync: syncCatalog };
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), []);
  assert.equal((await agent.get('/api/admin/inbox').expect(200)).body.data.length, 0);

  state.products = [item(1, 'Alpha', 1.5), item(2, 'Beta', 3), item(3, 'Gamma', 1)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), [{ name: 'Alpha', label: '1 Day', from: 100, to: 150 }]);
  assert.deepEqual((await pool.query("SELECT name FROM products WHERE source='upstream'")).rows.map(r => r.name), ['Alpha']);   // Beta and Gamma were never chosen
  assert.equal(Number((await pool.query('SELECT cost_cents FROM product_plans')).rows[0].cost_cents), 150);

  const inbox = (await agent.get('/api/admin/inbox').expect(200)).body;
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.data[0].title, 'Price update: Parent Shop');
  assert.match(inbox.data[0].body, /▲ Alpha · 1 Day: \$1\.00 → \$1\.50/);
  // Not in the list of what the admin sent, and the admin reads and deletes it like any user.
  assert.equal((await agent.get('/api/admin/notifications').expect(200)).body.data.length, 0);
  await write(agent, 'post', `/api/admin/inbox/${inbox.data[0].id}/read`).expect(200);
  assert.equal((await agent.get('/api/admin/inbox').expect(200)).body.unread, 0);
  await write(agent, 'delete', `/api/admin/inbox/${inbox.data[0].id}`).expect(200);
  assert.equal((await agent.get('/api/admin/inbox').expect(200)).body.data.length, 0);
});

test('a plan in the exception list is not updated by the automatic load and nobody is told about it', async () => {
  const { state, fetcher } = world();
  const { agent, pool } = await harness({ fetcher });
  await saveUpstream(pool, { url: 'https://parent.example', token: 'parent-token' });
  state.products = [item(1, 'Alpha', 9), item(2, 'Beta', 2)];
  await syncCatalog(pool, await upstreamConfig(pool), fetcher, {});
  const supplier = { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: c => Boolean(c.url && c.token), sync: syncCatalog };
  const plan = async name => (await pool.query('SELECT pl.* FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name=$1', [name])).rows[0];
  const alpha = await plan('Alpha');
  // The admin puts Alpha's 1 Day in exception; the Products list shows it.
  await write(agent, 'post', `/api/admin/products/plans/${alpha.id}/auto-load`, { skip: true }).expect(200);
  const listed = (await agent.get('/api/admin/products').expect(200)).body.data.find(p => p.name === 'Alpha');
  assert.equal(listed.plans[0].auto_load_skip, true);

  // Both originals move at the supplier: only Beta is updated and told.
  state.products = [item(1, 'Alpha', 12), item(2, 'Beta', 3)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), [{ name: 'Beta', label: '1 Day', from: 200, to: 300 }]);
  const kept = await plan('Alpha');
  for (const column of ['cost_cents', 'price_cents', 'reseller_price_cents', 'pro_price_cents', 'bot_price_paise', 'bot_reseller_price_paise']) assert.equal(kept[column], alpha[column], column);
  assert.deepEqual(kept.source_prices, alpha.source_prices);
  const inbox = (await agent.get('/api/admin/inbox').expect(200)).body.data;
  assert.equal(inbox.length, 1);
  assert.doesNotMatch(inbox[0].body, /Alpha/);
  // Down is kept out as well, and with nothing else changed no notification is written at all.
  state.products = [item(1, 'Alpha', 5), item(2, 'Beta', 3)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), []);
  assert.equal(Number((await plan('Alpha')).cost_cents), 900);
  assert.equal((await agent.get('/api/admin/inbox').expect(200)).body.data.length, 1);

  // Several locks are saved with one request: Beta is locked and Alpha taken out together.
  const beta = await plan('Beta');
  assert.equal((await write(agent, 'post', '/api/admin/products/plan-locks', { plans: [{ id: alpha.id, skip: false }, { id: beta.id, skip: true }] }).expect(200)).body.saved, 2);
  assert.deepEqual([(await plan('Alpha')).auto_load_skip, (await plan('Beta')).auto_load_skip], [false, true]);
  await write(agent, 'post', '/api/admin/products/plan-locks', { plans: [{ id: beta.id, skip: false }] }).expect(200);
  await write(agent, 'post', '/api/admin/products/plan-locks', { plans: [] }).expect(400);
  // Taken out of the exception list, the next round updates it and tells the admin.
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), [{ name: 'Alpha', label: '1 Day', from: 900, to: 500 }]);
  assert.equal(Number((await plan('Alpha')).cost_cents), 500);
});

test('the automatic load gives each selling price the supplier price the admin chose in Supplier prices, and the margin where nothing is chosen', async () => {
  const { state, fetcher } = world();
  const { agent, pool } = await harness({ fetcher });
  const sent = (usd, user, reseller) => [{ ...item(1, 'Alpha', usd), price: 60, default_user_price: user, default_reseller_price: reseller }];
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://parent.example', token: 'parent-token', markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } }).expect(200);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  // Saved with a Load by hand: User = default user price, bots start at the default user / default reseller price; Reseller and Pro stay on the margin.
  state.products = sent(2, 100, 75);
  const pick = { user: 'default_user_price', bot: 'default_user_price', bot_reseller: 'default_reseller_price' };
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick }).expect(200);
  const row = async () => { const r = (await pool.query('SELECT cost_cents,price_cents,reseller_price_cents,pro_price_cents,bot_price_paise,bot_reseller_price_paise FROM product_plans')).rows[0]; return Object.values(r).map(v => (v === null ? null : Number(v))); };
  assert.deepEqual(await row(), [200, 400, 210, 210, 10000, 7500]);
  // Every supplier price moves; the automatic round follows the same saved choice, nothing else.
  state.products = sent(3, 150, 100);
  const supplier = { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: c => Boolean(c.url && c.token), sync: syncCatalog };
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), [{ name: 'Alpha', label: '1 Day', from: 200, to: 300 }]);
  assert.deepEqual(await row(), [300, 600, 315, 310, 15000, 10000]);
  assert.deepEqual((await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.pick, pick);   // the round never changes the choice
});

test('a bot keeps its own prices; its owner is only told about cost changes of the plans it sells and about new products', async () => {
  const { fetcher } = world();
  const { api, agent, pool } = await harness({ fetcher });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  const product = await createProduct(agent, { price: '2.00' });
  const unsold = await createProduct(agent, { price: '4.00', name: 'Not In Bot' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(api, 'shop_one');
  const made = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'auto-load-1' }).expect(201)).body.bot;
  const base = `/api/me/hosting/bots/${made.id}`;
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  await as.post(`${base}/ctl/products/load`, { pids: [product.id] }).expect(200);
  await as.post(`${base}/ctl/plans/${product.plans[0].id}`, { price: 90, reseller_price: 70 }).expect(200);
  const bot = async () => (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [made.id])).rows[0];
  const settings = await publicSettings(pool);
  const prices = async id => (await as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === id).plans[0];
  const mine = async () => (await as.get('/api/me/notifications').expect(200)).body.data;

  // The first look only remembers what the shop has; nothing changed, nothing is told.
  assert.deepEqual(await refreshBot(pool, fetcher, await bot(), settings), { changes: [], fresh: [] });
  assert.equal((await mine()).length, 0);

  // The shop's price for the owner goes $2 -> $3 (₹50 -> ₹75), the plan the bot does not sell changes too, and a new product appears.
  await pool.query('UPDATE product_plans SET price_cents=300 WHERE id=$1', [product.plans[0].id]);
  await pool.query('UPDATE product_plans SET price_cents=900 WHERE id=$1', [unsold.plans[0].id]);
  await createProduct(agent, { price: '1.00', name: 'Brand New' });
  const r = await refreshBot(pool, fetcher, await bot(), settings);
  assert.deepEqual(r.changes, [{ name: 'Test Product', label: '1 Day', from: 5000, to: 7500 }]);
  assert.deepEqual(r.fresh, ['Brand New']);
  const now = await prices(product.id);
  assert.deepEqual([now.price, now.reseller_price, now.cost], [90, 70, 75]);   // the bot's prices are never moved
  assert.notEqual(now.change, '');   // the price list still shows the move until the owner loads again
  assert.equal((await prices(unsold.id)).price, 0);   // never put on sale by itself
  const told = await mine();
  assert.deepEqual(told.map(n => n.title).sort(), ['New products: My Shop', 'Price update: My Shop']);
  assert.match(told.find(n => n.title.startsWith('Price')).body, /▲ Test Product · 1 Day: ₹50\.00 → ₹75\.00 ⚠ you sell at ₹70\.00, below your cost/);
  assert.match(told.find(n => n.title.startsWith('Price')).body, /NOT changed/);
  assert.match(told.find(n => n.title.startsWith('New')).body, /• Brand New/);

  // A second round with nothing new tells nothing again.
  assert.deepEqual(await refreshBot(pool, fetcher, await bot(), settings), { changes: [], fresh: [] });
  assert.equal((await mine()).length, 2);
  assert.match(await runAutoLoad(pool, fetcher), /0 supplier price\(s\) changed, 0 bot\(s\) told, 0 problem\(s\)/);
});

test('the round runs once per 30 minutes however often the timer asks', async () => {
  const { fetcher } = world();
  const { pool } = await harness({ fetcher });
  assert.match(await autoLoadTick(pool, fetcher), /problem/);
  assert.equal(await autoLoadTick(pool, fetcher), null);
  await pool.query("UPDATE auto_load_state SET last_run=now() - interval '31 minutes'");
  assert.match(await autoLoadTick(pool, fetcher), /problem/);
});

test('the admin can switch the automatic load off and on; only the main admin may', async () => {
  const { fetcher } = world();
  const { pool, agent } = await harness({ fetcher });
  assert.equal((await agent.get('/api/admin/settings').expect(200)).body.auto_load_on, true);
  assert.equal((await write(agent, 'put', '/api/admin/settings', { auto_load_on: false }).expect(200)).body.auto_load_on, false);
  // Off: the timer may ask as often as it likes, no round runs and none is claimed.
  assert.equal(await autoLoadTick(pool, fetcher), null);
  assert.equal((await pool.query('SELECT last_run FROM auto_load_state')).rows[0].last_run, null);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM admin_logs WHERE action='auto_load_off'")).rows[0].n, 1);
  // On again: the next ask runs a round.
  await write(agent, 'put', '/api/admin/settings', { auto_load_on: true }).expect(200);
  assert.match(await autoLoadTick(pool, fetcher), /problem/);
});
