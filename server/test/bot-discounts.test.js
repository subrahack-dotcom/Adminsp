// Event discount (owner's request 2027-01-01): all products or one product, a percentage or rupees, never below the bot owner's cost,
// shown on the price button and charged at checkout.
import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { botCatalog } from '../src/bot/catalog.js';
import { fontText } from '../src/bot/fonts.js';
import { ALL_PRODUCTS, discountBadge, discountPrice, pickDiscount } from '../src/bot/plan-margins.js';
import { reservePurchase } from '../src/bot/purchases.js';
import { salePriceHtml, salePriceLabel } from '../src/bot/screens.js';
import { closeAll, createProduct, createUser, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', CUSTOMER = 777000111, RESELLER = 777000222;
const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { is_bot: true, username: 'my_shop_bot' } }) });

nodeTest('the sums: percentage and rupees, stopped at the cost, and the badge says what is really taken off', () => {
  const pct = { kind: 'pct', value: 10 }, fixed = { kind: 'fixed', value: 5 };
  assert.deepEqual(discountPrice(10000, 5000, pct), { paise: 9000, off: 1000 });
  assert.deepEqual(discountPrice(10000, 5000, fixed), { paise: 9500, off: 500 });
  assert.deepEqual(discountPrice(10000, 5000, { kind: 'fixed', value: 70 }), { paise: 5000, off: 5000 });   // never below the cost
  assert.deepEqual(discountPrice(10000, 9800, { kind: 'pct', value: 50 }), { paise: 9800, off: 200 });
  assert.deepEqual(discountPrice(5000, 5000, pct), { paise: 5000, off: 0 });                                 // already at cost: no discount
  assert.deepEqual(discountPrice(300, 0, { kind: 'fixed', value: 5 }), { paise: 100, off: 200 });            // own stock: never free
  assert.deepEqual(discountPrice(50, 0, { kind: 'fixed', value: 5 }), { paise: 50, off: 0 });
  assert.deepEqual(discountPrice(0, 0, pct), { paise: 0, off: 0 });                                          // not on sale stays not on sale
  assert.deepEqual([discountBadge(pct, 10000, 1000), discountBadge(fixed, 10000, 500), discountBadge({ kind: 'fixed', value: 2.5 }, 10000, 250)], ['10% OFF', '₹5 OFF', '₹2.50 OFF']);
  assert.deepEqual([discountBadge({ kind: 'fixed', value: 70 }, 10000, 5000), discountBadge(pct, 5000, 0)], ['₹50 OFF', '']);
  const all = { active: true, n: 'all' }, own = { active: true, n: 'own' };
  assert.deepEqual([pickDiscount(all, own).n, pickDiscount(all, { ...own, active: false }).n, pickDiscount(all, undefined).n, pickDiscount({ ...all, active: false }, undefined), pickDiscount(null, null)], ['own', 'all', 'all', null, null]);
});

nodeTest('the price button shows the old price struck through, the new price and the badge, in any button font', () => {
  const plan = { paise: 9000, was: 10000, badge: '10% OFF', event: 'Diwali' };
  assert.equal(salePriceLabel(plan), '₹\u03361\u03360\u03360\u0336 ₹90 🔥 10% OFF');
  assert.equal(salePriceLabel({ paise: 9550, was: 10000, badge: '₹4.50 OFF' }), '₹\u03361\u03360\u03360\u0336 ₹95.50 🔥 ₹4.50 OFF');
  assert.equal(salePriceLabel({ paise: 10000 }), '₹100.00');                                               // no discount: as before
  assert.equal(fontText(salePriceLabel(plan), 'sans_bold'), '₹\u0336𝟭\u0336𝟬\u0336𝟬\u0336 ₹𝟵𝟬 🔥 𝟭𝟬% 𝗢𝗙𝗙');
  assert.equal(salePriceHtml(plan), '<s>₹100.00</s> <b>₹90.00</b> 🔥 <b>Diwali: 10% OFF</b>');
  assert.equal(salePriceHtml({ paise: 9000, was: 10000, badge: '10% OFF', event: '<b>' }), '<s>₹100.00</s> <b>₹90.00</b> 🔥 <b>&lt;b&gt;: 10% OFF</b>');
  assert.equal(salePriceHtml({ paise: 10000 }), '₹100.00');
});

// The bot owner pays $2.00 = ₹50 for the plan (₹25 per $) and sells it at ₹100 to users and ₹80 to resellers. A second product sells at ₹200.
async function setup() {
  const h = await harness({ fetcher });
  await createUser(h.agent, 'user_a', { startingBalance: '10' });
  const product = await createProduct(h.agent, { price: '2.00', keys: ['K-1', 'K-2', 'K-3'] }), planId = product.plans[0].id;
  const second = await createProduct(h.agent, { price: '2.00', name: 'Second Product', keys: ['S-1'] }), secondPlan = second.plans[0].id;
  const hosting = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 3, inr_per_usd: 25 }).expect(200);
  const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'user_a', password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  const as = { get: path => auth(h.api.get(path)), post: (path, body = {}) => auth(h.api.post(path)).send(body), del: path => auth(h.api.delete(path)) };
  const id = (await as.post('/api/me/hosting/bots', { planId: hosting.id, name: 'Bot of A', token: TOKEN, adminId: '8200000001', idempotencyKey: 'discount-bot-1' }).expect(201)).body.bot.id;
  await h.pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1', [id]);
  await h.pool.query('INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,10000,8000),($1,$3,20000,0)', [id, planId, secondPlan]);
  await h.pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,username,wallet_paise,is_reseller) VALUES ($1,$2,'Ravi','ravi_k',100000,false),($1,$3,'Sita','sita_r',100000,true)", [id, CUSTOMER, RESELLER]);
  const base = `/api/me/hosting/bots/${id}/ctl/discounts`;
  const bot = async () => (await h.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [id])).rows[0];
  // [price, old price, badge] of each product's plan as one customer sees it.
  const shown = async (user = CUSTOMER, is_reseller = false) => Object.fromEntries((await botCatalog(h.pool, await bot(), { tg_user_id: user, is_reseller })).map(p => [p.name, [p.plans[0].paise, p.plans[0].was ?? null, p.plans[0].badge ?? '']]));
  return { ...h, as, id, base, bot, shown, product, planId, second };
}

test('an all-products percentage discount lowers every price, for users and resellers, and can be switched off and removed', async () => {
  const t = await setup();
  assert.deepEqual(await t.shown(), { 'Test Product': [10000, null, ''], 'Second Product': [20000, null, ''] });
  const saved = (await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10, label: 'Diwali', active: true }).expect(200)).body;
  assert.deepEqual([saved.all, saved.products, saved.discounted, saved.cut_short], [{ kind: 'pct', value: 10, label: 'Diwali', active: true }, [], 2, 0]);
  assert.deepEqual(await t.shown(), { 'Test Product': [9000, 10000, '10% OFF'], 'Second Product': [18000, 20000, '10% OFF'] });
  assert.deepEqual((await t.shown(RESELLER, true))['Test Product'], [7200, 8000, '10% OFF']);
  await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10, label: 'Diwali', active: false }).expect(200);
  assert.deepEqual(await t.shown(), { 'Test Product': [10000, null, ''], 'Second Product': [20000, null, ''] });
  await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10, active: true }).expect(200);
  assert.equal((await t.as.del(`${t.base}/all`).expect(200)).body.all, null);
  assert.deepEqual(await t.shown(), { 'Test Product': [10000, null, ''], 'Second Product': [20000, null, ''] });
});

test("a product's own discount is used instead of the all-products one, only while it is on", async () => {
  const t = await setup();
  await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10 }).expect(200);
  const saved = (await t.as.post(`${t.base}/${t.product.id}`, { kind: 'fixed', value: 5, label: 'Sale' }).expect(200)).body;
  assert.deepEqual(saved.products, [{ pid: t.product.id, name: 'Test Product', kind: 'fixed', value: 5, label: 'Sale', active: true }]);
  assert.deepEqual(await t.shown(), { 'Test Product': [9500, 10000, '₹5 OFF'], 'Second Product': [18000, 20000, '10% OFF'] });
  await t.as.post(`${t.base}/${t.product.id}`, { kind: 'fixed', value: 5, label: 'Sale', active: false }).expect(200);
  assert.deepEqual((await t.shown())['Test Product'], [9000, 10000, '10% OFF']);
  await t.as.del(`${t.base}/${t.product.id}`).expect(200);
  assert.deepEqual((await t.shown())['Test Product'], [9000, 10000, '10% OFF']);
  // A customer's personal price is their own deal: no discount on top.
  await t.pool.query('INSERT INTO bot_user_prices(bot_id,tg_user_id,plan_id,price_paise) VALUES ($1,$2,$3,7000)', [t.id, CUSTOMER, t.planId]);
  assert.deepEqual((await t.shown())['Test Product'], [7000, null, '']);
});

test('a discount never takes a price below what the bot owner pays, and the owner is told how many plans it stops at', async () => {
  const t = await setup();
  const saved = (await t.as.post(`${t.base}/all`, { kind: 'fixed', value: 70 }).expect(200)).body;
  assert.deepEqual([saved.discounted, saved.cut_short], [2, 1]);
  assert.deepEqual(await t.shown(), { 'Test Product': [5000, 10000, '₹50 OFF'], 'Second Product': [13000, 20000, '₹70 OFF'] });
  assert.deepEqual((await t.shown(RESELLER, true))['Test Product'], [5000, 8000, '₹30 OFF']);
  assert.equal((await t.as.post(`${t.base}/all`, { kind: 'pct', value: 99 }).expect(200)).body.cut_short, 2);
  assert.deepEqual((await t.shown())['Test Product'], [5000, 10000, '₹50 OFF']);
});

test('what cannot be a discount is refused, and so is a product of another shop', async () => {
  const t = await setup();
  for (const body of [{ kind: 'pct', value: 100 }, { kind: 'pct', value: 0 }, { kind: 'fixed', value: -5 }, { kind: 'fixed', value: 1.234 }, { kind: 'free', value: 5 }, { kind: 'pct', value: 10, label: 'x'.repeat(25) }, { kind: 'pct' }])
    await t.as.post(`${t.base}/all`, body).expect(400);
  await t.as.post(`${t.base}/11111111-1111-4111-8111-111111111111`, { kind: 'pct', value: 10 }).expect(404);
  await t.as.post(`${t.base}/${ALL_PRODUCTS}`, { kind: 'pct', value: 10 }).expect(404);
  assert.deepEqual((await t.as.get(t.base).expect(200)).body, { max_label: 24, max_pct: 99, all: null, products: [], discounted: 0, cut_short: 0 });
});

test('the customer is charged the discounted price at checkout, and the full price again once the discount is off', async () => {
  const t = await setup();
  await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10, label: 'Event' }).expect(200);
  const first = await reservePurchase(t.pool, await t.bot(), CUSTOMER, t.planId, null);
  assert.deepEqual([Number(first.purchase.price_paise), first.wallet], [9000, 91000]);
  await t.as.post(`${t.base}/all`, { kind: 'pct', value: 10, label: 'Event', active: false }).expect(200);
  const second = await reservePurchase(t.pool, await t.bot(), CUSTOMER, t.planId, null);
  assert.deepEqual([Number(second.purchase.price_paise), second.wallet], [10000, 81000]);
});
