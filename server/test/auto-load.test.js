import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { autoLoadTick, fitBody, refreshBot, refreshSupplier, runAutoLoad } from '../src/auto-load.js';
import { saveUpstream, syncCatalog, upstreamConfig } from '../src/upstream.js';
import { publicSettings } from '../src/settings.js';
import { createProduct, createUser, closeAll, harness, REAL, write, ownKey } from './helper.js';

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
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [], fresh: [] });
  assert.equal((await agent.get('/api/admin/inbox').expect(200)).body.data.length, 0);

  state.products = [item(1, 'Alpha', 1.5), item(2, 'Beta', 3), item(3, 'Gamma', 1)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [{ name: 'Alpha', label: '1 Day', from: 100, to: 150 }], fresh: [] });
  assert.deepEqual((await pool.query("SELECT name FROM products WHERE source='upstream'")).rows.map(r => r.name), ['Alpha']);   // no margin saved yet, so nothing is added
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

test('a bot keeps its own prices; its owner is told about cost changes of the plans it sells, and a new product is added hidden and marked new', async () => {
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
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  // Saving the key put every plan on sale; this bot's owner takes the second product off again.
  await pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1 AND plan_id=$2', [made.id, unsold.plans[0].id]);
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
  assert.deepEqual([now.price, now.reseller_price, now.cost], [115, 95, 75]);   // the bot's prices follow the cost: the margins (+₹40, +₹20) stay
  assert.deepEqual([now.margin, now.reseller_margin], [{ kind: 'fixed', value: 40 }, { kind: 'fixed', value: 20 }]);
  assert.notEqual(now.change, '');   // the price list still shows the move until the owner loads again
  assert.equal((await prices(unsold.id)).price, 0);   // never put on sale by itself
  const told = await mine();
  assert.deepEqual(told.map(n => n.title).sort(), ['New products: My Shop', 'Price update: My Shop']);
  assert.match(told.find(n => n.title.startsWith('Price')).body, /▲ Test Product · 1 Day: ₹50\.00 → ₹75\.00/);
  assert.match(told.find(n => n.title.startsWith('Price')).body, /A higher cost raised your bot's prices by the same amount; a lower cost left them as they were/);
  assert.match(told.find(n => n.title.startsWith('New')).body, /• Brand New/);
  // The new product is in the bot hidden and marked new, not on sale; the product the bot already had is untouched.
  const list = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const brandNew = (await list()).find(p => p.name === 'Brand New');
  assert.deepEqual([brandNew.hidden, brandNew.fresh, brandNew.plans[0].price, brandNew.plans[0].visible], [true, true, 0, false]);
  assert.deepEqual((await list()).filter(p => p.pid !== brandNew.pid).map(p => [p.hidden, p.fresh]), [[false, false], [false, false]]);
  assert.match(told.find(n => n.title.startsWith('New')).body, /hidden and marked New/);
  // Its owner sets a margin and shows it: it goes on sale and is no longer new.
  await as.post(`${base}/ctl/plans/${brandNew.plans[0].id}`, { margin: { kind: 'fixed', value: 10 }, reseller_margin: null }).expect(200);
  await as.post(`${base}/ctl/products/${brandNew.pid}/flags`, { hidden: false }).expect(200);
  const shown = (await list()).find(p => p.pid === brandNew.pid);
  assert.deepEqual([shown.hidden, shown.fresh, shown.plans[0].price, shown.plans[0].visible], [false, false, 35, true]);

  // A second round with nothing new tells nothing again.
  assert.deepEqual(await refreshBot(pool, fetcher, await bot(), settings), { changes: [], fresh: [] });
  assert.equal((await mine()).length, 2);
  assert.match(await runAutoLoad(pool, fetcher), /0 supplier price\(s\) changed, 0 product\(s\) added, 0 bot\(s\) told, 0 problem\(s\)/);
  // Owner's rule (2026-12-31): where the admin set a default bot price, a new product arrives with it, still hidden.
  const priced = await createProduct(agent, { price: '1.00', name: 'Priced New' });
  await pool.query('UPDATE product_plans SET bot_price_paise=9000 WHERE id=$1', [priced.plans[0].id]);
  await refreshBot(pool, fetcher, await bot(), settings);
  const got = (await list()).find(p => p.pid === priced.id);
  assert.deepEqual([got.hidden, got.plans[0].price, got.plans[0].visible], [true, 90, false]);
});

test('the round runs once per 15 minutes however often the timer asks', async () => {
  const { fetcher } = world();
  const { pool } = await harness({ fetcher });
  assert.match(await autoLoadTick(pool, fetcher), /problem/);
  assert.equal(await autoLoadTick(pool, fetcher), null);
  await pool.query("UPDATE auto_load_state SET last_run=now() - interval '14 minutes'");
  assert.equal(await autoLoadTick(pool, fetcher), null);
  await pool.query("UPDATE auto_load_state SET last_run=now() - interval '16 minutes'");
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

test('a product the parent shop no longer offers is hidden with its margins kept and comes back, but never on an empty or badly cut answer', async () => {
  const { state, fetcher } = world();
  const { agent, pool } = await harness({ fetcher });
  await saveUpstream(pool, { url: 'https://parent.example', token: 'parent-token' });
  const own = await createProduct(agent, { price: '2.00', name: 'Own Stock' });
  state.products = [item(1, 'Alpha', 1), item(2, 'Beta', 2)];
  await syncCatalog(pool, await upstreamConfig(pool), fetcher);
  const supplier = { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: c => Boolean(c.url && c.token), sync: syncCatalog };
  const shown = async () => (await pool.query('SELECT name,active FROM products ORDER BY name')).rows.map(r => `${r.name}:${r.active}`);
  await pool.query("UPDATE products SET active=true,awaiting_margin=false,margins='{\"user\":{\"kind\":\"percent\",\"value\":40}}' WHERE source='upstream'");
  const margins = async () => JSON.stringify((await pool.query("SELECT margins FROM products WHERE name='Beta'")).rows[0].margins);
  const kept = await margins();

  // An empty answer hides nothing.
  state.products = [];
  await refreshSupplier(pool, fetcher, supplier);
  assert.deepEqual(await shown(), ['Alpha:true', 'Beta:true', 'Own Stock:true']);

  // Beta is gone at the supplier: hidden here, not deleted, margins and plans kept; the admin is told; own stock and Alpha stay.
  state.products = [item(1, 'Alpha', 1)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [], fresh: [], hidden: ['Beta'] });
  assert.deepEqual(await shown(), ['Alpha:true', 'Beta:false', 'Own Stock:true']);
  assert.equal(await margins(), kept);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name='Beta'")).rows[0].n, 1);
  assert.equal((await pool.query('SELECT id FROM products WHERE id=$1 AND active', [own.id])).rowCount, 1);
  let inbox = (await agent.get('/api/admin/inbox').expect(200)).body.data;
  assert.equal(inbox[0].title, 'Products hidden: Parent Shop');
  assert.match(inbox[0].body, /• Beta/);
  // The next round says nothing more about it.
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [], fresh: [] });

  // Beta is offered again: back on sale with the same margins, and the admin is told.
  state.products = [item(1, 'Alpha', 1), item(2, 'Beta', 2)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [], fresh: [], back: ['Beta'] });
  assert.deepEqual(await shown(), ['Alpha:true', 'Beta:true', 'Own Stock:true']);
  assert.equal(await margins(), kept);
  inbox = (await agent.get('/api/admin/inbox').expect(200)).body.data;
  assert.equal(inbox[0].title, 'Products back: Parent Shop');

  // A product the admin hid by hand is left alone: not reported as gone, and not shown again when it is offered.
  await pool.query("UPDATE products SET active=false WHERE name='Beta'");
  state.products = [item(1, 'Alpha', 1)];
  assert.deepEqual(await refreshSupplier(pool, fetcher, supplier), { changes: [], fresh: [] });
  state.products = [item(1, 'Alpha', 1), item(2, 'Beta', 2)];
  await refreshSupplier(pool, fetcher, supplier);
  assert.deepEqual(await shown(), ['Alpha:true', 'Beta:false', 'Own Stock:true']);

  // A product that is only switched off at the supplier stays shown (maintenance).
  state.products = [{ ...item(1, 'Alpha', 1), disabled: true }, item(2, 'Beta', 2)];
  await refreshSupplier(pool, fetcher, supplier);
  assert.deepEqual((await pool.query("SELECT active,disabled FROM products WHERE name='Alpha'")).rows, [{ active: true, disabled: true }]);

  // More than five and more than half missing at once looks like a broken answer: nothing is hidden.
  state.products = Array.from({ length: 8 }, (_, i) => item(10 + i, `Bulk ${i}`, 1)).concat(item(1, 'Alpha', 1), item(2, 'Beta', 2));
  await syncCatalog(pool, await upstreamConfig(pool), fetcher);
  await pool.query("UPDATE products SET active=true,awaiting_margin=false WHERE source='upstream' AND name LIKE 'Bulk%'");
  state.products = [item(1, 'Alpha', 1), item(10, 'Bulk 0', 1)];
  const out = await syncCatalog(pool, await upstreamConfig(pool), fetcher, { mode: 'auto' });
  assert.deepEqual([out.hidden, out.held], [[], 7]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM products WHERE source='upstream' AND active")).rows[0].n, 9);
});

test('auto load: a lower cost never lowers a bot price or touches the saved minimum and margin; a higher cost adds the saved margin', async () => {
  const { fetcher } = world();
  const { api, agent, pool } = await harness({ fetcher });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  const product = await createProduct(agent, { price: '1.60' });   // costs the bot owner ₹40
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(api, 'shop_one');
  const made = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'auto-load-min' }).expect(201)).body.bot;
  const base = `/api/me/hosting/bots/${made.id}`, planId = product.plans[0].id;
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  await as.post(`${base}/ctl/products/load`, { pids: [product.id] }).expect(200);
  await as.post(`${base}/ctl/plans/${planId}`, { margin: { kind: 'fixed', value: 20 }, reseller_margin: { kind: 'fixed', value: 10 } }).expect(200);
  const bot = async () => (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [made.id])).rows[0];
  const settings = await publicSettings(pool);
  const saved = async () => { const r = (await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1 AND plan_id=$2', [made.id, planId])).rows[0];
    return [Number(r.price_paise), Number(r.reseller_price_paise), Number(r.min_price_paise), Number(r.reseller_min_price_paise), r.margin.value, r.reseller_margin.value]; };
  const costs = async cents => { await pool.query('UPDATE product_plans SET price_cents=$2 WHERE id=$1', [planId, cents]); return refreshBot(pool, fetcher, await bot(), settings); };
  await refreshBot(pool, fetcher, await bot(), settings);
  assert.deepEqual(await saved(), [6000, 5000, 6000, 5000, 20, 10]);
  // ₹40 -> ₹30: told, but nothing the owner saved moves and the prices stay.
  assert.deepEqual((await costs(120)).changes, [{ name: 'Test Product', label: '1 Day', from: 4000, to: 3000 }]);
  assert.deepEqual(await saved(), [6000, 5000, 6000, 5000, 20, 10]);
  // ₹30 -> ₹50: cost + the saved margin.
  await costs(200);
  assert.deepEqual(await saved(), [7000, 6000, 6000, 5000, 20, 10]);
  // Back to ₹40: back to the minimum.
  await costs(160);
  assert.deepEqual(await saved(), [6000, 5000, 6000, 5000, 20, 10]);
  // The owner's own Load changes the cost only.
  await pool.query('UPDATE product_plans SET price_cents=120 WHERE id=$1', [planId]);
  await as.post(`${base}/ctl/products/load`, { pids: [product.id] }).expect(200);
  assert.deepEqual(await saved(), [6000, 5000, 6000, 5000, 20, 10]);
});

// Owner's rule (2027-01-02).
test('a new plan of a product the bot already sells shows in the bot at once at the default price; nothing else is put on sale', async () => {
  const { fetcher } = world();
  const { api, agent, pool } = await harness({ fetcher });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  const product = await createProduct(agent, { price: '2.00' });
  const unsold = await createProduct(agent, { price: '4.00', name: 'Not In Bot' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(api, 'shop_one');
  const made = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'auto-load-9' }).expect(201)).body.bot;
  const base = `/api/me/hosting/bots/${made.id}`;
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  await pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1 AND plan_id=$2', [made.id, unsold.plans[0].id]);
  await as.post(`${base}/ctl/plans/${product.plans[0].id}`, { price: 90, reseller_price: 70 }).expect(200);
  const bot = async () => (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [made.id])).rows[0];
  const settings = await publicSettings(pool);
  const plans = async id => Object.fromEntries((await as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === id).plans.map(pl => [pl.duration, [pl.price, pl.visible]]));
  const addPlan = async (productId, label, cents, botPaise) => (await pool.query(`INSERT INTO product_plans(id,product_id,label,price_cents,bot_price_paise,position)
    VALUES (gen_random_uuid(),$1,$2,$3,$4,5) RETURNING id`, [productId, label, cents, botPaise])).rows[0].id;
  // The first look only remembers the plans that are there.
  assert.deepEqual(await refreshBot(pool, fetcher, await bot(), settings), { changes: [], fresh: [] });
  // The shop gets three new plans: one with a default bot price (₹150) and one without on the product the bot sells, one on a product it does not sell.
  const week = await addPlan(product.id, '7 Days', 400, 15000);
  await addPlan(product.id, '30 Days', 900, null);
  await addPlan(unsold.id, '7 Days', 400, 15000);
  const r = await refreshBot(pool, fetcher, await bot(), settings);
  assert.deepEqual(r, { changes: [], fresh: [], newPlans: ['Test Product · 7 Days'] });
  assert.deepEqual(await plans(product.id), { '1 Day': [90, true], '7 Days': [150, true], '30 Days': [0, false] });   // the owner's own price is untouched
  assert.deepEqual(await plans(unsold.id), { '1 Day': [0, false], '7 Days': [0, false] });
  const told = (await as.get('/api/me/notifications').expect(200)).body.data;
  assert.deepEqual(told.map(n => n.title), ['New plans: My Shop']);
  assert.match(told[0].body, /• Test Product · 7 Days/);
  // Its owner takes the new plan off sale: no later round puts it back, and nothing is told twice.
  await pool.query('UPDATE bot_plan_prices SET price_paise=0,reseller_price_paise=0,margin=NULL,reseller_margin=NULL,min_price_paise=NULL,reseller_min_price_paise=NULL WHERE bot_id=$1 AND plan_id=$2', [made.id, week]);
  assert.deepEqual(await refreshBot(pool, fetcher, await bot(), settings), { changes: [], fresh: [] });
  assert.deepEqual((await plans(product.id))['7 Days'], [0, false]);
  assert.equal((await as.get('/api/me/notifications').expect(200)).body.data.length, 1);
});
