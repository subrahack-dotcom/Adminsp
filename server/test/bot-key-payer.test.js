// Owner's rule 2027-01-01: a bot's products, prices and the wallet that pays are those of the account its Shop Collection API key belongs to.
import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { refreshBot } from '../src/auto-load.js';
import { botCatalog } from '../src/bot/catalog.js';
import { fulfilPurchase, reconcilePurchase, reservePurchase } from '../src/bot/purchases.js';
import { publicSettings } from '../src/settings.js';
import { closeAll, createProduct, createUser, harness, ownKey, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', CUSTOMER = 777000111;
const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { is_bot: true, username: 'my_shop_bot' } }) });
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body), del: path => auth(api.delete(path)) };
};
// User A hosts the bot with $10 - $1 in the wallet; user B has $10 and a special price of $1.50. Everyone else pays $2.00 (₹25 per $).
async function setup() {
  const h = await harness({ fetcher });
  const a = await createUser(h.agent, 'user_a', { startingBalance: '10' }), b = await createUser(h.agent, 'user_b', { startingBalance: '10' });
  const product = await createProduct(h.agent, { price: '2.00', keys: ['K-1', 'K-2', 'K-3'] }), planId = product.plans[0].id;
  const hosting = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 3, inr_per_usd: 25 }).expect(200);
  await h.pool.query('UPDATE product_plans SET bot_price_paise=6000 WHERE id=$1', [planId]);
  await h.pool.query('INSERT INTO custom_prices(user_id,plan_id,price_cents) VALUES ($1,$2,150)', [b.id, planId]);
  const asA = await signIn(h.api, 'user_a'), asB = await signIn(h.api, 'user_b');
  const id = (await asA.post('/api/me/hosting/bots', { planId: hosting.id, name: 'Bot of A', token: TOKEN, adminId: '8200000001', idempotencyKey: 'payer-bot-1' }).expect(201)).body.bot.id;
  await h.pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,username,wallet_paise) VALUES ($1,$2,'Ravi','ravi_k',100000)", [id, CUSTOMER]);
  const base = `/api/me/hosting/bots/${id}`;
  const bot = async () => (await h.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [id])).rows[0];
  const cents = async user => Number((await h.pool.query('SELECT balance_cents FROM users WHERE id=$1', [user.id])).rows[0].balance_cents);
  const save = key => asA.post(`${base}/ctl/settings`, { values: { store_api_key: key } });
  const reserve = async () => reservePurchase(h.pool, await bot(), CUSTOMER, planId, null);
  const buy = async () => { const r = await reserve(); return r.problem ? r : fulfilPurchase(h.pool, fetcher, await bot(), r.purchase); };
  const shown = async () => botCatalog(h.pool, await bot(), { tg_user_id: CUSTOMER });
  return { ...h, a, b, asA, asB, product, planId, base, bot, cents, save, reserve, buy, shown };
}

test("with the bot owner's own key the sale is charged to the bot owner", async () => {
  const t = await setup();
  await t.save(await ownKey(t.asA)).expect(200);
  assert.equal((await t.buy()).state, 'completed');
  assert.deepEqual([await t.cents(t.a), await t.cents(t.b)], [700, 1000]);
});

test("with another user's key the products, the cost and the wallet are that user's; the bot owner's wallet is not touched", async () => {
  const t = await setup();
  const second = await createProduct(t.agent, { price: '4.00', name: 'Hidden from B' });
  await t.pool.query('UPDATE product_plans SET bot_price_paise=12000 WHERE id=$1', [second.plans[0].id]);
  await t.pool.query('INSERT INTO hidden_products(user_id,product_id) VALUES ($1,$2)', [t.b.id, second.id]);
  assert.equal((await t.save(await ownKey(t.asB)).expect(200)).body.priced, 1);
  const list = (await t.asA.get(`${t.base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual(list.map(p => [p.name, p.plans[0].cost]), [['Test Product', 37.5]]);   // B's $1.50, and nothing B cannot buy
  const info = (await t.asA.get(`${t.base}/ctl/settings`).expect(200)).body;
  assert.deepEqual([info.api_payer, info.api_problem], ['user_b', '']);
  const done = await t.buy();
  assert.deepEqual([done.state, done.purchase.key_text], ['completed', 'K-1']);
  assert.deepEqual([await t.cents(t.a), await t.cents(t.b)], [900, 850]);
  assert.equal((await t.pool.query('SELECT user_id FROM purchase_orders')).rows[0].user_id, t.b.id);
  const order = (await t.agent.get('/api/admin/orders?status=all').expect(200)).body.data[0];
  assert.deepEqual([order.source, order.username, order.bot_username], ['bot', 'user_b', 'my_shop_bot']);
});

test("when the key's account has too little money the customer is refunded and the bot owner's wallet is not used instead", async () => {
  const t = await setup();
  await t.save(await ownKey(t.asB)).expect(200);
  await t.pool.query('UPDATE users SET balance_cents=100 WHERE id=$1', [t.b.id]);
  const done = await t.buy();
  assert.deepEqual([done.state, done.wallet], ['refunded', 100000]);
  assert.deepEqual([await t.cents(t.a), await t.cents(t.b)], [900, 100]);
});

test('a key nobody owns is not saved, and a key that stops working sells nothing and charges nobody; its bot owner is told once', async () => {
  const t = await setup();
  assert.match((await t.save('ask_shop_key_1234').expect(400)).body.error, /does not belong to any account/);
  const key = await ownKey(t.asB);
  await t.save(key).expect(200);
  assert.equal((await t.shown()).length, 1);
  await t.pool.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1', [t.b.id]);
  assert.equal((await t.shown()).length, 0);
  assert.equal((await t.buy()).problem, 'gone');
  assert.deepEqual([await t.cents(t.a), await t.cents(t.b)], [900, 1000]);
  assert.match((await t.asA.post(`${t.base}/ctl/products/load`).expect(400)).body.error, /expired or was removed/);
  for (let i = 0; i < 2; i++) await refreshBot(t.pool, fetcher, await t.bot(), await publicSettings(t.pool));
  assert.equal((await t.pool.query("SELECT 1 FROM notices WHERE title LIKE 'API key problem%'")).rowCount, 1);
  // A working key brings everything back at the prices it had.
  await t.save(await ownKey(t.asB)).expect(200);
  assert.equal((await t.shown())[0].plans[0].paise, 6000);
});

test("the bot owner's own key keeps working after it expired, and API access switched off stops another user's key", async () => {
  const t = await setup();
  await t.save(await ownKey(t.asA)).expect(200);
  await t.pool.query("UPDATE api_keys SET expires_at=now()-interval '1 day' WHERE user_id=$1", [t.a.id]);
  assert.equal((await t.buy()).state, 'completed');
  await t.save(await ownKey(t.asB)).expect(200);
  await t.pool.query('UPDATE users SET api_enabled=false WHERE id=$1', [t.b.id]);
  assert.equal((await t.buy()).problem, 'gone');
});

test('a purchase still open when the key is changed is settled with the account that paid, and never ordered twice', async () => {
  const t = await setup();
  await t.save(await ownKey(t.asB)).expect(200);
  const { purchase } = await t.reserve();
  // The server stopped after the order was charged and before the customer got the key.
  const { placeOrder } = await import('../src/orders.js');
  await placeOrder(t.pool, { user: t.b }, { planId: t.planId, idempotency_key: `bot-${purchase.id}` }, fetcher);
  await t.save(await ownKey(t.asA)).expect(200);
  const seen = await reconcilePurchase(t.pool, fetcher, await t.bot(), purchase);
  assert.deepEqual([seen.state, seen.purchase.key_text], ['completed', 'K-1']);
  assert.deepEqual([await t.cents(t.a), await t.cents(t.b)], [900, 850]);
});
