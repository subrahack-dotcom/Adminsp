import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { pickedPrices, pickNeedsRate, pickSchema, rawPrices, sourcePrices, TARGETS } from '../src/source-prices.js';
import { tierPrices, UPSTREAM_PRICES } from '../src/upstream.js';
import { BANTI_PRICES } from '../src/banti.js';
import { closeAll, createProduct, createUser, harness, REAL, write } from './helper.js';

after(closeAll);
const real = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const row = async (pool, id) => { const r = (await pool.query('SELECT cost_cents,price_cents,reseller_price_cents,pro_price_cents,bot_price_paise,bot_reseller_price_paise FROM product_plans WHERE id=$1', [id])).rows[0];
  return [r.cost_cents, r.price_cents, r.reseller_price_cents, r.pro_price_cents, r.bot_price_paise, r.bot_reseller_price_paise].map(v => (v === null ? null : Number(v))); };

plain('the five roles a supplier price can be chosen for', () => {
  assert.deepEqual(TARGETS, ['user', 'reseller', 'pro', 'bot', 'bot_reseller']);
  const schema = pickSchema(UPSTREAM_PRICES);
  assert.equal(schema.safeParse({ user: 'default_user_price', bot_reseller: 'price' }).success, true);
  assert.equal(schema.safeParse({}).success, true);
  assert.equal(schema.safeParse({ user: 'price_user' }).success, false);      // another supplier's price
  assert.equal(schema.safeParse({ admin: 'price_usd' }).success, false);      // not a role
});
plain('only real prices are listed: empty, zero and non-numbers are left out', () => {
  assert.deepEqual(rawPrices(UPSTREAM_PRICES, { price_usd: 2, price: '180', default_user_price: 0, default_reseller_price: '', other: 9 }), { price_usd: 2, price: 180 });
  assert.deepEqual(rawPrices(BANTI_PRICES, { price_pro_credit: 2, price_pro_inr: null, price_reseller: 'abc', price_user: -5 }), { price_pro_credit: 2 });
  assert.deepEqual(rawPrices(BANTI_PRICES, undefined), {});
});
plain('a supplier price becomes cents for the shop and paise for bots by its own unit', () => {
  // Parent shop at ₹25 for $1: $2 = 200 cents = ₹50; ₹100 = $4.
  assert.deepEqual(sourcePrices(UPSTREAM_PRICES, { price_usd: 2, default_user_price: 100 }, { inrPerUsd: 25 }), { price_usd: { cents: 200, paise: 5000 }, default_user_price: { cents: 400, paise: 10000 } });
  // Bantibhaiya: price_user and price_reseller are rupees, price_pro_credit is credits x "₹ per credit".
  assert.deepEqual(sourcePrices(BANTI_PRICES, { price_pro_credit: 2, price_reseller: 40, price_user: 50 }, { inrPerUsd: 25, creditInr: 15 }),
    { price_pro_credit: { cents: 120, paise: 3000 }, price_reseller: { cents: 160, paise: 4000 }, price_user: { cents: 200, paise: 5000 } });
  // A rate that is not set leaves that side unknown instead of guessing.
  assert.deepEqual(sourcePrices(UPSTREAM_PRICES, { price_usd: 2, price: 100 }, {}), { price_usd: { cents: 200, paise: null }, price: { cents: null, paise: 10000 } });
  assert.deepEqual(sourcePrices(BANTI_PRICES, { price_pro_credit: 2 }, { inrPerUsd: 25 }), { price_pro_credit: { cents: null, paise: null } });
});
plain('a chosen price is the selling price as it is; no choice, no such price or a price below cost leaves the margin', () => {
  const prices = { a: { cents: 400, paise: 10000 }, low: { cents: 150, paise: 3750 }, half: { cents: null, paise: 9000 } };
  assert.deepEqual(pickedPrices({ user: 'a', reseller: 'low', pro: 'missing', bot: 'low', bot_reseller: 'half' }, prices, 200), { price: 400, reseller: null, pro: null, bot: 3750, botReseller: 9000 });
  assert.deepEqual(pickedPrices({ user: 'a' }, prices, 400), { price: 400, reseller: null, pro: null, bot: null, botReseller: null });   // equal to cost is allowed
  assert.deepEqual(pickedPrices({ user: 'half' }, prices, 0).price, null);
  assert.deepEqual(pickedPrices({}, prices, 200), { price: null, reseller: null, pro: null, bot: null, botReseller: null });
  assert.deepEqual(pickedPrices({ user: 'a' }, null, 200).price, null);
  // The chosen price replaces the margin price of that role only.
  const margin = { pct: 10, fixed: 0, reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } };
  assert.deepEqual(tierPrices(200, margin, pickedPrices({ user: 'a', reseller: 'low' }, prices, 200)), { price: 400, reseller: 210, pro: 210 });
});
plain('a rupee price chosen for a shop role needs the rate; a dollar price or a bot-only choice does not', () => {
  assert.equal(pickNeedsRate(UPSTREAM_PRICES, { user: 'default_user_price' }), true);
  assert.equal(pickNeedsRate(UPSTREAM_PRICES, { pro: 'price' }), true);
  assert.equal(pickNeedsRate(UPSTREAM_PRICES, { user: 'price_usd', bot: 'default_user_price', bot_reseller: 'default_reseller_price' }), false);
  assert.equal(pickNeedsRate(UPSTREAM_PRICES, {}), false);
});

real('Parent shop Load refuses a rupee choice for a shop role while the rate is not set, instead of quietly selling at the original price', async () => {
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [{ product_id: 1, product_name: 'Alpha', duration: '1 Day', price_usd: 2, default_user_price: 100 }] } }) });
  const { agent, pool } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.test', token: 'test', markupPct: 0, markupFixed: 0 }).expect(200);
  const refused = await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick: { user: 'default_user_price' } }).expect(409);
  assert.match(JSON.stringify(refused.body), /in Settings first/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_plans')).rows[0].n, 0);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick: { user: 'default_user_price' } }).expect(200);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans')).rows[0].price_cents), 400);   // ₹100 at ₹25 = $4.00
});

real('Parent shop Load: the pop-up lists every price, the chosen ones become the selling prices, and clearing the choice brings the margins back', async () => {
  const item = (id, name, duration, extra) => ({ product_id: id, product_name: name, duration, price_usd: 2, ...extra });
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [
    item(1, 'Alpha', '1 Day', { price: 60, default_user_price: 100, default_reseller_price: 40 }), item(2, 'Beta', '1 Day', { default_user_price: 90 }) ] } }) });
  const { agent, pool } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.test', token: 'test', markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } }).expect(200);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  const first = (await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body;
  assert.deepEqual(first.fields, UPSTREAM_PRICES); assert.deepEqual(first.pick, {});
  assert.deepEqual(first.prices, { Alpha: [{ label: '1 Day', cost: 200, values: { price_usd: 2, price: 60, default_user_price: 100, default_reseller_price: 40 } }], Beta: [{ label: '1 Day', cost: 200, values: { price_usd: 2, default_user_price: 90 } }] });
  // Beta is loaded with no choice: cost $2.00, margins 10% / 5% / +$0.10, no bot default.
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Beta'] }).expect(200);
  const id = async name => (await pool.query('SELECT pl.id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name=$1', [name])).rows[0].id;
  const beta = await id('Beta');
  assert.deepEqual(await row(pool, beta), [200, 220, 210, 210, null, null]);
  for (const bad of [{ user: 'price_user' }, { nope: 'price' }, { user: 5 }]) await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick: bad }).expect(400);
  // Alpha with a choice: User = ₹100 = $4.00 as it is (not $4.40); Reseller = ₹40 = $1.60 is below the $2.00 cost, so the 5% margin stays;
  // Pro has no choice, so its margin stays; bots start at ₹100 for users and ₹60 for resellers.
  const pick = { user: 'default_user_price', reseller: 'default_reseller_price', bot: 'default_user_price', bot_reseller: 'price' };
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick }).expect(200);
  const alpha = await id('Alpha');
  assert.deepEqual(await row(pool, alpha), [200, 400, 210, 210, 10000, 6000]);
  // The whole supplier follows the choice: Beta, not in this Load, is priced again from the prices it was loaded with (it has no ₹60 price).
  assert.deepEqual(await row(pool, beta), [200, 360, 210, 210, 9000, null]);
  assert.deepEqual((await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.pick, pick);
  // The choice stays for later Loads and for Apply saved margins.
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'] }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/apply-margins', {}).expect(200);
  assert.deepEqual(await row(pool, alpha), [200, 400, 210, 210, 10000, 6000]);
  // An empty choice clears it: every price is the margin again and bots have no default.
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'], pick: {} }).expect(200);
  assert.deepEqual(await row(pool, alpha), [200, 220, 210, 210, null, null]);
  assert.deepEqual(await row(pool, beta), [200, 220, 210, 210, null, null]);
  assert.deepEqual((await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.pick, {});
});

real('Bantibhaiya Load: price_user and price_reseller count as rupees, price_pro_credit as credits', async () => {
  const products = [{ product_id: 'P1', name: 'Alpha', status: 'active', durations: [{ duration: '1 Day', price_pro_credit: 2, price_pro_inr: 30, price_reseller: 40, price_user: 50 }, { duration: '7 Days', price_pro_credit: 10, price_user: 100 }] }];
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ status: 'success', products }) });
  const { agent, pool } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/banti', { url: 'https://supplier.example/api/reseller_v1.php', apiKey: 'api-key-1234567890', masterKey: 'master-key-abcdefgh', creditInr: 15, markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } }).expect(200);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  const list = (await agent.get('/api/admin/sources/banti/catalog').expect(200)).body;
  assert.deepEqual(list.fields, BANTI_PRICES);
  assert.deepEqual(list.prices.Alpha, [{ label: '1 Day', cost: 120, values: { price_pro_credit: 2, price_pro_inr: 30, price_reseller: 40, price_user: 50 } }, { label: '7 Days', cost: 600, values: { price_pro_credit: 10, price_user: 100 } }]);
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'], pick: { user: 'price_usd' } }).expect(400);   // the Parent shop's price name
  const pick = { user: 'price_user', reseller: 'price_reseller', pro: 'price_pro_credit', bot: 'price_user', bot_reseller: 'price_reseller' };
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'], pick }).expect(200);
  const plans = (await agent.get('/api/admin/sources/banti/plans').expect(200)).body.data;
  const day = plans.find(p => p.label === '1 Day'), week = plans.find(p => p.label === '7 Days');
  // 1 Day: cost 2 credits x ₹15 / ₹25 = $1.20. User ₹50 = $2.00, Reseller ₹40 = $1.60, Pro 2 credits = $1.20; bots ₹50 and ₹40.
  assert.deepEqual(await row(pool, day.id), [120, 200, 160, 120, 5000, 4000]);
  // 7 Days: cost $6.00. User ₹100 = $4.00 is below cost, so the 10% margin stays ($6.60); no reseller price was sent, so 5% ($6.30);
  // Pro 10 credits = $6.00. The bot default keeps ₹100: a bot never sells below what its owner pays (checked at the bot's own Load).
  assert.deepEqual(await row(pool, week.id), [600, 660, 630, 600, 10000, null]);
});

real('a hosted bot starts a loaded plan at the admin\'s bot default price, never below the bot owner\'s cost', async () => {
  const telegram = async () => ({ ok: true, json: async () => ({ ok: true, result: { is_bot: true, username: 'my_shop_bot' } }) });
  const { api, agent, pool } = await harness({ fetcher: telegram });
  await createUser(agent, 'shop_one', { startingBalance: '10' });
  const high = await createProduct(agent, { price: '2.00', name: 'High' }), low = await createProduct(agent, { price: '2.00', name: 'Low' }), none = await createProduct(agent, { price: '2.00', name: 'None' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'shop_one', password: 'seller-pass' }).expect(200)).body.token;
  const as = { get: path => api.get(path).set('Authorization', `Bearer ${token}`), post: (path, body = {}) => api.post(path).set('Authorization', `Bearer ${token}`).send(body) };
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'My Shop', token: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', adminId: '8200000001', idempotencyKey: 'shop-buy-1' }).expect(201)).body.bot;
  const base = `/api/me/hosting/bots/${bot.id}`;
  await as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  // The bot owner pays $2.00 = ₹50 for each. High: defaults ₹75 / ₹60. Low: defaults ₹10 / ₹20, both below ₹50. None: no default.
  await pool.query('UPDATE product_plans SET bot_price_paise=7500,bot_reseller_price_paise=6000 WHERE id=$1', [high.plans[0].id]);
  await pool.query('UPDATE product_plans SET bot_price_paise=1000,bot_reseller_price_paise=2000 WHERE id=$1', [low.plans[0].id]);
  await as.post(`${base}/ctl/products/load`).expect(200);
  const products = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const price = id => { const pl = products.find(p => p.pid === id).plans[0]; return [pl.price, pl.reseller_price]; };
  assert.deepEqual(price(high.id), [75, 60]);
  assert.deepEqual(price(low.id), [50, 50]);
  assert.deepEqual(price(none.id), [50, 0]);
  // Each plan tells the bot owner its default reseller price, already lifted to their cost.
  assert.deepEqual([high, low, none].map(p => products.find(x => x.pid === p.id).plans[0].default_reseller), [60, 50, 0]);
  // The owner types their own reseller prices; Use default puts the shop's default back on every plan that has one and leaves user prices alone.
  for (const p of [high, low, none]) await as.post(`${base}/ctl/plans/${p.plans[0].id}`, { price: 99, reseller_price: 88 }).expect(200);
  assert.deepEqual((await as.post(`${base}/ctl/products/reseller-default`).expect(200)).body, { ok: true, plans: 2, changed: 2 });
  const after = (await as.get(`${base}/ctl/products`).expect(200)).body.products;
  const now = id => { const pl = after.find(p => p.pid === id).plans[0]; return [pl.price, pl.reseller_price]; };
  assert.deepEqual([now(high.id), now(low.id), now(none.id)], [[99, 60], [99, 50], [99, 88]]);
  assert.equal((await as.post(`${base}/ctl/products/reseller-default`).expect(200)).body.changed, 0);
});

plain('with the Parent shop\'s own "₹ for $1" its dollar price goes through rupees into this shop\'s dollars', () => {
  // Owner's example: $1 at the parent is ₹25; in a shop where $1 is ₹1 that is $25.
  assert.deepEqual(sourcePrices(UPSTREAM_PRICES, { price_usd: 1, price: 30 }, { inrPerUsd: 1, usdInr: 25 }), { price_usd: { cents: 2500, paise: 2500 }, price: { cents: 3000, paise: 3000 } });
  // The same two rates change nothing: ₹25 at the parent, ₹25 here.
  assert.deepEqual(sourcePrices(UPSTREAM_PRICES, { price_usd: 2 }, { inrPerUsd: 25, usdInr: 25 }), { price_usd: { cents: 200, paise: 5000 } });
  // The shop's own rate is still needed to reach dollars.
  assert.deepEqual(sourcePrices(UPSTREAM_PRICES, { price_usd: 2 }, { usdInr: 25 }), { price_usd: { cents: null, paise: 5000 } });
  // Bantibhaiya is untouched by it: 1 credit at ₹15 in a shop where $1 is ₹1 is $15.
  assert.deepEqual(sourcePrices(BANTI_PRICES, { price_pro_credit: 1 }, { inrPerUsd: 1, creditInr: 15 }), { price_pro_credit: { cents: 1500, paise: 1500 } });
});

real('Parent shop Load turns the parent dollar into this shop\'s dollars with the rate saved on its card', async () => {
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [{ product_id: 1, product_name: 'Alpha', duration: '1 Day', price_usd: 1 }] } }) });
  const { agent, pool } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.test', token: 'test', markupPct: 0, markupFixed: 0, usdInr: 25 }).expect(200);
  const card = (await agent.get('/api/admin/sources/upstream').expect(200)).body;
  assert.equal(card.usdInr, 25);
  // The shop's own rate is missing: nothing is loaded and the admin is told what to set.
  const refused = await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'] }).expect(409);
  assert.match(JSON.stringify(refused.body), /in Settings first/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_plans')).rows[0].n, 0);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 1 }).expect(200);
  const preview = (await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body;
  assert.equal(preview.prices.Alpha[0].cost, 2500);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'] }).expect(200);
  assert.deepEqual((await row(pool, (await pool.query('SELECT id FROM product_plans')).rows[0].id)).slice(0, 2), [2500, 2500]);   // $1 x ₹25 / ₹1 = $25.00
  // The rate changes, the next Load follows it: ₹50 for the parent's $1 = $50.00.
  await write(agent, 'put', '/api/admin/sources/upstream', { usdInr: 50 }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', { names: ['Alpha'] }).expect(200);
  assert.equal(Number((await pool.query('SELECT cost_cents FROM product_plans')).rows[0].cost_cents), 5000);
});
