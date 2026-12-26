// Pricing by margin only (owner's rules, 2026-12-25): supplier price + margin, looked up plan → product → default, per role;
// a Load never changes a margin; new supplier products go on sale by themselves; nobody buys or sells below cost.
import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { autoLoadTick, refreshSupplier } from '../src/auto-load.js';
import { pricesFor, withMargin } from '../src/margins.js';
import { couponPricePaise } from '../src/bot/purchases.js';
import { botCatalog } from '../src/bot/catalog.js';
import { syncCatalog, upstreamConfig } from '../src/upstream.js';
import { priceFor } from '../src/validation.js';
import { apiToken, closeAll, createUser, fixed, harness, margins, ORIGIN, pct, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const SUPPLIER = { source: 'upstream', name: 'Parent Shop', lock: 'upstream-settings', config: upstreamConfig, ready: c => Boolean(c.url && c.token), sync: syncCatalog };
const item = (id, name, usd, duration = '1 Day') => ({ product_id: id, product_name: name, duration, price_usd: usd });
async function shop(products, options = {}) {
  const state = { products };
  const fetcher = async url => (String(url).endsWith('/generate') ? { ok: true, status: 200, json: async () => ({ ok: true, data: { keys: ['KEY-1'] } }) }
    : { ok: true, status: 200, json: async () => ({ ok: true, data: { products: state.products } }) });
  const h = await harness({ fetcher });
  await write(h.agent, 'put', '/api/admin/sources/upstream', { url: 'https://parent.example', token: 'parent-token' }).expect(200);
  if (options.rate) await write(h.agent, 'put', '/api/admin/settings', { inr_per_usd: options.rate }).expect(200);
  const load = names => write(h.agent, 'post', '/api/admin/sources/upstream/sync', names ? { names } : {}).expect(200).then(r => r.body);
  const list = async () => (await h.agent.get('/api/admin/margins/products').expect(200)).body.data;
  // "Product · plan" -> [cost, user, reseller, pro]
  const prices = async () => Object.fromEntries((await list()).flatMap(p => p.plans.map(pl => [`${p.name} · ${pl.label}`, [pl.cost_cents, pl.prices.user, pl.prices.reseller, pl.prices.pro]])));
  return { ...h, state, fetcher, load, list, prices, round: () => refreshSupplier(h.pool, fetcher, SUPPLIER) };
}

nodeTest('a margin is a percentage or a fixed amount and can never price below cost', () => {
  assert.equal(withMargin(200, pct(10)), 220);
  assert.equal(withMargin(200, fixed(0.5)), 250);
  assert.equal(withMargin(200, pct(0)), 200);
  assert.equal(withMargin(5, pct(5)), 6);   // 5.25 cents: rounded up, so the shop always earns something
  // Bot prices are in paise: $2 at ₹25 is ₹50; +20% = ₹60, +₹15 = ₹65. Without a rate there is no bot price.
  const all = { user: pct(0), reseller: pct(0), pro: pct(0), bot: pct(20), bot_reseller: fixed(15) };
  assert.deepEqual([pricesFor(200, all, 25).bot, pricesFor(200, all, 25).bot_reseller, pricesFor(200, all, 0).bot], [6000, 6500, null]);
});

nodeTest('no account type and no special price buys below cost, and a coupon stops at cost', () => {
  const plan = { price_cents: 100, reseller_price_cents: 90, pro_price_cents: 80, cost_cents: 150 };
  for (const tier of ['user', 'reseller', 'pro']) assert.equal(priceFor({ tier }, plan, null), 150);
  assert.equal(priceFor({ tier: 'pro' }, plan, 50), 150);
  assert.equal(couponPricePaise(10000, 50, 8000), 8000);
  assert.equal(couponPricePaise(10000, 10, 8000), 9000);
});

test('the plan margin wins over the product margin, that over the default, for each role on its own', async () => {
  const s = await shop([item(1, 'Alpha', 2), item(2, 'Alpha', 10, '7 Days'), item(3, 'Beta', 4)]);
  await margins(s.agent, { user: pct(50), reseller: pct(20), pro: pct(10) });
  await s.load();
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [200, 300, 240, 220], 'Alpha · 7 Days': [1000, 1500, 1200, 1100], 'Beta · 1 Day': [400, 600, 480, 440] });
  const alpha = (await s.list()).find(p => p.name === 'Alpha'), week = alpha.plans.find(p => p.label === '7 Days');
  await write(s.agent, 'put', `/api/admin/margins/products/${alpha.id}`, { margins: { user: fixed(1) } }).expect(200);
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [200, 300, 240, 220], 'Alpha · 7 Days': [1000, 1100, 1200, 1100], 'Beta · 1 Day': [400, 600, 480, 440] });
  await write(s.agent, 'put', `/api/admin/margins/plans/${week.id}`, { margins: { user: pct(100) } }).expect(200);
  assert.deepEqual((await s.prices())['Alpha · 7 Days'], [1000, 2000, 1200, 1100]);
  // Taking the plan's margin away puts it back under the product's.
  await write(s.agent, 'put', `/api/admin/margins/plans/${week.id}`, { margins: null }).expect(200);
  assert.deepEqual((await s.prices())['Alpha · 7 Days'], [1000, 1100, 1200, 1100]);
  // A negative margin is refused everywhere.
  await write(s.agent, 'put', '/api/admin/margins/default', { margins: { user: pct(-1), reseller: pct(0), pro: pct(0) } }).expect(400);
  await write(s.agent, 'put', `/api/admin/margins/products/${alpha.id}`, { margins: { user: fixed(-1) } }).expect(400);
});

test('a Load changes only the supplier price: every margin stays and the prices follow, by hand and automatically', async () => {
  const s = await shop([item(1, 'Alpha', 2), item(2, 'Beta', 4)], { rate: 25 });
  await margins(s.agent, { user: pct(50), reseller: pct(20), pro: fixed(0.3), bot: pct(100), bot_reseller: fixed(10) });
  await s.load();
  const alpha = (await s.list())[0];
  await write(s.agent, 'put', `/api/admin/margins/products/${alpha.id}`, { margins: { user: fixed(1) } }).expect(200);
  const saved = async () => [(await s.agent.get('/api/admin/margins').expect(200)).body.default, (await s.list()).map(p => p.margins)];
  const before = await saved();
  s.state.products = [item(1, 'Alpha', 3), item(2, 'Beta', 2)];
  assert.deepEqual((await s.round()).changes, [{ name: 'Alpha', label: '1 Day', from: 200, to: 300 }, { name: 'Beta', label: '1 Day', from: 400, to: 200 }]);
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [300, 400, 360, 330], 'Beta · 1 Day': [200, 300, 240, 230] });
  // $3 at ₹25 = ₹75: the bot's default user price is double, the reseller's ₹10 more.
  assert.deepEqual([(await s.list())[0].plans[0].prices.bot, (await s.list())[0].plans[0].prices.bot_reseller], [15000, 8500]);
  s.state.products = [item(1, 'Alpha', 5), item(2, 'Beta', 2)];
  await s.load();
  assert.deepEqual((await s.prices())['Alpha · 1 Day'], [500, 600, 600, 530]);
  assert.deepEqual(await saved(), before);
});

test('a product new at the supplier goes on sale by itself at the default margin; a deleted or never chosen one is not brought back', async () => {
  const s = await shop([item(1, 'Alpha', 2), item(2, 'Beta', 4), item(3, 'Gamma', 1)]);
  await margins(s.agent, { user: pct(50) });
  await s.load(['Alpha', 'Beta']);
  const beta = (await s.list()).find(p => p.name === 'Beta');
  await s.agent.delete(`/api/admin/products/${beta.id}`).set('Origin', ORIGIN).expect(204);
  s.state.products.push(item(4, 'Delta', 6));
  assert.deepEqual((await s.round()).fresh, ['Delta']);
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [200, 300, 200, 200], 'Delta · 1 Day': [600, 900, 600, 600] });
  const user = await createUser(s.agent, 'buyer', { startingBalance: '20' });
  const shown = (await s.api.get('/api/v1/catalog').set('Authorization', `Bearer ${await apiToken(s.agent, user.id)}`).expect(200)).body.data;
  assert.deepEqual(shown.map(p => [p.name, p.plans[0].price_cents]).sort(), [['Alpha', 300], ['Delta', 900]]);
  assert.match((await s.agent.get('/api/admin/inbox').expect(200)).body.data[0].body, /• Delta/);
  assert.deepEqual((await s.round()).fresh, []);
});

test('a deleted supplier product that is loaded again comes back with its own margins, in the shop and in a bot', async () => {
  const s = await shop([item(1, 'Alpha', 2), item(2, 'Alpha', 10, '7 Days'), item(3, 'Beta', 4)], { rate: 25 });
  await margins(s.agent, { user: pct(50) });
  await s.load();
  const alpha = (await s.list()).find(p => p.name === 'Alpha'), day = alpha.plans.find(p => p.label === '1 Day'), week = alpha.plans.find(p => p.label === '7 Days');
  await write(s.agent, 'put', `/api/admin/margins/products/${alpha.id}`, { margins: { user: fixed(1) } }).expect(200);
  await write(s.agent, 'put', `/api/admin/margins/plans/${week.id}`, { margins: { user: pct(100) } }).expect(200);
  const before = await s.prices();
  assert.deepEqual([before['Alpha · 1 Day'][1], before['Alpha · 7 Days'][1]], [300, 2000]);
  // What a bot saved for the plan (its margin) and for the product (hidden) is kept under their ids.
  const botId = '00000000-0000-4000-8000-0000000000b1';
  const user = await createUser(s.agent, 'bot_owner', { startingBalance: '5' });
  await s.pool.query("INSERT INTO hosted_bots(id,user_id,name,bot_token,admin_telegram_id,expires_at) VALUES ($1,$2,'Bot','123:abc',1,now()+interval '1 day')", [botId, user.id]);
  await s.pool.query(`INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise,margin) VALUES ($1,$2,9000,0,'{"kind":"fixed","value":15}')`, [botId, day.id]);
  await s.pool.query('INSERT INTO bot_products(bot_id,product_id,hidden) VALUES ($1,$2,true)', [botId, alpha.id]);
  const inBot = async () => (await s.pool.query(`SELECT bp.margin,b.hidden FROM bot_plan_prices bp JOIN product_plans pl ON pl.id=bp.plan_id
    JOIN bot_products b ON b.bot_id=bp.bot_id AND b.product_id=pl.product_id WHERE bp.bot_id=$1`, [botId])).rows;
  await s.agent.delete(`/api/admin/products/${alpha.id}`).set('Origin', ORIGIN).expect(204);
  assert.equal((await s.list()).some(p => p.name === 'Alpha'), false);
  // Loaded again by hand: the same product and plans, with the product margin and the plan margin they had.
  await s.load(['Alpha']);
  const back = (await s.list()).find(p => p.name === 'Alpha');
  assert.equal(back.id, alpha.id);
  assert.deepEqual(back.plans.map(p => p.id).sort(), [day.id, week.id].sort());
  assert.deepEqual(await s.prices(), before);
  assert.deepEqual(await inBot(), [{ margin: { kind: 'fixed', value: 15 }, hidden: true }]);   // the bot's margin and its Hidden switch fit the product again
  // A second delete and Load works the same way.
  await s.agent.delete(`/api/admin/products/${alpha.id}`).set('Origin', ORIGIN).expect(204);
  await s.load(['Alpha']);
  assert.deepEqual(await s.prices(), before);
});

test('products loaded before the first margin stay off sale until it is saved; an old price below cost is lifted', async () => {
  const s = await shop([item(1, 'Alpha', 2)]);
  assert.equal((await s.load()).waiting, 1);
  assert.equal((await s.list())[0].active, false);
  await write(s.agent, 'put', `/api/admin/margins/products/${(await s.list())[0].id}`, { margins: { user: pct(5) } }).expect(409);
  // The numbers shown before saving change nothing.
  const dry = (await write(s.agent, 'put', '/api/admin/margins/default', { margins: { user: pct(50), reseller: pct(20), pro: pct(10) }, dry: true }).expect(200)).body;
  assert.deepEqual([dry.changed, dry.up, dry.opened, dry.dry], [1, 1, 1, true]);
  assert.equal((await s.agent.get('/api/admin/margins').expect(200)).body.default, null);
  assert.equal((await s.list())[0].active, false);
  await margins(s.agent, { user: pct(50), reseller: pct(20), pro: pct(10) });
  assert.equal((await s.list())[0].active, true);
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [200, 300, 240, 220] });
  // A shop that never saved a margin keeps its old prices through a Load, except where they fell below cost.
  await s.pool.query("DELETE FROM settings WHERE key='margin_default'");
  s.state.products = [item(1, 'Alpha', 2.5)];
  await s.round();
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [250, 300, 250, 250] });
});

test('a supplier plan without a price is never put on sale or updated to zero', async () => {
  const s = await shop([item(1, 'Alpha', 2), item(2, 'Free', 0)]);
  await margins(s.agent);
  await s.load();
  s.state.products = [item(1, 'Alpha', 0)];
  await s.round();
  assert.deepEqual(await s.prices(), { 'Alpha · 1 Day': [200, 200, 200, 200] });
});

test('the price of a supplier plan cannot be typed, a special price below cost is refused and an old one is charged at cost', async () => {
  const s = await shop([item(1, 'Alpha', 2)]);
  await margins(s.agent, { user: pct(50) });
  await s.load();
  const product = (await s.agent.get('/api/admin/products').expect(200)).body.data[0], plan = product.plans[0];
  await write(s.agent, 'patch', `/api/admin/products/${product.id}`, { plans: [{ id: plan.id, label: 'One Day', price: '0.10', resellerPrice: '0.10', proPrice: '0.10', sourcePlanId: plan.source_plan_id }] }).expect(200);
  assert.deepEqual(await s.prices(), { 'Alpha · One Day': [200, 300, 200, 200] });
  const user = await createUser(s.agent, 'buyer', { startingBalance: '20' });
  const special = price => write(s.agent, 'put', `/api/admin/users/${user.id}/prices`, { planId: plan.id, price });
  assert.match((await special('1.99').expect(400)).body.error, /below your cost \(\$2\.00\)/);
  await special('2.10').expect(200);
  // The supplier raises its price: the special price is behind now, so the buyer pays the new cost and the shop loses nothing.
  s.state.products = [item(1, 'Alpha', 3)];
  await s.round();
  const token = await apiToken(s.agent, user.id);
  const bought = (await s.api.post('/api/v1/purchase').set('Authorization', `Bearer ${token}`).send({ planId: plan.id }).expect(201)).body;
  assert.equal(bought.price_cents, 300);
  assert.equal(bought.balance_cents, '1700');
});

test('a bot sells at its owner\'s cost once its own price has fallen below it', async () => {
  const s = await shop([item(1, 'Alpha', 2)], { rate: 25 });
  await margins(s.agent);
  await s.load();
  const owner = await createUser(s.agent, 'bot_owner'), planId = (await s.list())[0].plans[0].id;
  const bot = (await s.pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_token,bot_username,expires_at,admin_telegram_id) VALUES (gen_random_uuid(),$1,'Bot','1:x','b',now()+interval '1 day','8200000001') RETURNING *`, [owner.id])).rows[0];
  await s.pool.query('INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,6000,5000)', [bot.id, planId]);
  const seen = async user => (await botCatalog(s.pool, bot, user))[0].plans[0].paise;
  assert.deepEqual([await seen({ tg_user_id: 1 }), await seen({ tg_user_id: 1, is_reseller: true })], [6000, 5000]);
  s.state.products = [item(1, 'Alpha', 2.2)];
  await s.round();
  assert.deepEqual([await seen({ tg_user_id: 1 }), await seen({ tg_user_id: 1, is_reseller: true })], [6000, 5500]);
});

test('a changed rupee rate makes the next automatic round run at once and moves bot prices; margins are the main admin\'s alone', async () => {
  const s = await shop([item(1, 'Alpha', 2)], { rate: 25 });
  await margins(s.agent, { bot: pct(10) });
  await s.load();
  assert.match(await autoLoadTick(s.pool, s.fetcher), /changed/);
  assert.equal(await autoLoadTick(s.pool, s.fetcher), null);
  await write(s.agent, 'put', '/api/admin/settings', { inr_per_usd: 50 }).expect(200);
  assert.equal((await s.list())[0].plans[0].prices.bot, 11000);
  assert.match(await autoLoadTick(s.pool, s.fetcher), /changed/);
  await s.api.get('/api/admin/margins').expect(401);
});
