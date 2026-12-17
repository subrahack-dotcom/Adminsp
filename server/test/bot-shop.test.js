import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { costRupees, maskSecret, storedEmoji } from '../src/routes/bot-shop.js';
import { createProduct, createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const TOKEN2 = '987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const telegram = () => async url => (String(url).includes('000000000') ? { ok: false, json: async () => ({ ok: false }) } : { ok: true, json: async () => ({ ok: true, result: { is_bot: true, username: String(url).includes('987654321') ? 'second_bot' : 'my_shop_bot' } }) });
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body), del: path => auth(api.delete(path)) };
};
async function shopWithBot() {
  const { api, agent, pool } = await harness({ fetcher: telegram() });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  await createUser(agent, 'shop_two', { startingBalance: '10' });
  const product = await createProduct(agent, { price: '2.00' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(api, 'shop_one');
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'shop-buy-1' }).expect(201)).body.bot;
  return { api, agent, pool, as, other: await signIn(api, 'shop_two'), bot, product, base: `/api/me/hosting/bots/${bot.id}` };
}

plain('cost in the bot is the seller price at the admin rupee rate', () => {
  assert.equal(costRupees(10, 25), 2.5);
  assert.equal(costRupees(200, 25), 50);
  assert.equal(costRupees(199, 83.5), 166.17);
});
plain('saved gateway keys are only ever shown masked', () => {
  assert.equal(maskSecret('fam_live_abcdef123456'), '••••••••3456');
  assert.equal(maskSecret(''), '');
});
plain('custom emoji IDs stay numbers and normal emoji are marked', () => {
  assert.equal(storedEmoji('5368324170671202286'), '5368324170671202286');
  assert.equal(storedEmoji('🔥'), 'unicode:🔥');
  assert.equal(storedEmoji('unicode:🔥'), 'unicode:🔥');
  assert.equal(storedEmoji('  '), '');
});

test('a new bot is not shown as running, and only its owner can open its shop', async () => {
  const { as, other, bot, base } = await shopWithBot();
  assert.equal(bot.running, false);
  const info = (await as.get(`${base}/info`).expect(200)).body;
  assert.deepEqual([info.shop_name, info.bot_username, info.admin_tg_id, info.running], ['My Shop', 'my_shop_bot', '8200000001', false]);
  assert.equal(JSON.stringify(info).includes(TOKEN), false);
  for (const path of ['/info', '/log', '/ctl/dashboard', '/ctl/products', '/ctl/categories', '/ctl/users', '/ctl/settings', '/broadcast']) await other.get(base + path).expect(404);
  await other.post(`${base}/restart`).expect(404);
  await other.post(`${base}/ctl/settings`, { values: { bot_maintenance: '1' } }).expect(404);
  await other.del(`${base}?confirm=yes`).expect(404);
});

test('a plan stays hidden until a price above 0 is set, and cost follows the seller price', async () => {
  const { as, base, product } = await shopWithBot();
  const planId = product.plans[0].id;
  let plan = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  assert.deepEqual([plan.visible, plan.price, plan.cost, plan.sold], [false, 0, 50, 0]); // $2.00 x ₹25
  await as.post(`${base}/ctl/plans/${planId}`, { price: 79.5, reseller_price: 60 }).expect(200);
  plan = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  assert.deepEqual([plan.visible, plan.price, plan.reseller_price], [true, 79.5, 60]);
  let dash = (await as.get(`${base}/ctl/dashboard`).expect(200)).body;
  assert.deepEqual([dash.plans_live, dash.plans_total, dash.orders, dash.users], [1, 1, 0, 0]);
  await as.post(`${base}/ctl/plans/${planId}`, { price: 0, reseller_price: 0 }).expect(200);
  assert.equal((await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0].visible, false);
  await as.post(`${base}/ctl/plans/${planId}`, { price: -1, reseller_price: 0 }).expect(400);
  await as.post(`${base}/ctl/plans/${bot_id()}`, { price: 5, reseller_price: 5 }).expect(404);
  await as.post(`${base}/ctl/products/${product.id}/flags`, { maintenance: true }).expect(200);
  await as.post(`${base}/ctl/products/${product.id}/emoji`, { emoji_id: '🔥' }).expect(200);
  const p = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0];
  assert.deepEqual([p.maintenance, p.stock_out, p.emoji_id], [true, false, 'unicode:🔥']);
  // The width is no longer a product's own setting.
  await as.post(`${base}/ctl/products/${product.id}/flags`, { full_line: true }).expect(400);
});
const bot_id = () => '11111111-1111-4111-8111-111111111111';

test('gateway keys are saved but never sent back, and a masked value does not overwrite them', async () => {
  const { as, base, pool, bot } = await shopWithBot();
  await as.post(`${base}/ctl/settings`, { values: { payment_provider: 'paytm', paytm_gateway_api_key: 'paytm_secret_key_9876', fampay_api_key: '' } }).expect(200);
  const first = (await as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.equal(first.settings.paytm_gateway_api_key, '••••••••9876');
  assert.equal(first.settings.payment_provider, 'paytm');
  assert.equal(first.api_auto, true);
  assert.equal(JSON.stringify(first).includes('paytm_secret_key'), false);
  await as.post(`${base}/ctl/settings`, { values: { paytm_gateway_api_key: '••••••••9876', bot_maintenance: '1' } }).expect(200);
  const saved = (await pool.query('SELECT settings FROM hosted_bots WHERE id=$1', [bot.id])).rows[0].settings;
  assert.equal(saved.paytm_gateway_api_key, 'paytm_secret_key_9876');
  assert.equal(saved.bot_maintenance, '1');
  await as.post(`${base}/ctl/settings`, { values: { payment_provider: 'stripe' } }).expect(400);
  await as.post(`${base}/ctl/settings`, { values: { anything_else: 'x' } }).expect(400);
  await as.post(`${base}/ctl/settings`, { values: { usdt_rate: 'abc' } }).expect(400);
});

test('categories hold products, are capped, and a customer wallet never goes below zero', async () => {
  const { as, base, pool, bot, product } = await shopWithBot();
  await as.post(`${base}/ctl/categories/mode`, { on: true }).expect(200);
  const cat = (await as.post(`${base}/ctl/categories`, { name: 'Android', emoji_id: '' }).expect(201)).body;
  await as.post(`${base}/ctl/categories/${cat.id}/products`, { pid: product.id, on: true }).expect(200);
  await as.post(`${base}/ctl/categories/${cat.id}/products`, { pid: bot_id(), on: true }).expect(404);
  let cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  assert.deepEqual([cats.mode, cats.max, cats.categories[0].count, cats.categories[0].pids[0], cats.other.name], [true, 30, 1, product.id, 'Other']);
  await as.del(`${base}/ctl/categories/${cat.id}`).expect(204);
  assert.equal((await as.get(`${base}/ctl/categories`).expect(200)).body.categories.length, 0);

  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,username,wallet_paise) VALUES ($1,700001,'Ravi','ravi_k',5000)", [bot.id]);
  assert.equal((await as.get(`${base}/ctl/users?q=ravi&filter=all`).expect(200)).body.users[0].wallet_inr, 50);
  assert.equal((await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: 25.5 }).expect(200)).body.wallet_inr, 75.5);
  await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: -100 }).expect(409);
  assert.equal((await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: -75.5 }).expect(200)).body.wallet_inr, 0);
  await as.post(`${base}/ctl/users/700001/flags`, { is_banned: true }).expect(200);
  assert.equal((await as.get(`${base}/ctl/users?filter=banned`).expect(200)).body.users.length, 1);
  await as.post(`${base}/ctl/users/700002/flags`, { is_banned: true }).expect(404);
  await as.post(`${base}/ctl/users/700001/prices`, { plan_id: product.plans[0].id, price: 40 }).expect(200);
  assert.deepEqual((await as.get(`${base}/ctl/users/700001/prices`).expect(200)).body.prices, [{ plan_id: product.plans[0].id, price: 40 }]);
  await as.del(`${base}/ctl/users/700001/prices/${product.plans[0].id}`).expect(204);
});

test('a broadcast with nobody to send to finishes at once; with users it waits for the bot and cannot be doubled', async () => {
  const { as, base, pool, bot } = await shopWithBot();
  assert.equal((await as.get(`${base}/broadcast`).expect(200)).body.state, 'idle');
  await as.post(`${base}/broadcast`, { text: 'Hello' }).expect(201);
  assert.deepEqual((await as.get(`${base}/broadcast`).expect(200)).body, { state: 'done', total: 0, sent: 0, failed: 0, blocked: 0, max_buttons: 2, button_colors: ['red', 'green', 'blue', 'yellow'], can_test: true });
  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id) VALUES ($1,700001),($1,700002)", [bot.id]);
  await as.post(`${base}/broadcast`, { text: 'x'.repeat(3501) }).expect(400);
  await as.post(`${base}/broadcast`, { text: 'Sale today' }).expect(201);
  assert.deepEqual((await as.get(`${base}/broadcast`).expect(200)).body, { state: 'running', total: 2, sent: 0, failed: 0, blocked: 0, max_buttons: 2, button_colors: ['red', 'green', 'blue', 'yellow'], can_test: true });
  await as.post(`${base}/broadcast`, { text: 'Again' }).expect(409);
});

test('changing the token is checked with Telegram; deleting needs the confirmation and erases the shop', async () => {
  const { as, base, pool, bot } = await shopWithBot();
  await as.post(`${base}/token`, { token: '000000000:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' }).expect(400);
  await as.post(`${base}/token`, { token: 'nonsense' }).expect(400);
  assert.equal((await as.post(`${base}/token`, { token: TOKEN2 }).expect(200)).body.bot_username, 'second_bot');
  await as.post(`${base}/restart`).expect(200);
  await as.post(`${base}/control`, { action: 'stop' }).expect(400);
  const log = (await as.get(`${base}/log`).expect(200)).body.log;
  assert.match(log, /Bot added on the 1 Day plan/); assert.match(log, /Bot token changed; now @second_bot/); assert.match(log, /Restart requested/);
  assert.equal(log.includes(TOKEN2), false);
  await as.del(base).expect(400);
  await as.del(`${base}?confirm=yes`).expect(204);
  assert.equal((await pool.query('SELECT count(*) AS n FROM bot_events WHERE bot_id=$1', [bot.id])).rows[0].n, '0');
  const list = (await as.get('/api/me/hosting').expect(200)).body;
  assert.equal(list.bots.length, 0); assert.equal(list.payments.length, 1); // what was paid stays in history
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '900'); // no refund
});

test('Load products puts every unpriced plan on sale at the seller\'s own shop price and keeps prices the seller already saved', async () => {
  const { as, other, base, agent, product } = await shopWithBot();
  const second = await createProduct(agent, { price: '4.00', name: 'Second Key' });
  await as.post(`${base}/ctl/plans/${product.plans[0].id}`, { price: 79.5, reseller_price: 60 }).expect(200);
  await other.post(`${base}/ctl/products/load`).expect(404);
  // No API key set: nothing is loaded and the owner is told why.
  const refused = (await as.post(`${base}/ctl/products/load`).expect(400)).body;
  assert.match(refused.error, /API key is not set/);
  assert.equal((await as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === second.id).plans[0].price, 0);
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  const loaded = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([loaded.products, loaded.plans, loaded.added], [2, 2, 2]);
  const products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const price = id => products.find(p => p.pid === id).plans[0];
  assert.deepEqual([price(product.id).price, price(product.id).reseller_price], [50, 60]);   // Load puts the shop's price back ($2.00 x ₹25); the reseller price stays
  assert.deepEqual([price(second.id).price, price(second.id).visible], [100, true]);            // $4.00 x ₹25 = the seller's shop price
  assert.equal((await as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
});

test('a product switched off in the main shop stays in Manage My Shop and is marked as under maintenance', async () => {
  const { as, base, pool, product } = await shopWithBot();
  await pool.query('UPDATE products SET disabled=true WHERE id=$1', [product.id]);
  await pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [product.id]);
  const p = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0];
  assert.deepEqual([p.pid, p.disabled, p.maintenance, p.plans.length], [product.id, true, true, 1]);
});

test('the admin\'s default categories are made in a bot by Load, with only the chosen products loaded and filed', async () => {
  const { as, other, base, agent, pool, product } = await shopWithBot();
  const second = await createProduct(agent, { price: '4.00', name: 'Second Key' });
  const third = await createProduct(agent, { price: '6.00', name: 'Third Key' });
  const D = '/api/admin/hosted-bots/default-categories';
  // The admin's list: two categories; a product sits in one of them only.
  const games = (await write(agent, 'post', D, { name: 'Games', emoji: '🎮' }).expect(201)).body;
  const tools = (await write(agent, 'post', D, { name: 'Tools', emoji: '' }).expect(201)).body;
  await write(agent, 'post', D, { name: 'games', emoji: '' }).expect(409);
  await write(agent, 'post', `${D}/${games.id}/products`, { pid: product.id, on: true }).expect(200);
  await write(agent, 'post', `${D}/${games.id}/products`, { pid: second.id, on: true }).expect(200);
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: second.id, on: true }).expect(200);   // moves it out of Games
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: third.id, on: true }).expect(200);
  const list = (await agent.get(D).expect(200)).body;
  assert.deepEqual(list.categories.map(c => [c.name, c.emoji, c.pids.length]), [['Games', '🎮', 1], ['Tools', '', 2]]);
  assert.equal(list.products.length, 3);
  await as.get(D).expect(r => assert.ok(r.status === 401 || r.status === 403));   // a seller cannot read or change the admin's list

  // The pop-up list: every product, where it would go, and that nothing is loaded yet. It needs the API key like Load does.
  await as.post(`${base}/ctl/products/load/preview`).expect(400);
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  await other.post(`${base}/ctl/products/load/preview`).expect(404);
  const preview = (await as.post(`${base}/ctl/products/load/preview`).expect(200)).body.products;
  assert.deepEqual(preview.map(p => [p.name, p.category, p.loaded]).sort(), [['Second Key', 'Tools', false], ['Test Product', 'Games', false], ['Third Key', 'Tools', false]]);

  // Loading one chosen product: only its plan goes on sale, only its category is made, and category mode comes on.
  await as.post(`${base}/ctl/products/load`, { pids: [] }).expect(400);
  const one = (await as.post(`${base}/ctl/products/load`, { pids: [second.id] }).expect(200)).body;
  assert.deepEqual([one.products, one.added, one.categories_added, one.placed], [1, 1, 1, 1]);
  let products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const price = id => products.find(p => p.pid === id).plans[0].price;
  assert.deepEqual([price(product.id), price(second.id), price(third.id)], [0, 100, 0]);
  let cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  assert.equal(cats.mode, true);
  assert.deepEqual(cats.categories.map(c => [c.name, c.pids]), [['Tools', [second.id]]]);
  assert.equal((await as.post(`${base}/ctl/products/load/preview`).expect(200)).body.products.find(p => p.pid === second.id).loaded, true);

  // The bot owner's own arrangement stays: a product they moved to their own category is not pulled back by the next Load.
  const mine = (await as.post(`${base}/ctl/categories`, { name: 'My picks', emoji_id: '' }).expect(201)).body;
  await as.post(`${base}/ctl/categories/${mine.id}/products`, { pid: third.id, on: true }).expect(200);
  const all = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([all.products, all.added, all.categories_added, all.placed], [3, 2, 1, 1]);
  products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual([price(product.id), price(second.id), price(third.id)], [50, 100, 150]);
  cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  const inside = name => cats.categories.find(c => c.name === name).pids;
  assert.deepEqual([inside('Games'), inside('Tools'), inside('My picks')], [[product.id], [second.id], [third.id]]);
  // Loading again changes nothing.
  const again = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([again.added, again.categories_added, again.placed], [0, 0, 0]);
  // Deleting a default category leaves bots as they are.
  await write(agent, 'delete', `${D}/${games.id}`).expect(204);
  assert.equal((await pool.query('SELECT count(*) AS n FROM bot_categories')).rows[0].n, '3');
});
