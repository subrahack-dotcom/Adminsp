import { paidPlanMessage } from '../src/bot/screens.js';
import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { cleanKeys, OWN_LIMITS } from '../src/bot/own-stock.js';
import { readFileSync } from 'node:fs';
import { loadDirect } from '../src/bot/direct.js';
import { saveUpstream } from '../src/upstream.js';
import { settleStock } from '../src/routes/bot-shop.js';
import { createProduct, createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
// A stand-in for Telegram that records every call and never sees the network.
function telegram() {
  const calls = [];
  const f = async (url, init) => {
    const method = String(url).split('/').pop();
    calls.push({ method, body: init?.body && !(init.body instanceof FormData) ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' } : true }) };
  };
  f.of = method => calls.filter(c => c.method === method);
  return f;
}
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body), del: path => auth(api.delete(path)) };
};
// A reseller with a hosted bot and NO product API key saved: own products must work for every reseller as they are.
async function shop() {
  const fetcher = telegram();
  const h = await harness({ fetcher, env: { PUBLIC_URL: 'https://shop-server.example.test', SPIN_DELAY_MS: '0' } });
  await createUser(h.agent, 'bot_owner', { startingBalance: '10' });
  await createUser(h.agent, 'other_seller', { startingBalance: '10' });
  await createProduct(h.agent, { price: '2.00', name: 'Windows Key' });
  const plan = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(h.api, 'bot_owner');
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'Raj Keys', token: TOKEN, adminId: '8200000001', idempotencyKey: 'own-buy-01' }).expect(201)).body.bot;
  const secret = fetcher.of('setWebhook')[0].body.secret_token;
  let n = 0;
  const from = { id: 555000111, first_name: 'Asha', username: 'asha_k' };
  const update = payload => h.api.post(`/api/telegram/${bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', secret).send({ update_id: ++n, ...payload });
  const text = t => update({ message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: t } });
  const press = data => update({ callback_query: { id: 'cb1', from, data, message: { message_id: 7, chat: { id: from.id, type: 'private' } } } });
  const lastEdit = () => fetcher.of('editMessageText').at(-1).body;
  const lastSent = () => fetcher.of('sendMessage').filter(c => c.body.chat_id === from.id).at(-1).body.text;
  const lastMsg = () => fetcher.of('sendMessage').filter(c => c.body.chat_id === from.id).at(-1).body;
  const wallet = async () => Number((await h.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, from.id])).rows[0].wallet_paise);
  const sellerCents = async () => Number((await h.pool.query("SELECT balance_cents FROM users WHERE username='bot_owner'")).rows[0].balance_cents);
  return { ...h, as, other: await signIn(h.api, 'other_seller'), bot, base: `/api/me/hosting/bots/${bot.id}`, from, text, press, lastEdit, lastSent, lastMsg, wallet, sellerCents };
}
const own = async t => (await t.as.get(`${t.base}/ctl/own`).expect(200)).body;

plain('pasted keys are trimmed, emptied of blank lines and repeats; none, more than 500 or an over-long key is refused', () => {
  assert.deepEqual(cleanKeys(' KEY-1 \r\n\nKEY-2\nKEY-1\n  '), ['KEY-1', 'KEY-2']);
  assert.deepEqual(cleanKeys([' A ', 'B', 'A', '']), ['A', 'B']);
  assert.equal(cleanKeys(Array.from({ length: 500 }, (_, i) => `K${i}`)).length, 500);
  assert.throws(() => cleanKeys(''), /Paste at least one key/);
  assert.throws(() => cleanKeys(Array.from({ length: 501 }, (_, i) => `K${i}`)), /at most 500 keys at a time/);
  assert.throws(() => cleanKeys(['x'.repeat(501)]), /at most 500 characters/);
  assert.deepEqual(OWN_LIMITS, { products: 50, plans: 20, upload: 500, stock: 5000, key_length: 500 });
});

test('a reseller makes own products with plans and prices, uploads keys, sees stock, and removes keys, plans and products; no other seller can touch them', async () => {
  const t = await shop();
  assert.deepEqual((await own(t)).products, []);
  // A product starts with its first plan and price.
  await t.as.post(`${t.base}/ctl/own`, { name: '', label: '1 Month', price: 199 }).expect(400);
  await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: -1 }).expect(400);
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199, reseller_price: 150 }).expect(201)).body;
  await t.as.post(`${t.base}/ctl/own`, { name: 'netflix', label: 'Any', price: 5 }).expect(409);   // same name, whatever the capitals
  const year = (await t.as.post(`${t.base}/ctl/own/${made.id}/plans`, { label: '1 Year', price: 999 }).expect(201)).body.id;
  await t.as.post(`${t.base}/ctl/own/${made.id}/plans`, { label: '1 YEAR', price: 5 }).expect(409);
  let list = await own(t);
  assert.deepEqual(list.limits, OWN_LIMITS);
  assert.deepEqual(list.products.map(p => [p.name, p.plans.map(pl => [pl.label, pl.price, pl.stock, pl.sold])]), [['Netflix', [['1 Month', 199, 0, 0], ['1 Year', 999, 0, 0]]]]);
  // Keys: one per line, repeats and keys already in stock are skipped, at most 500 at a time.
  const keys = `${t.base}/ctl/own/plans/${made.plan_id}/keys`;
  assert.deepEqual((await t.as.post(keys, { keys: [' NF-1 ', 'NF-2', 'NF-1', ''] }).expect(201)).body, { added: 2, skipped: 0, stock: 2 });
  assert.deepEqual((await t.as.post(keys, { keys: ['NF-2', 'NF-3'] }).expect(201)).body, { added: 1, skipped: 1, stock: 3 });
  await t.as.post(keys, { keys: [] }).expect(400);
  await t.as.post(keys, { keys: Array.from({ length: 501 }, (_, i) => `K${i}`) }).expect(400);
  assert.equal((await t.as.post(`${t.base}/ctl/own/plans/${year}/keys`, { keys: Array.from({ length: 500 }, (_, i) => `Y${i}`) }).expect(201)).body.added, 500);
  list = await own(t);
  assert.deepEqual(list.products[0].plans.map(pl => pl.stock), [3, 500]);
  // The product is in the bot's product list as the reseller's own, at the saved prices, with its stock and no cost.
  const inShop = (await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.find(p => p.pid === made.id);
  assert.equal(inShop.own, true);
  assert.deepEqual(inShop.plans.map(pl => [pl.duration, pl.price, pl.reseller_price, pl.visible, pl.cost, pl.stock]), [['1 Month', 199, 150, true, 0, 3], ['1 Year', 999, 0, true, 0, 500]]);
  // Unsold keys are listed oldest first; one can be removed, or all after an explicit yes.
  const unsold = (await t.as.get(keys).expect(200)).body.keys;
  assert.deepEqual(unsold.map(k => k.key), ['NF-1', 'NF-2', 'NF-3']);
  await t.as.del(`${keys}/${unsold[1].id}`).expect(204);
  await t.as.del(`${keys}/${unsold[1].id}`).expect(409);
  assert.deepEqual((await t.as.get(keys).expect(200)).body.keys.map(k => k.key), ['NF-1', 'NF-3']);
  await t.as.del(keys).expect(400);
  assert.deepEqual((await t.as.del(`${keys}?all=yes`).expect(200)).body, { removed: 2 });
  assert.equal((await own(t)).products[0].plans[0].stock, 0);
  // Another seller cannot see or change any of it.
  await t.other.get(`${t.base}/ctl/own`).expect(404);
  await t.other.post(keys, { keys: ['X'] }).expect(404);
  await t.other.del(`${t.base}/ctl/own/${made.id}`).expect(404);
  // Deleting a plan, then the product, takes their prices and unsold keys with them.
  await t.as.del(`${t.base}/ctl/own/plans/${year}`).expect(204);
  assert.deepEqual((await own(t)).products[0].plans.map(pl => pl.label), ['1 Month']);
  await t.as.del(`${t.base}/ctl/own/${made.id}`).expect(204);
  assert.deepEqual((await own(t)).products, []);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_own_keys WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_plan_prices WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
});

test('with Duplicate alert on, a key typed twice or already in the bot (any plan, sold or unsold) stops the upload and is named; with it off duplicates are added', async () => {
  const t = await shop();
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199 }).expect(201)).body;
  const year = (await t.as.post(`${t.base}/ctl/own/${made.id}/plans`, { label: '1 Year', price: 999 }).expect(201)).body.id;
  const keys = `${t.base}/ctl/own/plans/${made.plan_id}/keys`, yearKeys = `${t.base}/ctl/own/plans/${year}/keys`;
  assert.equal((await own(t)).dup_alert, true);   // on until the owner switches it off
  assert.deepEqual((await t.as.post(keys, { keys: ['NF-1', 'NF-2'], dup_alert: true }).expect(201)).body, { added: 2, skipped: 0, stock: 2 });
  // Typed twice in one list (letter case does not matter): nothing is added.
  let got = (await t.as.post(yearKeys, { keys: ['Y-1', 'y-1', 'Y-2'], dup_alert: true }).expect(200)).body;
  assert.equal(got.added, 0); assert.deepEqual(got.duplicates, [{ key: 'Y-1', kind: 'list', where: 'Typed 2 times in this list' }]);
  // Already in another plan of this bot.
  got = (await t.as.post(yearKeys, { keys: ['Y-1', 'nf-2', 'Y-2'], dup_alert: true }).expect(200)).body;
  assert.deepEqual(got.duplicates, [{ key: 'nf-2', kind: 'stock', where: 'Already in Netflix — 1 Month (in stock)' }]);
  assert.equal((await own(t)).products[0].plans[1].stock, 0);
  // A key that was sold is still a duplicate.
  await t.pool.query("UPDATE bot_own_keys SET purchase_id=gen_random_uuid(),sold_at=now() WHERE bot_id=$1 AND key_text='NF-1'", [t.bot.id]);
  got = (await t.as.post(keys, { keys: ['NF-1', 'NF-9'], dup_alert: true }).expect(200)).body;
  assert.deepEqual(got.duplicates, [{ key: 'NF-1', kind: 'stock', where: 'Already in Netflix — 1 Month (sold)' }]);
  // With the duplicates taken out, the rest goes in.
  assert.deepEqual((await t.as.post(yearKeys, { keys: ['Y-1', 'Y-2'], dup_alert: true }).expect(201)).body, { added: 2, skipped: 0, stock: 2 });
  // Alert off: the owner may add duplicates, every typed line goes in, and the choice is remembered.
  assert.deepEqual((await t.as.post(yearKeys, { keys: ['Y-1', 'Y-1', 'NF-2'], dup_alert: false }).expect(201)).body, { added: 3, skipped: 0, stock: 5 });
  assert.equal((await own(t)).dup_alert, false);
  // Another bot's keys are never looked at: nothing here tells one owner what another owner holds.
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_own_keys WHERE bot_id=$1', [t.bot.id])).rows[0].n), 7);
});

test('keys on a shop plan whose names are not known, switched off, hidden or deleted, stay visible to their owner, and move to a plan the bot sells', async () => {
  const t = await shop();
  const product = (await t.pool.query("SELECT p.id,pl.id AS plan_id FROM products p JOIN product_plans pl ON pl.product_id=p.id WHERE p.name='Windows Key'")).rows[0];
  const at = id => `${t.base}/ctl/own/plans/${id}`;
  await t.as.post(`${at(product.plan_id)}/keys`, { keys: ['WK-1', 'WK-2', 'WK-3'], dup_alert: true }).expect(201);
  assert.deepEqual((await own(t)).stray, []);   // the plan is listed: its keys show there
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199 }).expect(201)).body;
  await t.as.post(`${at(product.plan_id)}/move`, { to: made.plan_id }).expect(409);   // still on sale: nothing to rescue
  // Keys saved before the bot kept plan names (migration 083 found none for them): only then is a plan that left not listed by itself.
  const forgetNames = () => t.pool.query('DELETE FROM bot_kept_plans WHERE bot_id=$1', [t.bot.id]);
  await forgetNames();
  const kept = label => [{ id: product.plan_id, product: label ? 'Windows Key' : 'Removed product', label, stock: 3 }];
  // Taken off the shop: nothing on the product list shows these keys, so they are named here. Put back, they are on their plan again.
  await t.pool.query('UPDATE products SET active=false WHERE id=$1', [product.id]);
  assert.ok(!(await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.some(p => p.pid === product.id));
  assert.deepEqual((await own(t)).stray, kept('1 Day'));
  await t.pool.query('UPDATE products SET active=true WHERE id=$1', [product.id]);
  assert.deepEqual((await own(t)).stray, []);
  // Deleted for good.
  await t.pool.query('DELETE FROM products WHERE id=$1', [product.id]);
  assert.deepEqual((await own(t)).stray, kept(''));
  assert.deepEqual((await t.as.get(`${at(product.plan_id)}/history`).expect(200)).body.keys.map(k => k.key), ['WK-1', 'WK-2', 'WK-3']);
  await t.as.post(`${at(product.plan_id)}/keys`, { keys: ['WK-4'], dup_alert: true }).expect(404);   // no more keys on a plan that is gone
  // Nobody else reaches them, and they cannot go to a plan outside this bot.
  await t.other.post(`${at(product.plan_id)}/move`, { to: made.plan_id }).expect(404);
  await t.as.post(`${at(product.plan_id)}/move`, { to: product.plan_id }).expect(404);
  // A key that was sold stays with its sale; the others move and are for sale on the chosen plan.
  await t.pool.query("UPDATE bot_own_keys SET purchase_id=gen_random_uuid(),sold_at=now() WHERE bot_id=$1 AND key_text='WK-1'", [t.bot.id]);
  assert.deepEqual((await t.as.post(`${at(product.plan_id)}/move`, { to: made.plan_id }).expect(200)).body, { moved: 2 });
  const now = await own(t);
  assert.deepEqual(now.stray, []); assert.equal(now.products[0].plans[0].stock, 2);
  assert.deepEqual((await t.as.get(`${at(made.plan_id)}/keys`).expect(200)).body.keys.map(k => k.key), ['WK-2', 'WK-3']);
  await t.as.post(`${at(product.plan_id)}/move`, { to: made.plan_id }).expect(409);
});

test('many plans are added to an own product in one go, in the typed order, all or none', async () => {
  const t = await shop();
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Day', price: 100 }).expect(201)).body;
  const bulk = `${t.base}/ctl/own/${made.id}/plans/bulk`;
  assert.equal((await own(t)).bulk, true);
  assert.deepEqual((await t.as.post(bulk, { plans: [{ label: '7 Days', price: 500, reseller_price: 400 }, { label: '30 Days', price: 1500 }] }).expect(201)).body, { added: 2 });
  assert.deepEqual((await own(t)).products[0].plans.map(pl => [pl.label, pl.price]), [['1 Day', 100], ['7 Days', 500], ['30 Days', 1500]]);
  const inShop = (await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.find(p => p.pid === made.id);
  assert.deepEqual(inShop.plans.map(pl => pl.reseller_price), [0, 400, 0]);
  // A name the product already has, or the same name twice in the list, adds nothing at all.
  await t.as.post(bulk, { plans: [{ label: '60 Days', price: 2000 }, { label: '7 days', price: 1 }] }).expect(409);
  await t.as.post(bulk, { plans: [{ label: '90 Days', price: 1 }, { label: '90 DAYS', price: 2 }] }).expect(400);
  await t.as.post(bulk, { plans: [] }).expect(400);
  await t.as.post(bulk, { plans: Array.from({ length: 18 }, (_, i) => ({ label: `P${i}`, price: 1 })) }).expect(409);   // 3 + 18 is over 20
  assert.equal((await own(t)).products[0].plans.length, 3);
  await t.other.post(bulk, { plans: [{ label: 'X', price: 1 }] }).expect(404);
});

test("a price preset keeps the bot's user and reseller prices under a name and puts them back in one tap; it is the bot owner's alone", async () => {
  const t = await shop();
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199, reseller_price: 150 }).expect(201)).body;
  const year = (await t.as.post(`${t.base}/ctl/own/${made.id}/plans`, { label: '1 Year', price: 999 }).expect(201)).body.id;
  const presets = `${t.base}/ctl/presets`;
  const prices = async () => (await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.find(p => p.pid === made.id).plans.map(pl => [pl.price, pl.reseller_price]);
  assert.deepEqual((await t.as.get(presets).expect(200)).body, { max: 20, presets: [] });
  await t.as.post(presets, { name: '  ' }).expect(400);
  const normal = (await t.as.post(presets, { name: 'Normal rates' }).expect(201)).body;
  assert.deepEqual([normal.name, normal.plans, normal.replaced], ['Normal rates', 2, false]);
  // New prices, saved as a second preset.
  await t.as.post(`${t.base}/ctl/plans/${made.plan_id}`, { price: 149, reseller_price: 120 }).expect(200);
  await t.as.post(`${t.base}/ctl/plans/${year}`, { price: 799, reseller_price: 700 }).expect(200);
  const sale = (await t.as.post(presets, { name: 'Sale' }).expect(201)).body;
  assert.deepEqual((await t.as.get(presets).expect(200)).body.presets.map(p => [p.name, p.plans]), [['Normal rates', 2], ['Sale', 2]]);
  // Using the first preset puts both prices of both plans back.
  assert.deepEqual((await t.as.post(`${presets}/${normal.id}/apply`).expect(200)).body, { ok: true, set: 2, missing: 0 });
  assert.deepEqual(await prices(), [[199, 150], [999, 0]]);
  assert.deepEqual((await t.as.post(`${presets}/${sale.id}/apply`).expect(200)).body, { ok: true, set: 2, missing: 0 });
  assert.deepEqual(await prices(), [[149, 120], [799, 700]]);
  // Saving under the same name (any capitals) replaces that preset, it does not add one.
  await t.as.post(`${t.base}/ctl/plans/${year}`, { price: 899, reseller_price: 0 }).expect(200);
  assert.equal((await t.as.post(presets, { name: 'SALE' }).expect(201)).body.replaced, true);
  assert.equal((await t.as.get(presets).expect(200)).body.presets.length, 2);
  // A plan that was deleted since is skipped; the rest is still set.
  await t.as.del(`${t.base}/ctl/own/plans/${year}`).expect(204);
  assert.deepEqual((await t.as.post(`${presets}/${normal.id}/apply`).expect(200)).body, { ok: true, set: 1, missing: 1 });
  assert.deepEqual(await prices(), [[199, 150]]);
  // Another seller can neither see, use nor delete it.
  await t.other.get(presets).expect(404);
  await t.other.post(`${presets}/${normal.id}/apply`).expect(404);
  await t.other.del(`${presets}/${normal.id}`).expect(404);
  await t.as.del(`${presets}/${sale.id}`).expect(204);
  await t.as.post(`${presets}/${sale.id}/apply`).expect(404);
  assert.deepEqual((await t.as.get(presets).expect(200)).body.presets.map(p => p.name), ['Normal rates']);
});

test('a sale from own stock gives the oldest uploaded key at once, takes nothing from the reseller\'s shop wallet, and stops selling when the keys run out', async () => {
  const t = await shop();
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199 }).expect(201)).body;
  const planId = made.plan_id;
  await t.as.post(`${t.base}/ctl/own/plans/${planId}/keys`, { keys: ['NF-OLD', 'NF-NEW'] }).expect(201);
  await t.text('/start').expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  await t.pool.query("UPDATE users SET balance_cents=0 WHERE username='bot_owner'");   // an empty shop wallet does not matter for own stock
  const buy = async () => { await t.press(`payw:${planId}`).expect(200); const confirm = t.lastEdit().reply_markup.inline_keyboard[0][0].callback_data; await t.press(confirm).expect(200); return t.lastSent(); };
  let said = await buy();
  assert.match(said, /Payment Successful!/); assert.match(said, /🎮 Game: Netflix\n\n⏳ Duration: 1 Month\n\n📦Quantity :1\n\n🔑 Key: <code>NF-OLD<\/code>/);
  assert.equal(await t.wallet(), 30100); assert.equal(await t.sellerCents(), 0);
  let plan = (await own(t)).products[0].plans[0];
  assert.deepEqual([plan.stock, plan.sold], [1, 1]);
  assert.equal((await t.pool.query('SELECT own_stock FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0].own_stock, true);
  // A delivered key is no longer among the unsold keys, so it cannot be deleted or sold again.
  assert.deepEqual((await t.as.get(`${t.base}/ctl/own/plans/${planId}/keys`).expect(200)).body.keys.map(k => k.key), ['NF-NEW']);
  said = await buy();
  assert.match(said, /<code>NF-NEW<\/code>/);
  assert.equal(await t.wallet(), 10200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // No key left: the customer can still press Pay with Wallet, and only then is told Out of Stock, with Contact Admin; nothing is taken.
  await t.press(`payw:${planId}`).expect(200);
  assert.match(t.lastEdit().text, /Choose a payment method/);
  await t.press(t.lastEdit().reply_markup.inline_keyboard[0][0].callback_data).expect(200);
  assert.match(t.lastMsg().text, /Out of Stock!/); assert.match(t.lastMsg().text, /Your ₹199 has been returned to your wallet\.\nPlease check back later or contact admin\./);
  assert.deepEqual(t.lastMsg().reply_markup.inline_keyboard[0][0], { text: '📞 Contact Admin', callback_data: 'support', style: 'primary' });
  // Out of Stock is a message of its own; the bubble that was pressed is not overwritten.
  assert.match(t.lastEdit().text, /Choose a payment method/); assert.ok(t.lastEdit().reply_markup);
  assert.equal(t.lastMsg().reply_markup.inline_keyboard.length, 1);   // Contact Admin is the only button
  // With a support username saved, Contact Admin opens that chat.
  await t.pool.query("UPDATE hosted_bots SET settings=settings||'{\"support_username\":\"@raj_help\"}'::jsonb WHERE id=$1", [t.bot.id]);
  await t.press(`payw:${planId}`).expect(200);
  await t.press(t.lastEdit().reply_markup.inline_keyboard[0][0].callback_data).expect(200);
  assert.equal(t.lastMsg().reply_markup.inline_keyboard[0][0].url, 'https://t.me/raj_help');
  assert.equal(await t.wallet(), 50000); assert.equal(await t.sellerCents(), 0);
  plan = (await own(t)).products[0].plans[0];
  assert.deepEqual([plan.stock, plan.sold], [0, 2]);
  // Deleting the product afterwards leaves the delivered keys with the customer.
  await t.as.del(`${t.base}/ctl/own/${made.id}`).expect(204);
  await t.press('keys').expect(200);
  assert.match(t.lastEdit().text, /<code>NF-OLD<\/code>/); assert.match(t.lastEdit().text, /<code>NF-NEW<\/code>/);
});

// What a customer sees after pressing Shop Now: every button label on the screen.
const buttons = t => (t.lastEdit().reply_markup?.inline_keyboard ?? []).flat();
test('an own product shows in the bot\'s shop as soon as it is made, with or without keys, with categories off or on', async () => {
  const t = await shop();
  const made = (await t.as.post(`${t.base}/ctl/own`, { name: 'Netflix', label: '1 Month', price: 199 }).expect(201)).body;
  await t.text('/start').expect(200);
  // No keys yet: the product is listed and its plan can be picked; the customer is not shown that it is out of stock.
  await t.press('shop').expect(200);
  assert.ok(buttons(t).some(b => b.text.includes('NETFLIX') && b.callback_data === `prod:${made.id}`), 'listed in the shop');
  await t.press(`prod:${made.id}`).expect(200);
  assert.match(t.lastEdit().text, /1 Month/); assert.doesNotMatch(t.lastEdit().text, /stock/i);
  assert.ok(buttons(t).some(b => b.callback_data === `plan:${made.plan_id}`), 'plan can be picked with no keys');
  await t.press(`plan:${made.plan_id}`).expect(200);
  assert.match(t.lastEdit().text, /Choose a payment method/); assert.doesNotMatch(t.lastEdit().text, /stock/i);
  // With a key: the plan can be picked.
  await t.as.post(`${t.base}/ctl/own/plans/${made.plan_id}/keys`, { keys: ['NF-1'] }).expect(201);
  await t.press(`prod:${made.id}`).expect(200);
  assert.ok(buttons(t).some(b => b.callback_data === `plan:${made.plan_id}`), 'plan can be picked');
  // Categories on: an own product not put in a category is under the last ("other") category.
  await t.pool.query('UPDATE hosted_bots SET category_mode=true WHERE id=$1', [t.bot.id]);
  await t.press('shop').expect(200);
  assert.ok(buttons(t).some(b => b.callback_data === 'cat:other'), 'the other category is offered');
  await t.press('cat:other').expect(200);
  assert.ok(buttons(t).some(b => b.callback_data === `prod:${made.id}`), 'listed under the other category');
  // Hide: the own product leaves the bot and cannot be bought; its price and keys stay, and the same switch shows it again.
  const own = async () => (await t.as.get(`${t.base}/ctl/own`).expect(200)).body.products[0];
  assert.equal((await own()).hidden, false);
  await t.as.post(`${t.base}/ctl/products/${made.id}/flags`, { hidden: true }).expect(200);
  assert.deepEqual([(await own()).hidden, (await own()).plans[0].price, (await own()).plans[0].stock], [true, 199, 1]);
  await t.press('cat:other').expect(200);
  assert.ok(!buttons(t).some(b => b.callback_data === `prod:${made.id}`), 'a hidden own product is not listed');
  await t.press(`plan:${made.plan_id}`).expect(200);
  assert.doesNotMatch(t.lastEdit().text, /Choose a payment method/);
  await t.as.post(`${t.base}/ctl/products/${made.id}/flags`, { hidden: false }).expect(200);
  await t.press('cat:other').expect(200);
  assert.ok(buttons(t).some(b => b.callback_data === `prod:${made.id}`), 'shown again');
});

plain('a UPI payment for a plan that is out of stock: the customer is told Out of Stock with Contact Admin, and the money is in the wallet', () => {
  const done = paidPlanMessage({ amount_paise: 19900 }, { state: 'kept', problem: 'stock', wallet: 19900 }, { support_username: '@raj_help' });
  assert.match(done.text, /Out of Stock!/); assert.match(done.text, /Your ₹199 has been added to your wallet/); assert.match(done.text, /contact admin/);
  assert.equal(done.keyboard[0][0].url, 'https://t.me/raj_help');
});

/* ---- Own stock survives the main shop (owner's rule, 2026-12-30) ---- */
// XYZ in the main shop: 1 Day and 7 Days, both on sale in the bot (₹30 and ₹70), with a customer who has ₹1000.
async function xyz() {
  const t = await shop();
  const made = (await write(t.agent, 'post', '/api/admin/products', { name: 'XYZ', plans: [{ label: '1 Day', price: '1.00' }, { label: '7 Days', price: '2.00' }] }).expect(201)).body;
  const [day, week] = made.plans.map(pl => pl.id);
  await t.as.post(`${t.base}/ctl/plans/${day}`, { price: 30, reseller_price: 0 }).expect(200);
  await t.as.post(`${t.base}/ctl/plans/${week}`, { price: 70, reseller_price: 60 }).expect(200);
  await t.text('/start').expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=100000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const addKeys = (id, keys) => t.as.post(`${t.base}/ctl/own/plans/${id}/keys`, { keys, dup_alert: true });
  const listed = async () => { await t.press('shop').expect(200); return (t.lastEdit().reply_markup?.inline_keyboard ?? []).flat().filter(b => /XYZ/.test(b.text)); };
  const plansOf = async pid => { await t.press(`prod:${pid}`).expect(200); return (t.lastEdit().reply_markup?.inline_keyboard ?? []).flat().map(b => b.callback_data).filter(d => d?.startsWith('plan:')).map(d => d.slice(5)); };
  const buy = async id => { await t.press(`payw:${id}`).expect(200); await t.press(t.lastEdit().reply_markup.inline_keyboard[0][0].callback_data).expect(200); return t.lastSent(); };
  const card = async pid => (await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.find(p => p.pid === pid);
  const orders = async () => Number((await t.pool.query('SELECT count(*) AS n FROM purchase_orders')).rows[0].n);
  return { ...t, pid: made.id, day, week, addKeys, listed, plansOf, buy, card, orders, remove: () => write(t.agent, 'delete', `/api/admin/products/${made.id}`).expect(204) };
}

test('a plan the bot owner adds to a shop product sells only from own stock: never ordered from the shop, out of stock at 0 keys', async () => {
  const t = await xyz();
  const add = `${t.base}/ctl/products/${t.pid}/plans`;
  const three = (await t.as.post(add, { label: '3 Days', price: 50 }).expect(201)).body.id;
  await t.as.post(add, { label: '7 days', price: 5 }).expect(409);   // XYZ has that plan
  await t.other.post(add, { label: '9 Days', price: 5 }).expect(404);
  assert.deepEqual((await t.card(t.pid)).plans.map(pl => [pl.duration, pl.price, pl.custom ?? false, pl.stock]), [['1 Day', 30, false, 0], ['7 Days', 70, false, 0], ['3 Days', 50, true, 0]]);
  assert.equal((await t.listed()).length, 1); assert.deepEqual(await t.plansOf(t.pid), [t.day, t.week, three]);
  // No key: nothing is ordered and nothing is taken.
  assert.match(await t.buy(three), /Out of Stock!/);
  assert.equal(await t.wallet(), 100000); assert.equal(await t.orders(), 0);
  await t.addKeys(three, ['THREE-1']).expect(201);
  assert.match(await t.buy(three), /<code>THREE-1<\/code>/);
  assert.equal(await t.wallet(), 95000); assert.equal(await t.orders(), 0); assert.equal(await t.sellerCents(), 900);
  // Its price is the owner's; removing it takes its keys and price, and a plan of the shop cannot be removed this way.
  await t.as.post(`${t.base}/ctl/plans/${three}`, { price: 55, reseller_price: 0 }).expect(200);
  await t.as.del(`${t.base}/ctl/own/plans/${t.week}`).expect(404);
  await t.as.del(`${t.base}/ctl/own/plans/${three}`).expect(204);
  assert.deepEqual((await t.card(t.pid)).plans.map(pl => pl.duration), ['1 Day', '7 Days']);
});

test('a product deleted from the main shop stays in the bot while own keys are left, at its last price, and leaves the customers when they run out', async () => {
  const t = await xyz();
  await t.addKeys(t.week, ['W-1', 'W-2']).expect(201);
  const three = (await t.as.post(`${t.base}/ctl/products/${t.pid}/plans`, { label: '3 Days', price: 50 }).expect(201)).body.id;
  await t.addKeys(three, ['T-1']).expect(201);
  await t.remove();
  // One XYZ button, with only the plans that have own keys; 1 Day came from the shop alone and is gone.
  assert.equal((await t.listed()).length, 1); assert.deepEqual((await t.plansOf(t.pid)).sort(), [t.week, three].sort());
  let card = await t.card(t.pid);
  assert.deepEqual([card.name, card.left, card.own], ['XYZ', true, true]);
  assert.deepEqual(card.plans.map(pl => [pl.duration, pl.price, pl.stock]).sort(), [['3 Days', 50, 1], ['7 Days', 70, 2]]);
  assert.deepEqual((await own(t)).stray, []);
  assert.match(await t.buy(t.week), /<code>W-1<\/code>/);
  assert.equal(await t.wallet(), 93000); assert.equal(await t.orders(), 0);
  // The bot owner may change the price, and it holds.
  await t.as.post(`${t.base}/ctl/plans/${t.week}`, { price: 90, reseller_price: 0 }).expect(200);
  await t.press(`payw:${t.week}`).expect(200);
  const lastKey = t.lastEdit().reply_markup.inline_keyboard[0][0].callback_data;
  await t.pool.query("UPDATE bot_own_keys SET purchase_id=gen_random_uuid(),sold_at=now() WHERE bot_id=$1 AND key_text='W-2'", [t.bot.id]);
  // Another customer took the last key in this moment: Out of Stock, and the money stays.
  await t.press(lastKey).expect(200);
  assert.match(t.lastSent(), /Out of Stock!/); assert.equal(await t.wallet(), 93000);
  assert.deepEqual(await t.plansOf(t.pid), [three]);
  assert.match(await t.buy(three), /<code>T-1<\/code>/);
  assert.equal((await t.listed()).length, 0);
  // The owner still has it with 0 keys; new keys put it back on sale, and removing it takes it away.
  card = await t.card(t.pid);
  assert.deepEqual(card.plans.map(pl => [pl.stock, pl.visible]), [[0, false], [0, false]]);
  await t.addKeys(t.week, ['W-3']).expect(201);
  assert.equal((await t.listed()).length, 1); assert.match(await t.buy(t.week), /<code>W-3<\/code>/); assert.equal(await t.orders(), 0);
  await t.as.del(`${t.base}/ctl/own/plans/${t.week}`).expect(204); await t.as.del(`${t.base}/ctl/own/plans/${three}`).expect(204);
  assert.equal(await t.card(t.pid), undefined);
});

test('one plan taken off the shop keeps selling its own keys inside the same product, and is an ordinary plan again when it comes back', async () => {
  const t = await xyz();
  await t.addKeys(t.week, ['W-1']).expect(201);
  await t.pool.query('UPDATE product_plans SET disabled=true WHERE id=$1', [t.week]);
  assert.equal((await t.listed()).length, 1); assert.deepEqual(await t.plansOf(t.pid), [t.day, t.week]);
  assert.deepEqual((await t.card(t.pid)).plans.map(pl => [pl.duration, pl.left ?? false]), [['1 Day', false], ['7 Days', true]]);
  await t.pool.query('UPDATE product_plans SET disabled=false WHERE id=$1', [t.week]);
  assert.deepEqual((await t.card(t.pid)).plans.map(pl => [pl.duration, pl.left ?? false, pl.price, pl.stock]), [['1 Day', false, 30, 0], ['7 Days', false, 70, 1]]);
  // Under maintenance in the shop is not the same as removed: nothing is sold until it is back.
  await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [t.pid]);
  await t.press(`payw:${t.week}`).expect(200);
  assert.doesNotMatch(t.lastEdit().text, /Choose a payment method/);
  // A product its owner hid stays hidden after it left the shop.
  await t.as.post(`${t.base}/ctl/products/${t.pid}/flags`, { hidden: true }).expect(200);
  await t.remove();
  assert.equal((await t.listed()).length, 0); assert.equal((await t.card(t.pid)).hidden, true);
});

test('the same product back under new ids: one button, and the saved keys join the plan with exactly the same names once it is on sale', async () => {
  const t = await xyz();
  await t.addKeys(t.week, ['W-1', 'W-2', 'W-3']).expect(201);
  await t.buy(t.week);
  await t.remove();
  const back = (await write(t.agent, 'post', '/api/admin/products', { name: 'xyz ', plans: [{ label: '7 DAYS', price: '2.00' }, { label: '30 Days', price: '5.00' }] }).expect(201)).body;
  const week = back.plans[0].id;
  const bot = (await t.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0];
  // Not priced in the bot yet: the keys go on selling at the old price, inside the new product.
  assert.equal(await settleStock(t.pool, bot), 0);
  assert.equal((await t.listed()).length, 1); assert.deepEqual(await t.plansOf(back.id), [t.week]);
  await t.as.post(`${t.base}/ctl/plans/${week}`, { price: 80, reseller_price: 0 }).expect(200);
  assert.equal(await settleStock(t.pool, bot), 1); assert.equal(await settleStock(t.pool, bot), 0);
  assert.deepEqual((await t.card(back.id)).plans.map(pl => [pl.id === week, pl.stock]).slice(0, 1), [[true, 2]]);
  assert.deepEqual(await t.plansOf(back.id), [week]);
  assert.deepEqual((await t.as.get(`${t.base}/ctl/own/plans/${week}/history`).expect(200)).body.keys.map(k => [k.key, k.sold]), [['W-2', false], ['W-3', false], ['W-1', true]]);
  assert.match(await t.buy(week), /<code>W-2<\/code>/); assert.equal(await t.orders(), 0);
});

test('two shop products with the same name: nothing is guessed, the old product goes on selling by itself until its owner moves the keys', async () => {
  const t = await xyz();
  await t.addKeys(t.week, ['W-1']).expect(201);
  await t.remove();
  const twins = [];
  for (let i = 0; i < 2; i++) twins.push((await write(t.agent, 'post', '/api/admin/products', { name: 'XYZ', plans: [{ label: '7 Days', price: '2.00' }] }).expect(201)).body.plans[0].id);
  for (const id of twins) await t.as.post(`${t.base}/ctl/plans/${id}`, { price: 80, reseller_price: 0 }).expect(200);
  assert.equal((await t.card(t.pid)).plans[0].stock, 1);
  assert.deepEqual((await t.as.post(`${t.base}/ctl/own/plans/${t.week}/move`, { to: twins[1] }).expect(200)).body, { moved: 1 });
  assert.equal(await t.card(t.pid), undefined);
});

test('migration 083 names the plans of keys that were lost before it, from the bot\'s own log, and leaves an unclear one alone', async () => {
  const t = await xyz();
  await t.addKeys(t.week, ['W-1', 'W-2']).expect(201); await t.addKeys(t.day, ['D-1']).expect(201);
  await t.remove();
  await t.pool.query('DROP TABLE bot_kept_plans'); await t.pool.query('ALTER TABLE bot_direct_plans DROP COLUMN gone');
  await t.pool.query("UPDATE bot_events SET line='1 key(s) added to your own stock: XYZ' WHERE line LIKE '1 key(s) added%'");
  await t.pool.query(readFileSync(new URL('../src/db/migrations/083_kept_stock.sql', import.meta.url), 'utf8'));
  const rows = (await t.pool.query('SELECT plan_id,product_name,label,custom FROM bot_kept_plans')).rows;
  assert.deepEqual(rows, [{ plan_id: t.week, product_name: 'XYZ', label: '7 Days', custom: false }]);
  const list = (await t.as.get(`${t.base}/ctl/products`).expect(200)).body.products.filter(p => p.name === 'XYZ');
  assert.deepEqual(list.map(p => p.plans.map(pl => [pl.duration, pl.price, pl.stock])), [[['7 Days', 70, 2]]]);
  assert.deepEqual((await own(t)).stray.map(s => [s.id, s.stock]), [[t.day, 1]]);
  // The id made up for a product nobody knows works on every route of the page.
  await t.as.post(`${t.base}/ctl/products/${list[0].pid}/flags`, { hidden: true }).expect(200);
});

test('a bot on the real admin shop: a product that shop drops is sold from own keys, one it only switches off stays under maintenance', async () => {
  const t = await xyz();
  await t.pool.query("UPDATE hosted_bots SET direct_api=true,settings=settings||'{\"real_api_key\":\"token\"}'::jsonb WHERE id=$1", [t.bot.id]);
  await saveUpstream(t.pool, { url: 'https://provider.example/api/v1', token: 'test-provider-key' });
  const bot = (await t.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0];
  const item = (id, name, more = {}) => ({ product_id: id, product_name: name, duration: '7 Days', price_usd: 2, price: 2, ...more });
  const load = products => loadDirect(t.pool, async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products } }) }), bot);
  await load([item(1, 'Real A'), item(2, 'Real B')]);
  const a = (await t.pool.query("SELECT pl.id,pl.product_id FROM bot_direct_plans pl JOIN bot_direct_products p ON p.id=pl.product_id WHERE p.name='Real A'")).rows[0];
  await t.as.post(`${t.base}/ctl/plans/${a.id}`, { price: 90, reseller_price: 0 }).expect(200);
  await t.addKeys(a.id, ['A-1']).expect(201);
  await load([item(1, 'Real A', { disable: true }), item(2, 'Real B')]);
  assert.deepEqual([(await t.card(a.product_id)).maintenance, (await t.card(a.product_id)).left], [true, undefined]);
  await load([item(2, 'Real B')]);
  assert.deepEqual([(await t.card(a.product_id)).maintenance, (await t.card(a.product_id)).left], [false, true]);
  assert.match(await t.buy(a.id), /<code>A-1<\/code>/);
  await load([item(1, 'Real A'), item(2, 'Real B')]);
  assert.deepEqual([(await t.card(a.product_id)).left, (await t.card(a.product_id)).plans[0].price], [undefined, 90]);
});
