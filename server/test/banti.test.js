import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { bantiCostCents, bantiCall, bantiBuy, BANTI } from '../src/banti.js';
import { placeOrder } from '../src/orders.js';
import { harness, closeAll, createProduct, createUser, REAL, write } from './helper.js';

after(closeAll);
const URL_ = 'https://supplier.example/api/reseller_v1.php';
const LIST = [
  { product_id: 'P1', name: 'Alpha', status: 'active', durations: [{ duration: '1 Day', price_pro_credit: 2 }, { duration: '7 Days', price_pro_credit: 10 }] },
  { product_id: 'P2', name: 'Beta', status: 'active', durations: [{ duration: '1 Day', price_pro_credit: 1 }] },
];
// A stand-in for the supplier: remembers every request and answers the price list or a purchase.
function supplier({ products = LIST, key = 'BANTI-KEY-1' } = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    const body = Object.fromEntries(new URLSearchParams(options.body));
    calls.push({ url, body, master: options.headers['x-master-key'] });
    const data = body.action === 'price_list' ? { status: 'success', products } : body.action === 'buy' ? { status: 'success', keys: key ? [key] : [] } : { status: 'error', msg: 'Unknown action' };
    return { ok: true, status: 200, json: async () => data };
  };
  return { fetcher, calls };
}
const cents = async (pool, id) => { const r = (await pool.query('SELECT cost_cents,price_cents,reseller_price_cents,pro_price_cents FROM product_plans WHERE id=$1', [id])).rows[0]; return [r.cost_cents, r.price_cents, r.reseller_price_cents, r.pro_price_cents].map(Number); };
const connect = (agent, extra = {}) => write(agent, 'put', '/api/admin/sources/banti', { url: URL_, apiKey: 'api-key-1234567890', masterKey: 'master-key-abcdefgh', creditInr: 15, ...extra }).expect(200);

test('cost in dollars = credits x rupees per credit / rupees per dollar', () => {
  assert.equal(bantiCostCents(2, 15, 25), 120);   // 2 credits x ₹15 = ₹30; ₹30 / ₹25 = $1.20
  assert.equal(bantiCostCents(1, 15, 90), 17);    // ₹15 / ₹90 = $0.1666 → 17 cents
  assert.equal(bantiCostCents(0, 15, 25), 0);
});
test('a call sends both keys and hides the supplier from everyone but the main admin', async () => {
  const { fetcher, calls } = supplier();
  const cfg = { url: URL_, apiKey: 'k', masterKey: 'm' };
  await bantiCall(cfg, { action: 'price_list' }, fetcher);
  assert.deepEqual(calls[0], { url: URL_, body: { api_key: 'k', action: 'price_list' }, master: 'm' });
  const hidden = error => { assert.doesNotMatch(error.message, /banti|credit/i); return true; };
  await assert.rejects(bantiCall({ ...cfg, masterKey: '' }, { action: 'price_list' }, fetcher), e => hidden(e) && /not connected/.test(e.detail));
  await assert.rejects(bantiCall(cfg, { action: 'nope' }, fetcher), e => hidden(e) && /Unknown action/.test(e.detail));
  assert.equal(await bantiBuy(cfg, { pid: 'P1', duration: '1 Day' }, fetcher), 'BANTI-KEY-1');
  assert.deepEqual(calls.at(-1).body, { api_key: 'k', action: 'buy', product_id: 'P1', duration: '1 Day', quantity: '1' });
  await assert.rejects(bantiBuy(cfg, { pid: 'P1', duration: '1 Day' }, supplier({ key: '' }).fetcher), e => /without a key/.test(e.detail));
});

test('settings are saved, the keys never come back, and Test asks the supplier for its price list', { skip: !REAL }, async () => {
  const { fetcher, calls } = supplier();
  const { agent } = await harness({ fetcher });
  const empty = (await agent.get('/api/admin/sources/banti').expect(200)).body;
  assert.equal(empty.connected, false); assert.equal(empty.url, 'https://bantibhaiya.to/api/reseller_v1.php'); assert.equal(empty.apiKeyMask, '');
  await write(agent, 'post', '/api/admin/sources/banti/test', {}).expect(409);
  await connect(agent, { markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } });
  const saved = (await agent.get('/api/admin/sources/banti').expect(200)).body;
  assert.equal(saved.connected, true); assert.equal(saved.url, URL_); assert.equal(saved.creditInr, 15);
  assert.equal(saved.apiKeyMask, '••••7890'); assert.equal(saved.masterKeyMask, '••••efgh');
  assert.doesNotMatch(JSON.stringify(saved), /api-key-1234567890|master-key-abcdefgh/);
  assert.deepEqual(saved.markupTiers, { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } });
  // Saving other fields keeps the keys.
  await write(agent, 'put', '/api/admin/sources/banti', { creditInr: 20 }).expect(200);
  assert.equal((await agent.get('/api/admin/sources/banti').expect(200)).body.connected, true);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/test', {}).expect(200)).body, { ok: true, products: 2 });
  assert.equal(calls.at(-1).body.action, 'price_list'); assert.equal(calls.at(-1).master, 'master-key-abcdefgh');
  for (const bad of [{ url: 'http://plain.example/api' }, { creditInr: 0 }, { creditInr: -1 }, { markupPct: 1001 }, { nope: 1 }]) await write(agent, 'put', '/api/admin/sources/banti', bad).expect(400);
});

test('Load brings only the chosen products at credits x rate with the three margins; margins survive a re-load', { skip: !REAL }, async () => {
  const { fetcher } = supplier();
  const { agent, pool } = await harness({ fetcher });
  const stock = await createProduct(agent);
  await connect(agent, { markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } });
  // Without the shop's rupees-per-dollar rate a credit price cannot become dollars.
  assert.match((await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'] }).expect(409)).body.error, /₹ for \$1/);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  const before = (await agent.get('/api/admin/sources/banti/catalog').expect(200)).body.products;
  assert.deepEqual(before, [{ name: 'Alpha', plans: 2, loaded: false, off: false, up: 0, down: 0, changes: [] }, { name: 'Beta', plans: 1, loaded: false, off: false, up: 0, down: 0, changes: [] }]);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'] }).expect(200)).body, { created: 2, updated: 0, skipped: 0, total: 1 });
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Gone'] }).expect(404);
  const products = (await pool.query('SELECT name,source,source_ref FROM products WHERE source=$1', [BANTI])).rows;
  assert.deepEqual(products, [{ name: 'Alpha', source: BANTI, source_ref: 'P1' }]);
  assert.equal((await agent.get('/api/admin/sources/banti/catalog').expect(200)).body.products[0].loaded, true);
  const plans = (await agent.get('/api/admin/sources/banti/plans').expect(200)).body.data;
  const day = plans.find(p => p.label === '1 Day'), week = plans.find(p => p.label === '7 Days');
  // 2 credits x ₹15 / ₹25 = $1.20 → user +10% = $1.32, reseller +5% = $1.26, pro +$0.10 = $1.30
  assert.deepEqual(await cents(pool, day.id), [120, 132, 126, 130]);
  assert.deepEqual(await cents(pool, week.id), [600, 660, 630, 610]);
  // An individual margin decides that plan alone; Apply leaves own stock and the other plan as they were.
  await write(agent, 'put', `/api/admin/sources/banti/plans/${day.id}/margin`, { margin: { pct: 0, fixed: 0.5, reseller: { pct: 0, fixed: 0.25 }, pro: { pct: 0, fixed: 0 } } }).expect(200);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/apply-margins', {}).expect(200)).body, { updated: 2 });
  assert.deepEqual(await cents(pool, day.id), [120, 170, 145, 120]);
  assert.deepEqual(await cents(pool, week.id), [600, 660, 630, 610]);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans WHERE id=$1', [stock.plans[0].id])).rows[0].price_cents), 500);
  const info = (await agent.get('/api/admin/sources/banti').expect(200)).body;
  assert.equal(info.plans, 2); assert.equal(info.individualMargins, 1); assert.ok(info.planMargins[day.id]);
  // A margin of this shop cannot be put on another source's plan, and the parent shop's list does not show these plans.
  await write(agent, 'put', `/api/admin/sources/banti/plans/${stock.plans[0].id}/margin`, { margin: { pct: 1, fixed: 0 } }).expect(404);
  assert.equal((await agent.get('/api/admin/sources/upstream/plans').expect(200)).body.total, 0);
  // A new rupee rate reaches the cost with the next Load; the individual margin stays.
  await write(agent, 'put', '/api/admin/sources/banti', { creditInr: 30 }).expect(200);
  // Before that Load, the pop-up names the plans whose original went up (original at the last Load → original now, margins not counted); a product not loaded has nothing to compare.
  const risen = (await agent.get('/api/admin/sources/banti/catalog').expect(200)).body.products;
  assert.deepEqual(risen[0], { name: 'Alpha', plans: 2, loaded: true, off: false, up: 2, down: 0, changes: [{ label: '1 Day', from: 120, to: 240, what: 'original' }, { label: '7 Days', from: 600, to: 1200, what: 'original' }] });
  assert.equal(risen[1].up, 0);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'] }).expect(200)).body, { created: 0, updated: 2, skipped: 0, total: 1 });
  assert.deepEqual(await cents(pool, day.id), [240, 290, 265, 240]);
  assert.deepEqual(await cents(pool, week.id), [1200, 1320, 1260, 1210]);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/plan-margins/clear', {}).expect(200)).body, { cleared: 1 });
  assert.deepEqual(await cents(pool, day.id), [240, 264, 252, 250]);
});

test('a duration in odd capitals is shown tidy, while a purchase still sends the supplier its own text', { skip: !REAL }, async () => {
  const odd = [{ product_id: 'P9', name: 'Odd', status: 'active', durations: [{ duration: '1 DaYs', price_pro_credit: 2 }, { duration: '30 DaYs', price_pro_credit: 9 }, { duration: 'LiFeTime', price_pro_credit: 20 }] }];
  const { fetcher, calls } = supplier({ products: odd });
  const { agent, pool } = await harness({ fetcher });
  await connect(agent, { markupPct: 0, markupFixed: 0 });
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Odd'] }).expect(200);
  const rows = async () => (await pool.query("SELECT pl.id,pl.label,pl.source_plan_id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source=$1 ORDER BY pl.cost_cents", [BANTI])).rows;
  assert.deepEqual((await rows()).map(r => [r.label, r.source_plan_id]), [['1 Day', '1 DaYs'], ['30 Days', '30 DaYs'], ['Lifetime', 'LiFeTime']]);
  // A plan loaded before this rule still shows the raw text: the next Load tidies it. A name the admin typed stays.
  const [day, month] = await rows();
  await pool.query('UPDATE product_plans SET label=source_plan_id WHERE id=$1', [day.id]);
  await pool.query("UPDATE product_plans SET label='One month' WHERE id=$1", [month.id]);
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Odd'] }).expect(200)).body, { created: 0, updated: 3, skipped: 0, total: 1 });
  assert.deepEqual((await rows()).map(r => r.label), ['1 Day', 'One month', 'Lifetime']);
  const user = await createUser(agent, 'odd_buyer', { startingBalance: '10' });
  const result = await placeOrder(pool, { user: { id: user.id }, portal: true }, { planId: day.id, idempotency_key: 'odd-order-1' }, fetcher);
  assert.equal(result.status, 'completed');
  assert.deepEqual(calls.at(-1).body, { api_key: 'api-key-1234567890', action: 'buy', product_id: 'P9', duration: '1 DaYs', quantity: '1' });
});

test('buying a loaded product debits the wallet once and delivers the supplier key', { skip: !REAL }, async () => {
  const { fetcher, calls } = supplier();
  const { agent, pool } = await harness({ fetcher });
  await connect(agent, { markupPct: 10, markupFixed: 0 });
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Alpha'] }).expect(200);
  const user = await createUser(agent, 'banti_buyer', { startingBalance: '10' });
  const plan = (await agent.get('/api/admin/sources/banti/plans').expect(200)).body.data.find(p => p.label === '1 Day');
  const balance = async () => Number((await pool.query('SELECT balance_cents FROM users WHERE id=$1', [user.id])).rows[0].balance_cents);
  const req = { user: { id: user.id }, portal: true }, body = { planId: plan.id, idempotency_key: 'banti-order-1' };
  const result = await placeOrder(pool, req, body, fetcher);
  assert.equal(result.status, 'completed'); assert.equal(result.key, 'BANTI-KEY-1'); assert.equal(await balance(), 1000 - 132);
  assert.deepEqual(calls.at(-1).body, { api_key: 'api-key-1234567890', action: 'buy', product_id: 'P1', duration: '1 Day', quantity: '1' });
  const buys = () => calls.filter(c => c.body.action === 'buy').length;
  await placeOrder(pool, req, body, fetcher);
  assert.equal(buys(), 1); assert.equal(await balance(), 868);
  // A refused purchase keeps the money reserved for the admin to settle; it is never refunded by itself.
  const failed = await placeOrder(pool, req, { ...body, idempotency_key: 'banti-order-2' }, supplier({ key: '' }).fetcher);
  assert.equal(failed.status, 'pending'); assert.equal(await balance(), 736);
});

test('a Load saves "DaYs" as "Days" by itself, also on a plan loaded before, and a purchase still sends the supplier its own text', { skip: !REAL }, async () => {
  const products = [{ product_id: 'P9', name: 'Gamma', status: 'active', durations: [{ duration: '1 DaYs', price_pro_credit: 1 }, { duration: '7 DaYs', price_pro_credit: 5 }] }];
  const { fetcher } = supplier({ products });
  const { agent, pool } = await harness({ fetcher });
  await connect(agent);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  assert.ok(!JSON.stringify((await agent.get('/api/admin/sources/banti/catalog').expect(200)).body).includes('DaYs'));
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Gamma'] }).expect(200);
  const plans = async () => (await pool.query("SELECT pl.label,pl.source_plan_id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name='Gamma' ORDER BY pl.cost_cents")).rows.map(r => [r.label, r.source_plan_id]);
  assert.deepEqual(await plans(), [['1 Day', '1 DaYs'], ['7 Days', '7 DaYs']]);
  // A plan saved with the old spelling is put right by the next Load; a name the admin typed is kept.
  await pool.query("UPDATE product_plans SET label=source_plan_id WHERE source_plan_id='1 DaYs'");
  await pool.query("UPDATE product_plans SET label='One week' WHERE source_plan_id='7 DaYs'");
  await write(agent, 'post', '/api/admin/sources/banti/sync', { names: ['Gamma'] }).expect(200);
  assert.deepEqual(await plans(), [['1 Day', '1 DaYs'], ['One week', '7 DaYs']]);
});
