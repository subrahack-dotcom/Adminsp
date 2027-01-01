import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { costRupees, maskSecret, priceMove, productMove, storedEmoji } from '../src/routes/bot-shop.js';
import { botCatalog, findPlan } from '../src/bot/catalog.js';
import { createProduct, createUser, closeAll, harness, REAL, write, ownKey } from './helper.js';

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
// The main admin has set a default bot price on every plan made here (the smallest one, so it is lifted to the owner's cost). A plan
// with no default gets no price at all (owner's rule 2026-12-31); that rule has its own test in bot-shop.test.js.
const adminSetsBotDefaults = pool => pool.query(`CREATE FUNCTION test_bot_default() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.bot_price_paise := COALESCE(NEW.bot_price_paise,1); RETURN NEW; END';
  CREATE TRIGGER test_bot_default BEFORE INSERT ON product_plans FOR EACH ROW EXECUTE FUNCTION test_bot_default()`);
async function shopWithBot() {
  const { api, agent, pool } = await harness({ fetcher: telegram() });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  await createUser(agent, 'shop_two', { startingBalance: '10' });
  await adminSetsBotDefaults(pool);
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
test('a bot owner cannot save a user or reseller price below their cost, and a preset never puts one back', async () => {
  const { as, base, product, pool } = await shopWithBot();
  const planId = product.plans[0].id;   // costs the bot owner ₹50 ($2.00 x ₹25)
  const plan = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  const low = await as.post(`${base}/ctl/plans/${planId}`, { price: 49.99, reseller_price: 60 }).expect(400);
  assert.match(low.body.error?.message ?? low.body.error ?? low.body.message, /cannot be lower than your cost.*₹50/);
  await as.post(`${base}/ctl/plans/${planId}`, { price: 80, reseller_price: 49 }).expect(400);
  assert.deepEqual([(await plan()).price, (await plan()).reseller_price], [0, 0]);
  // Exactly the cost is allowed, and 0 still means "no reseller price".
  await as.post(`${base}/ctl/plans/${planId}`, { price: 50, reseller_price: 0 }).expect(200);
  await as.post(`${base}/ctl/plans/${planId}`, { price: 80, reseller_price: 60 }).expect(200);
  // A preset saved when the plan was cheaper: using it raises a price below today's cost to the cost.
  const preset = (await as.post(`${base}/ctl/presets`, { name: 'Old rates' }).expect(201)).body;
  await pool.query('UPDATE bot_price_preset_prices SET price_paise=1000,reseller_price_paise=0 WHERE preset_id=$1', [preset.id]);
  await as.post(`${base}/ctl/presets/${preset.id}/apply`, {}).expect(200);
  assert.deepEqual([(await plan()).price, (await plan()).reseller_price], [50, 0]);
});
test('a bot plan is priced by its owner\'s margin: cost + % or + rupees, and the price follows the cost', async () => {
  const { as, base, product, pool, bot } = await shopWithBot();
  const planId = product.plans[0].id;   // costs the bot owner ₹50 ($2.00 x ₹25)
  const plan = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  const row = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [bot.id])).rows[0];
  const pays = async reseller => (await botCatalog(pool, row, { tg_user_id: 7000000001, is_reseller: reseller }))[0]?.plans[0]?.paise;
  assert.deepEqual([(await plan()).margin, (await plan()).reseller_margin], [null, null]);
  // 20% for users, +₹5 for resellers.
  await as.post(`${base}/ctl/plans/${planId}`, { margin: { kind: 'pct', value: 20 }, reseller_margin: { kind: 'fixed', value: 5 } }).expect(200);
  let p = await plan();
  assert.deepEqual([p.visible, p.price, p.reseller_price, p.margin, p.reseller_margin], [true, 60, 55, { kind: 'pct', value: 20 }, { kind: 'fixed', value: 5 }]);
  assert.deepEqual([await pays(false), await pays(true)], [6000, 5500]);
  // The owner's cost goes $2 -> $3 (₹75): both prices move with it at once, the margins stay.
  await pool.query('UPDATE product_plans SET price_cents=300 WHERE id=$1', [planId]);
  p = await plan();
  assert.deepEqual([p.cost, p.price, p.reseller_price, p.margin], [75, 90, 80, { kind: 'pct', value: 20 }]);
  assert.deepEqual([await pays(false), await pays(true)], [9000, 8000]);
  // A margin is never negative and a percentage is at most 1000.
  await as.post(`${base}/ctl/plans/${planId}`, { margin: { kind: 'fixed', value: -1 }, reseller_margin: null }).expect(400);
  await as.post(`${base}/ctl/plans/${planId}`, { margin: { kind: 'pct', value: 1001 }, reseller_margin: null }).expect(400);
  // 0 sells at cost; no reseller margin = resellers pay the user price.
  await as.post(`${base}/ctl/plans/${planId}`, { margin: { kind: 'pct', value: 0 }, reseller_margin: null }).expect(200);
  assert.deepEqual([(await plan()).price, (await plan()).reseller_price, await pays(true)], [75, 0, 7500]);
  // No user margin = not on sale.
  await as.post(`${base}/ctl/plans/${planId}`, { margin: null, reseller_margin: null }).expect(200);
  assert.deepEqual([(await plan()).visible, await pays(false)], [false, undefined]);
  // A plain price (an older screen, a preset) is kept as a fixed margin over the cost.
  await as.post(`${base}/ctl/plans/${planId}`, { price: 100, reseller_price: 0 }).expect(200);
  assert.deepEqual([(await plan()).margin, (await plan()).price], [{ kind: 'fixed', value: 25 }, 100]);
  // A price saved before margins existed reads as a fixed margin over today's cost, so it does not move on that day.
  await pool.query('UPDATE bot_plan_prices SET margin=NULL,reseller_margin=NULL,price_paise=9000,reseller_price_paise=8000,min_price_paise=9000,reseller_min_price_paise=8000 WHERE plan_id=$1', [planId]);   // 085 gave such a row its price as the minimum
  assert.deepEqual([(await plan()).margin, (await plan()).reseller_margin, (await plan()).price], [{ kind: 'fixed', value: 15 }, { kind: 'fixed', value: 5 }, 90]);
});
test('a hidden product keeps its prices but is not live, and Hide can be undone', async () => {
  const { as, base, product, pool, bot } = await shopWithBot();
  const planId = product.plans[0].id;
  const row = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [bot.id])).rows[0];
  const customer = { tg_user_id: 7000000001, is_reseller: false };
  await as.post(`${base}/ctl/plans/${planId}`, { price: 79.5, reseller_price: 60 }).expect(200);
  assert.equal((await botCatalog(pool, row, customer)).length, 1);
  await as.post(`${base}/ctl/products/${product.id}/flags`, { hidden: true }).expect(200);
  // The bot's customers neither see it nor can buy it, even under maintenance.
  await as.post(`${base}/ctl/products/${product.id}/flags`, { maintenance: true }).expect(200);
  assert.deepEqual(await botCatalog(pool, row, customer), []);
  assert.equal(await findPlan(pool, row, customer, planId), null);
  await as.post(`${base}/ctl/products/${product.id}/flags`, { maintenance: false }).expect(200);
  let p = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0];
  assert.deepEqual([p.hidden, p.plans[0].visible, p.plans[0].price, p.plans[0].reseller_price], [true, false, 79.5, 60]);
  assert.equal((await as.get(`${base}/ctl/dashboard`).expect(200)).body.plans_live, 0);
  // Another switch does not undo Hide.
  await as.post(`${base}/ctl/products/${product.id}/flags`, { stock_out: true }).expect(200);
  assert.equal((await as.get(`${base}/ctl/products`).expect(200)).body.products[0].hidden, true);
  await as.post(`${base}/ctl/products/${product.id}/flags`, { hidden: false }).expect(200);
  p = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0];
  assert.deepEqual([p.hidden, p.plans[0].visible, p.plans[0].price], [false, true, 79.5]);
  assert.equal((await botCatalog(pool, row, customer)).length, 1);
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
  // Filters: by balance, by a rupee range, by phone, by buyers, and in order of balance.
  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,wallet_paise,phone) VALUES ($1,700003,'Mina',0,'9000000001'),($1,700004,'Zed',20000,'')", [bot.id]);
  await pool.query("INSERT INTO bot_orders(id,bot_id,tg_user_id,item,price_paise) VALUES (gen_random_uuid(),$1,700004,'Key',100)", [bot.id]);
  const ids = async query => (await as.get(`${base}/ctl/users?${query}`).expect(200)).body.users.map(u => u.user_id);
  assert.deepEqual(await ids('filter=balance&sort=high'), ['700004', '700001']);
  assert.deepEqual(await ids('filter=empty'), ['700003']);
  assert.deepEqual(await ids('filter=phone'), ['700003']);
  assert.deepEqual(await ids('filter=buyers'), ['700004']);
  assert.deepEqual(await ids('min=50&max=100'), ['700001']);
  assert.deepEqual(await ids('sort=low'), ['700003', '700001', '700004']);
  const listed = (await as.get(`${base}/ctl/users?min=10`).expect(200)).body;
  assert.deepEqual([listed.filters, listed.total], [true, 2]);
  await as.get(`${base}/ctl/users?filter=nope`).expect(400);
  // View all details: one customer's orders, payments, wallet lines and referral, never another bot's customer and nothing about the supplier.
  await pool.query("UPDATE bot_users SET referred_by=700001,phone='9000000004' WHERE bot_id=$1 AND tg_user_id=700004", [bot.id]);
  await pool.query(`INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise,status,paid_by,key_text,served_by,old_ref,old_details)
    VALUES (gen_random_uuid(),$1,700004,gen_random_uuid(),'Key 1 Day',9000,'completed','wallet','KEY-123','secret-supplier','OLD-1','{"gateway_ref":"fg_ABC"}'),
           (gen_random_uuid(),$1,700004,gen_random_uuid(),'Key 7 Day',5000,'refunded','upi','','','','{}')`, [bot.id]);
  await pool.query("INSERT INTO bot_deposits(id,bot_id,tg_user_id,amount_paise,gateway_order_id,status,expires_at,paid_at) VALUES (gen_random_uuid(),$1,700004,20000,'pp_1','paid',now(),now())", [bot.id]);
  await pool.query("INSERT INTO bot_wallet_lines(id,bot_id,tg_user_id,delta_paise,note,created_at) VALUES (gen_random_uuid(),$1,700004,300,'Bonus',now())", [bot.id]);
  const seen = (await as.get(`${base}/ctl/users/700004/details`).expect(200)).body;
  assert.deepEqual([seen.user.phone, seen.user.wallet_inr, seen.user.referred_by.name, seen.totals.orders, seen.totals.delivered, seen.totals.refunded, seen.totals.spent_inr, seen.totals.paid_inr],
    ['9000000004', 200, 'Ravi', 2, 1, 1, 90, 200]);
  const got = seen.orders.find(o => o.status === 'completed');
  assert.deepEqual([got.item, got.key, got.ref, got.payment_ref, seen.payments[0].ref, seen.wallet[0].note, seen.wallet[0].amount_inr], ['Key 1 Day', 'KEY-123', 'OLD-1', 'fg_ABC', 'pp_1', 'Bonus', 3]);
  assert.ok(!JSON.stringify(seen).includes('secret-supplier'));
  assert.equal((await as.get(`${base}/ctl/users/700001/details`).expect(200)).body.user.referrals, 1);
  await as.get(`${base}/ctl/users/799999/details`).expect(404);
  assert.equal(listed.details, true);
  await pool.query('DELETE FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=700004', [bot.id]);
  await pool.query('DELETE FROM bot_users WHERE bot_id=$1 AND tg_user_id IN (700003,700004)', [bot.id]);
  assert.equal((await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: 25.5 }).expect(200)).body.wallet_inr, 75.5);
  await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: -100 }).expect(409);
  assert.equal((await as.post(`${base}/ctl/users/700001/balance`, { amount_inr: -75.5 }).expect(200)).body.wallet_inr, 0);
  await as.post(`${base}/ctl/users/700001/flags`, { is_banned: true }).expect(200);
  assert.equal((await as.get(`${base}/ctl/users?filter=banned`).expect(200)).body.users.length, 1);
  await as.post(`${base}/ctl/users/700002/flags`, { is_banned: true }).expect(404);
  // A customer's own price cannot be under the bot owner's cost (₹50) either.
  await as.post(`${base}/ctl/users/700001/prices`, { plan_id: product.plans[0].id, price: 40 }).expect(400);
  await as.post(`${base}/ctl/users/700001/prices`, { plan_id: product.plans[0].id, price: 60 }).expect(200);
  assert.deepEqual((await as.get(`${base}/ctl/users/700001/prices`).expect(200)).body.prices, [{ plan_id: product.plans[0].id, price: 60 }]);
  await as.del(`${base}/ctl/users/700001/prices/${product.plans[0].id}`).expect(204);
});

test('a broadcast with nobody to send to finishes at once; with users it waits for the bot and cannot be doubled', async () => {
  const { as, base, pool, bot } = await shopWithBot();
  assert.equal((await as.get(`${base}/broadcast`).expect(200)).body.state, 'idle');
  await as.post(`${base}/broadcast`, { text: 'Hello' }).expect(201);
  assert.deepEqual((await as.get(`${base}/broadcast`).expect(200)).body, { state: 'done', total: 0, sent: 0, failed: 0, blocked: 0, max_buttons: 2, button_colors: ['red', 'green', 'blue', 'yellow'], can_test: true, emoji_tokens: true, text_styles: true });
  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id) VALUES ($1,700001),($1,700002)", [bot.id]);
  await as.post(`${base}/broadcast`, { text: 'x'.repeat(3501) }).expect(400);
  await as.post(`${base}/broadcast`, { text: 'Sale today' }).expect(201);
  assert.deepEqual((await as.get(`${base}/broadcast`).expect(200)).body, { state: 'running', total: 2, sent: 0, failed: 0, blocked: 0, max_buttons: 2, button_colors: ['red', 'green', 'blue', 'yellow'], can_test: true, emoji_tokens: true, text_styles: true });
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

test('a new bot shows no shop product; saving its API key puts every plan on sale at the default price; Load keeps the margins the bot owner set, so a price follows the cost and is never below it', async () => {
  const { as, other, base, agent, pool, product } = await shopWithBot();
  const second = await createProduct(agent, { price: '4.00', name: 'Second Key' });
  await as.post(`${base}/ctl/plans/${product.plans[0].id}`, { price: 79.5, reseller_price: 60 }).expect(200);
  await other.post(`${base}/ctl/products/load`).expect(404);
  // No API key set: nothing is loaded and the owner is told why.
  const refused = (await as.post(`${base}/ctl/products/load`).expect(400)).body;
  assert.match(refused.error, /API key is not set/);
  assert.equal((await as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === second.id).plans[0].price, 0);
  // Saving the key for the first time prices the plan that had no price; the one the owner typed is left alone.
  assert.equal((await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200)).body.priced, 1);
  let products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const price = id => products.find(p => p.pid === id).plans[0];
  assert.deepEqual([price(product.id).price, price(product.id).reseller_price], [79.5, 60]);
  assert.deepEqual([price(second.id).price, price(second.id).visible], [100, true]);            // $4.00 x ₹25 = the seller's shop price
  assert.equal((await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200)).body.priced, 0);   // changing the key prices nothing again
  // Load: nothing new to price, and the owner's own user and reseller price stay.
  const loaded = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([loaded.products, loaded.plans, loaded.added], [2, 2, 0]);
  products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual([price(product.id).price, price(product.id).reseller_price], [79.5, 60]);
  // The shop's price for the owner rises ($2 -> $4 = ₹100): the owner's margins (+₹29.50, +₹10 over the old ₹50) stay, so both prices rise with it.
  await pool.query('UPDATE product_plans SET price_cents=400 WHERE id=$1', [product.plans[0].id]);
  assert.equal((await as.post(`${base}/ctl/products/load`).expect(200)).body.added, 1);
  products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual([price(product.id).price, price(product.id).reseller_price, price(product.id).cost], [129.5, 110, 100]);
  assert.equal((await as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  // The tick box in the Load pop-up: only then are the owner's margins replaced by the default price (here the cost, with no reseller price).
  assert.equal((await as.post(`${base}/ctl/products/load`, { pids: [product.id], reset: true }).expect(200)).body.added, 1);
  products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual([price(product.id).price, price(product.id).reseller_price, price(product.id).margin, price(product.id).reseller_margin], [100, 0, { kind: 'fixed', value: 0 }, null]);
});

plain('a bot price change is judged against the original at the last Load', () => {
  assert.equal(priceMove(6000, 5000), 'up');
  assert.equal(priceMove(4000, 5000), 'down');
  assert.equal(priceMove(5000, 5000), '');
  assert.equal(priceMove(5000, null), '');   // never loaded: nothing to compare
  assert.equal(productMove(['', 'down', 'up']), 'up');
  assert.equal(productMove(['', 'down']), 'down');
});
test('after a Load the bot owner is told only that the original went up or down, whatever price they typed', async () => {
  const { as, base, pool, product } = await shopWithBot();
  
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  const planId = product.plans[0].id;
  const preview = async () => (await as.post(`${base}/ctl/products/load/preview`).expect(200)).body.products.find(p => p.pid === product.id);
  const listed = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === product.id);
  assert.equal((await preview()).change, '');
  await as.post(`${base}/ctl/products/load`).expect(200);
  assert.deepEqual([(await listed()).plans[0].cost, (await listed()).change, (await preview()).change], [50, '', '']);
  // The owner's own selling price is not the original: typing a higher one is no price change.
  await as.post(`${base}/ctl/plans/${planId}`, { price: 90, reseller_price: 70 }).expect(200);
  assert.deepEqual([(await listed()).change, (await preview()).change], ['', '']);
  // The shop raises its price for the seller: original ₹50 → ₹75; the owner's +₹40 margin carries the price to ₹115.
  await pool.query('UPDATE product_plans SET price_cents=300 WHERE id=$1', [planId]);
  let now = await listed();
  assert.deepEqual([now.change, now.plans[0].change, now.plans[0].cost, now.plans[0].price, (await preview()).change], ['up', 'up', 75, 115, 'up']);
  // And lowers it below the last Load.
  await pool.query('UPDATE product_plans SET price_cents=100 WHERE id=$1', [planId]);
  assert.deepEqual([(await listed()).change, (await preview()).change], ['down', 'down']);
  // Loading takes the new original in; nothing is left to report.
  await as.post(`${base}/ctl/products/load`, { pids: [product.id] }).expect(200);
  now = await listed();
  assert.deepEqual([now.change, now.plans[0].cost, (await preview()).change], ['', 25, '']);
});

test('a product switched off in the main shop stays in Manage My Shop and is marked as under maintenance', async () => {
  const { as, base, pool, product } = await shopWithBot();
  await pool.query('UPDATE products SET disabled=true WHERE id=$1', [product.id]);
  await pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [product.id]);
  const p = (await as.get(`${base}/ctl/products`).expect(200)).body.products[0];
  assert.deepEqual([p.pid, p.disabled, p.maintenance, p.plans.length], [product.id, true, true, 1]);
});

test('the admin\'s default categories are made in a bot by Load, with only the chosen products loaded and filed', async () => {
  const { as, other, base, agent, pool, product, bot } = await shopWithBot();
  const second = await createProduct(agent, { price: '4.00', name: 'Second Key' });
  const third = await createProduct(agent, { price: '6.00', name: 'Third Key' });
  const D = '/api/admin/hosted-bots/default-categories';
  // The admin's list: two categories; a product may sit in both.
  const games = (await write(agent, 'post', D, { name: 'Games', emoji: '🎮' }).expect(201)).body;
  const tools = (await write(agent, 'post', D, { name: 'Tools', emoji: '' }).expect(201)).body;
  await write(agent, 'post', D, { name: 'games', emoji: '' }).expect(409);
  await write(agent, 'post', `${D}/${games.id}/products`, { pid: product.id, on: true }).expect(200);
  await write(agent, 'post', `${D}/${games.id}/products`, { pid: second.id, on: true }).expect(200);
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: second.id, on: true }).expect(200);   // stays in Games too
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: third.id, on: true }).expect(200);
  const list = (await agent.get(D).expect(200)).body;
  assert.deepEqual(list.categories.map(c => [c.name, c.emoji, c.pids.length]), [['Games', '🎮', 2], ['Tools', '', 2]]);
  assert.equal(list.products.length, 3);
  assert.equal(list.multi, true);
  await as.get(D).expect(r => assert.ok(r.status === 401 || r.status === 403));   // a seller cannot read or change the admin's list

  // The pop-up list: every product, where it would go, and that nothing is loaded yet. It needs the API key like Load does.
  await as.post(`${base}/ctl/products/load/preview`).expect(400);
  await pool.query(`UPDATE hosted_bots SET settings=settings||jsonb_build_object('store_api_key',$2::text) WHERE id=$1`, [bot.id, await ownKey(as)]);   // a key from before 2026-12-25: nothing was priced by itself
  await other.post(`${base}/ctl/products/load/preview`).expect(404);
  const preview = (await as.post(`${base}/ctl/products/load/preview`).expect(200)).body.products;
  assert.deepEqual(preview.map(p => [p.name, p.category, p.loaded]).sort(), [['Second Key', 'Games, Tools', false], ['Test Product', 'Games', false], ['Third Key', 'Tools', false]]);

  // Loading one chosen product: only its plan goes on sale, both of its categories are made with it inside, and category mode comes on.
  await as.post(`${base}/ctl/products/load`, { pids: [] }).expect(400);
  const one = (await as.post(`${base}/ctl/products/load`, { pids: [second.id] }).expect(200)).body;
  assert.deepEqual([one.products, one.added, one.categories_added, one.placed], [1, 1, 2, 2]);
  let products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const price = id => products.find(p => p.pid === id).plans[0].price;
  assert.deepEqual([price(product.id), price(second.id), price(third.id)], [0, 100, 0]);
  let cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  assert.equal(cats.mode, true);
  assert.deepEqual(cats.categories.map(c => [c.name, c.pids]), [['Games', [second.id]], ['Tools', [second.id]]]);
  assert.equal((await as.post(`${base}/ctl/products/load/preview`).expect(200)).body.products.find(p => p.pid === second.id).loaded, true);

  // The bot owner's own arrangement stays: a product they moved to their own category is not pulled back by the next Load.
  const mine = (await as.post(`${base}/ctl/categories`, { name: 'My picks', emoji_id: '' }).expect(201)).body;
  await as.post(`${base}/ctl/categories/${mine.id}/products`, { pid: third.id, on: true }).expect(200);
  const all = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([all.products, all.added, all.categories_added, all.placed], [3, 2, 0, 1]);
  products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual([price(product.id), price(second.id), price(third.id)], [50, 100, 150]);
  cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  let inside = name => cats.categories.find(c => c.name === name).pids.slice().sort();
  assert.deepEqual([inside('Games'), inside('Tools'), inside('My picks')], [[product.id, second.id].sort(), [second.id], [third.id]]);
  // Loading again changes nothing.
  const again = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([again.added, again.categories_added, again.placed], [0, 0, 0]);
  // A product the admin adds to one more category later is filed there by the next Load, and stays in the first one.
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: product.id, on: true }).expect(200);
  const more = (await as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([more.categories_added, more.placed], [0, 1]);
  cats = (await as.get(`${base}/ctl/categories`).expect(200)).body;
  inside = name => cats.categories.find(c => c.name === name).pids.slice().sort();
  assert.deepEqual([inside('Games'), inside('Tools'), inside('My picks')], [[product.id, second.id].sort(), [product.id, second.id].sort(), [third.id]]);
  // Switching a product off in one default category leaves it in the other.
  await write(agent, 'post', `${D}/${tools.id}/products`, { pid: second.id, on: false }).expect(200);
  assert.deepEqual((await agent.get(D).expect(200)).body.categories.map(c => [c.name, c.pids.includes(second.id)]), [['Games', true], ['Tools', false]]);
  // Deleting a default category leaves bots as they are.
  await write(agent, 'delete', `${D}/${games.id}`).expect(204);
  assert.equal((await pool.query('SELECT count(*) AS n FROM bot_categories')).rows[0].n, '3');
});
test('every bot price preset has a code: pasted in another bot it adds a copy, and using it never sets a price below that owner\'s cost', async () => {
  const { agent, as, other, base, product, pool } = await shopWithBot();
  const planId = product.plans[0].id;   // costs a bot owner ₹50
  await as.post(`${base}/ctl/plans/${planId}`, { price: 80, reseller_price: 60 }).expect(200);
  await as.post(`${base}/ctl/presets`, { name: 'Sale rates' }).expect(201);
  const hosting = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '2 Days', days: 2, price: '1.00' }).expect(201)).body;
  const bot2 = (await other.post('/api/me/hosting/bots', { planId: hosting.id, name: 'Second Shop', token: TOKEN2, adminId: '8200000002', idempotencyKey: 'shop-buy-2' }).expect(201)).body.bot;
  const base2 = `/api/me/hosting/bots/${bot2.id}`;
  const code = (await as.get(`${base}/ctl/presets`).expect(200)).body.presets[0].share_code;
  assert.match(code, /^BP-[A-Z2-9]{10}$/);
  assert.equal((await as.get(`${base}/ctl/presets`).expect(200)).body.presets[0].share_code, code);
  await other.post(`${base2}/ctl/presets/import`, { code: 'SP-AAAAAAAAAA' }).expect(400);   // a sub-seller preset's code
  await other.post(`${base2}/ctl/presets/import`, { code: 'BP-AAAAAAAAAA' }).expect(404);
  // The other bot gets a copy; nothing is on sale there until its owner uses it.
  const plan2 = async () => (await other.get(`${base2}/ctl/products`).expect(200)).body.products[0].plans[0];
  const copy = (await other.post(`${base2}/ctl/presets/import`, { code }).expect(201)).body;
  assert.deepEqual([copy.name, copy.plans], ['Sale rates', 1]);
  assert.deepEqual([(await plan2()).price, (await plan2()).reseller_price], [0, 0]);
  assert.notEqual((await other.get(`${base2}/ctl/presets`).expect(200)).body.presets[0].share_code, code);
  // A price below the taker's cost is raised to the cost when used.
  await pool.query('UPDATE bot_price_preset_prices SET reseller_price_paise=1000 WHERE preset_id=$1', [copy.id]);
  await other.post(`${base2}/ctl/presets/${copy.id}/apply`, {}).expect(200);
  assert.deepEqual([(await plan2()).price, (await plan2()).reseller_price], [80, 50]);
});

// Owner's rule (2026-12-29): the shop's default bot price goes on a plan the first time only. Once a plan is in the bot, its owner decides:
// a price they removed stays removed after a Load, and only the tick box in the Load pop-up brings the default back.
test('Load never puts the default price back on a plan whose owner removed the user or reseller price; only the reset tick box does', async () => {
  const { as, base, pool, product } = await shopWithBot();
  const plan = product.plans[0].id;
  // The main admin's default bot prices: ₹90 for users, ₹70 for resellers (the owner's cost is ₹50).
  await pool.query('UPDATE product_plans SET bot_price_paise=9000,bot_reseller_price_paise=7000 WHERE id=$1', [plan]);
  assert.equal((await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200)).body.priced, 1);
  const read = async () => { const p = (await as.get(`${base}/ctl/products`).expect(200)).body.products.find(x => x.pid === product.id).plans[0]; return [p.price, p.reseller_price, p.margin, p.reseller_margin]; };
  // First time: the plan is new to the bot, so it gets the default prices, kept as margins over the cost.
  assert.deepEqual(await read(), [90, 70, { kind: 'fixed', value: 40 }, { kind: 'fixed', value: 20 }]);
  // The owner sets their own user margin and removes the reseller price.
  await as.post(`${base}/ctl/plans/${plan}`, { margin: { kind: 'fixed', value: 5 }, reseller_margin: null }).expect(200);
  assert.equal((await as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  assert.deepEqual(await read(), [55, 0, { kind: 'fixed', value: 5 }, null]);
  // The owner takes the plan off sale altogether: a Load leaves it off sale.
  await as.post(`${base}/ctl/plans/${plan}`, { margin: null, reseller_margin: null }).expect(200);
  assert.equal((await as.post(`${base}/ctl/products/load`, { pids: [product.id] }).expect(200)).body.added, 0);
  assert.deepEqual(await read(), [0, 0, null, null]);
  // The cost rises ($2 -> $3 = ₹75) while the owner has a margin again: the margin stays, only the price follows the cost.
  await as.post(`${base}/ctl/plans/${plan}`, { margin: { kind: 'fixed', value: 5 }, reseller_margin: null }).expect(200);
  await pool.query('UPDATE product_plans SET price_cents=300 WHERE id=$1', [plan]);
  await as.post(`${base}/ctl/products/load`).expect(200);
  assert.deepEqual(await read(), [80, 0, { kind: 'fixed', value: 5 }, null]);
  // Only the tick box asks for the default prices again.
  assert.equal((await as.post(`${base}/ctl/products/load`, { pids: [product.id], reset: true }).expect(200)).body.added, 1);
  // The ₹70 reseller default is below the new ₹75 cost, so it is lifted to the cost.
  assert.deepEqual(await read(), [90, 75, { kind: 'fixed', value: 15 }, { kind: 'fixed', value: 0 }]);
});

// Owner's rule (2026-12-31): a plan's first Load gets the admin's default bot price only where the admin set one.
test('a plan the admin set no default price for gets no price on Load, and keeps a margin when the reset box is ticked', async () => {
  const { as, base, pool, product } = await shopWithBot();
  const plan = product.plans[0].id;
  await pool.query('UPDATE product_plans SET bot_price_paise=NULL,bot_reseller_price_paise=NULL WHERE id=$1', [plan]);
  const read = async () => { const p = (await as.get(`${base}/ctl/products`).expect(200)).body.products.find(x => x.pid === product.id).plans[0]; return [p.price, p.margin]; };
  assert.equal((await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200)).body.priced, 0);
  assert.equal((await as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  assert.deepEqual(await read(), [0, null]);
  await as.post(`${base}/ctl/plans/${plan}`, { margin: { kind: 'fixed', value: 5 }, reseller_margin: null }).expect(200);
  await as.post(`${base}/ctl/products/load`, { reset: true }).expect(200);
  assert.deepEqual(await read(), [55, { kind: 'fixed', value: 5 }]);
});

test('a bot price never falls when the cost falls: selling price = the higher of the owner\'s last saved price and cost + the saved margin, for users and resellers', async () => {
  const { as, base, product, pool, bot } = await shopWithBot();
  const planId = product.plans[0].id;
  const plan = async () => (await as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0];
  const row = (await pool.query('SELECT * FROM hosted_bots WHERE id=$1', [bot.id])).rows[0];
  const pays = async reseller => (await botCatalog(pool, row, { tg_user_id: 7000000001, is_reseller: reseller }))[0]?.plans[0]?.paise;
  const cost = rupees => pool.query('UPDATE product_plans SET price_cents=$2 WHERE id=$1', [planId, rupees * 4]);   // ₹25 a dollar
  const kept = async () => { const r = (await pool.query('SELECT * FROM bot_plan_prices WHERE bot_id=$1 AND plan_id=$2', [bot.id, planId])).rows[0];
    return [r.margin, Number(r.min_price_paise), r.reseller_margin, Number(r.reseller_min_price_paise)]; };
  const fixed = value => ({ kind: 'fixed', value });
  // What every place shows and charges: the price list, and a user and a reseller in the bot.
  const sells = async () => { const p = await plan(); assert.deepEqual([await pays(false), await pays(true)], [p.price * 100, (p.reseller_price || p.price) * 100]); return [p.price, p.reseller_price]; };
  const save = (margin, reseller) => as.post(`${base}/ctl/plans/${planId}`, { margin, reseller_margin: reseller }).expect(200);

  // Cost 40, user price 60 (margin 20), reseller price 50 (margin 10).
  await cost(40);
  await save(fixed(20), fixed(10));
  assert.deepEqual(await sells(), [60, 50]);
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(10), 5000]);
  // Cost 30: the prices stay, the margin today is 30 / 20; nothing the owner saved moved.
  await cost(30);
  assert.deepEqual(await sells(), [60, 50]);
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(10), 5000]);
  // Save pressed without a change sends today's margins (30 / 20): the saved margins stay 20 / 10.
  await save(fixed(30), fixed(20));
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(10), 5000]);
  // Cost back to 40.
  await cost(40);
  assert.deepEqual(await sells(), [60, 50]);
  // Cost 50: cost + the saved margin. Save without a change there does not raise the minimum.
  await cost(50);
  assert.deepEqual(await sells(), [70, 60]);
  await save(fixed(20), fixed(10));
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(10), 5000]);
  // Cost from 50 back to 40: 60 again (owner's choice 2026-12-31).
  await cost(40);
  assert.deepEqual(await sells(), [60, 50]);
  // At cost 30 the owner saves 50 for users and 45 for resellers: the new minimums, with margins 20 and 15.
  await cost(30);
  await save(fixed(20), fixed(15));
  assert.deepEqual(await sells(), [50, 45]);
  assert.deepEqual(await kept(), [fixed(20), 5000, fixed(15), 4500]);
  await cost(40);
  assert.deepEqual(await sells(), [60, 55]);
  await cost(20);
  assert.deepEqual(await sells(), [50, 45]);
  // A plain price (an older screen) is the same save: at cost 20, 55 / 50 are the new minimums with margins 35 / 30.
  await as.post(`${base}/ctl/plans/${planId}`, { price: 55, reseller_price: 50 }).expect(200);
  assert.deepEqual(await kept(), [fixed(35), 5500, fixed(30), 5000]);
  // Nothing is saved below the cost.
  await as.post(`${base}/ctl/plans/${planId}`, { margin: fixed(-1), reseller_margin: null }).expect(400);
  await as.post(`${base}/ctl/plans/${planId}`, { price: 19, reseller_price: 0 }).expect(400);
  await as.post(`${base}/ctl/plans/${planId}`, { price: 55, reseller_price: 19 }).expect(400);
  assert.deepEqual(await kept(), [fixed(35), 5500, fixed(30), 5000]);

  // A percentage margin: 50% at cost 40 = 60, 25% for resellers = 50.
  await cost(40);
  await save({ kind: 'pct', value: 50 }, { kind: 'pct', value: 25 });
  assert.deepEqual(await sells(), [60, 50]);
  await cost(30);
  assert.deepEqual(await sells(), [60, 50]);   // 45 / 37.5 would be lower
  await cost(50);
  assert.deepEqual(await sells(), [75, 62.5]);
  await cost(40);
  assert.deepEqual(await sells(), [60, 50]);
  // Taking a price off clears its minimum too.
  await save({ kind: 'pct', value: 50 }, null);
  assert.deepEqual([(await sells())[1], (await kept())[3]], [0, 0]);

  // A preset: saved at cost 40 with 60 / 50, used at cost 40 after other prices were set.
  await save(fixed(20), fixed(10));
  const preset = (await as.post(`${base}/ctl/presets`, { name: 'Usual' }).expect(201)).body;
  await save(fixed(100), fixed(90));
  await as.post(`${base}/ctl/presets/${preset.id}/apply`).expect(200);
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(10), 5000]);
  await cost(30);
  assert.deepEqual(await sells(), [60, 50]);
  await cost(50);
  assert.deepEqual(await sells(), [70, 60]);

  // Use default (reseller): the default is the new reseller minimum; the user side is untouched.
  await pool.query('UPDATE product_plans SET bot_reseller_price_paise=6500 WHERE id=$1', [planId]);
  await as.post(`${base}/ctl/products/reseller-default`).expect(200);
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(15), 6500]);
  await cost(30);
  assert.deepEqual(await sells(), [60, 65]);

  // Load changes the cost only; Load with the reset box clears the minimums and prices the plan like a new one (the default, here the cost).
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  await pool.query('UPDATE product_plans SET bot_reseller_price_paise=NULL WHERE id=$1', [planId]);
  await as.post(`${base}/ctl/products/load`, {}).expect(200);
  assert.deepEqual(await kept(), [fixed(20), 6000, fixed(15), 6500]);
  await as.post(`${base}/ctl/products/load`, { reset: true }).expect(200);
  assert.deepEqual(await sells(), [30, 0]);
  assert.deepEqual(await kept(), [fixed(0), 3000, null, 0]);
});
