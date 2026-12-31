import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createUser, closeAll, harness, REAL, write } from './helper.js';
import { checkOpenSubDeposits, subStartCents } from '../src/sub-funds.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const login = async (api, username, password = 'seller-pass') => (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password }).expect(200)).body;
const asUser = (api, token) => Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method =>
  [method, (path, body) => { const call = api[method](path).set('Authorization', `Bearer ${token}`); return method === 'get' ? call : call.send(body ?? {}); }]));
const balance = async as => (await as.get('/api/me/overview').expect(200)).body.balance_cents;

// Stands in for both gateways: PanelPay (Bearer key) and famgateway.in (X-Api-Key); a test marks an order paid.
function fakeGateways() {
  const state = { orders: new Map(), n: 0, keys: [] };
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  state.fetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('famgateway.in')) {
      state.keys.push(`fam:${init.headers['X-Api-Key']}`);
      if (u.endsWith('/api/create-order')) {
        const amount = JSON.parse(init.body).amount; const id = `fg_TEST${++state.n}`;
        state.orders.set(id, { paid: false, amount });
        return json({ status: 'success', data: { order_id: id, payable_amount: amount.toFixed(2), upi_intent: `upi://pay?pa=seller@fam&am=${amount}`, expires_at_ist: '01-01-2099 10:00:00' } });
      }
      const id = new URL(u).searchParams.get('order_id'); const o = state.orders.get(id);
      return json(o.paid ? { status: 'success', order_id: id, amount: o.amount.toFixed(2), utr: 'UTR1' } : { status: 'pending', order_id: id });
    }
    state.keys.push(`pp:${init.headers?.Authorization ?? ''}`);
    if (u.endsWith('/orders') && init.method === 'POST') {
      const amount = JSON.parse(init.body).amount; const id = `ord_TEST${++state.n}`;
      state.orders.set(id, { paid: false, amount });
      return json({ data: { order_id: id, amount, status: 'created', upi_link: `upi://pay?pa=seller@pp&am=${amount}` } });
    }
    const id = decodeURIComponent(u.split('/orders/')[1]); const o = state.orders.get(id);
    return json({ data: { order_id: id, amount: o.amount, status: o.paid ? 'captured' : 'created' } });
  };
  state.pay = () => { for (const o of state.orders.values()) o.paid = true; };
  return state;
}
async function family({ parentBalance = '50', ownRate = true } = {}) {
  const gw = fakeGateways();
  const h = await harness({ fetcher: gw.fetcher });
  const parent = await createUser(h.agent, 'sf_parent', { startingBalance: parentBalance });
  // These sellers were given the admin's own-rate access; the test below covers a seller without it.
  if (ownRate) await write(h.agent, 'patch', `/api/admin/users/${parent.id}`, { subOwnRate: true }).expect(200);
  const as = asUser(h.api, (await login(h.api, parent.username)).token);
  const child = (await as.post('/api/me/sub-sellers', { username: 'sf_child', password: 'child-pass' }).expect(201)).body;
  const kid = asUser(h.api, (await login(h.api, 'sf_child', 'child-pass')).token);
  return { ...h, gw, parent, as, child, kid };
}
const waitDue = pool => pool.query("UPDATE sub_deposits SET checked_at=now()-interval '10 seconds'");

nodeTest('a new sub-seller starts with $10 unless the admin set another starting balance', () => {
  assert.equal(subStartCents({ subseller_start_balance: null }), 1000);
  assert.equal(subStartCents({}), 1000);
  assert.equal(subStartCents({ subseller_start_balance: 25 }), 2500);
});

test('the first $10 is taken from the seller and can never be taken back; anything added later can', async () => {
  const { as, kid, child } = await family();
  assert.equal(child.balance_cents, '1000');
  assert.equal(await balance(as), '4000');
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '1', direction: 'take' }).expect(409);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '10', direction: 'take' }).expect(409);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '7', direction: 'give' }).expect(200);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '7.01', direction: 'take' }).expect(409);
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '7', direction: 'take' }).expect(200);
  assert.equal(await balance(kid), '1000');
  assert.equal(await balance(as), '4000');
  assert.equal((await as.get('/api/me/sub-sellers').expect(200)).body.data[0].locked_start_cents, '1000');
});

test('a seller without enough balance for the first $10 cannot create a sub-seller', async () => {
  const h = await harness();
  const parent = await createUser(h.agent, 'sf_poor', { startingBalance: '9.99' });
  const as = asUser(h.api, (await login(h.api, parent.username)).token);
  await as.post('/api/me/sub-sellers', { username: 'sf_none', password: 'child-pass' }).expect(409);
});

test("a sub-seller's deposit is paid to the seller's PanelPay and the balance moves out of the seller's wallet", async () => {
  const { as, kid, child, gw, pool } = await family();
  // Closed until the seller switches Add Funds on and saves a key and a rate.
  await kid.post('/api/me/sub-payments', { amount: '10' }).expect(403);
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  await kid.post('/api/me/sub-payments', { amount: '10' }).expect(409);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: 'abc' }).expect(400);
  const saved = (await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '25' }).expect(200)).body;
  assert.equal(saved.gateway, 'panelpay'); assert.equal(saved.ready, true); assert.equal(saved.api_key.endsWith('-key'), true); assert.equal(saved.api_key.includes('pp-seller'), false);
  assert.equal((await kid.get('/api/me/sub-payments').expect(200)).body.rate, 25);
  // The shop's own gateway and hand-reported deposits are closed for a sub-seller.
  await kid.post('/api/me/payments', { amount: '10' }).expect(403);
  await kid.post('/api/me/deposits', { amount: '5', method: 'upi', reference: 'KID-UTR' }).expect(403);
  // More than the seller's wallet can cover is refused before anyone pays.
  await kid.post('/api/me/sub-payments', { amount: '50' }).expect(409);
  // Only the shop's listed boxes can be picked.
  await kid.post('/api/me/sub-payments', { amount: '7' }).expect(400);
  // Exactly like the shop's Add Funds: pay $3 (300 rupees) and, at 25 rupees for $1, get $12.
  const order = (await kid.post('/api/me/sub-payments', { amount: '3' }).expect(201)).body;
  assert.equal(order.inr, '300.00'); assert.equal(order.pay_cents, '300'); assert.equal(order.credit_cents, '1200'); assert.equal(order.upi_id, 'seller@pp'); assert.match(order.qr_url, /^data:image\/png;base64,/);
  assert.ok(gw.keys.includes('pp:Bearer pp-seller-key'));
  await waitDue(pool);
  assert.equal((await kid.get(`/api/me/sub-payments/${order.id}`).expect(200)).body.status, 'pending');
  assert.equal(await balance(kid), '1000');
  gw.pay(); await waitDue(pool);
  const paid = (await kid.get(`/api/me/sub-payments/${order.id}`).expect(200)).body;
  assert.equal(paid.status, 'paid'); assert.equal(paid.balance_cents, '2200');
  assert.equal(await balance(as), '2800');
  // A second look never credits twice.
  await waitDue(pool);
  await kid.get(`/api/me/sub-payments/${order.id}`).expect(200);
  assert.equal(await balance(kid), '2200'); assert.equal(await balance(as), '2800');
  const seen = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(seen.payments.length, 1); assert.equal(seen.payments[0].username, 'sf_child'); assert.equal(seen.payments[0].credit_cents, '1200');
  // Deposited balance is above the first $10, so the seller may take it back.
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '10', direction: 'take' }).expect(200);
});

test('when the admin switches FamGateway on for a seller, PanelPay is hidden and sub-sellers pay through FamGateway', async () => {
  const { as, kid, child, gw, pool, agent, parent } = await family();
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '90' }).expect(200);
  // A PanelPay payment is opened before the switch.
  const early = (await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body;
  const changed = (await write(agent, 'patch', `/api/admin/users/${parent.id}`, { subFamgateway: true }).expect(200)).body;
  assert.equal(changed.sub_famgateway, true);
  // Hidden = gone: the PanelPay key is erased and its unpaid payment is closed, even if money shows up there later.
  const kept = async () => (await pool.query('SELECT sub_payment FROM users WHERE id=$1', [parent.id])).rows[0].sub_payment;
  assert.ok(!('panelpay_api_key' in await kept()));
  gw.pay(); await waitDue(pool);
  assert.equal((await kid.get(`/api/me/sub-payments/${early.id}`).expect(200)).body.status, 'cancelled');
  assert.equal(await balance(kid), '1000');
  const now = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(now.gateway, 'famgateway'); assert.equal(now.api_key, ''); assert.equal(now.ready, false);
  await kid.post('/api/me/sub-payments', { amount: '5' }).expect(409);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'fam-seller-key', rate: '90' }).expect(200);
  const order = (await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body;
  assert.equal(order.inr, '500.00'); assert.equal(order.credit_cents, '556'); assert.equal(order.upi_id, 'seller@fam');
  assert.ok(gw.keys.includes('fam:fam-seller-key'));
  gw.pay(); await waitDue(pool);
  assert.equal((await kid.get(`/api/me/sub-payments/${order.id}`).expect(200)).body.status, 'paid');
  assert.equal(await balance(kid), '1556'); assert.equal(await balance(as), '3444');
  // Switching back shows PanelPay again, empty: the FamGateway key is erased and the PanelPay key was not kept.
  await write(agent, 'patch', `/api/admin/users/${parent.id}`, { subFamgateway: false }).expect(200);
  const back = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(back.gateway, 'panelpay'); assert.equal(back.api_key, ''); assert.equal(back.ready, false);
  assert.ok(!('famgateway_api_key' in await kept()));
  await kid.post('/api/me/sub-payments', { amount: '5' }).expect(409);
});

test('a payment that arrives when the seller wallet is short is held, then added once the seller has balance', async () => {
  const { as, kid, child, gw, pool, agent, parent } = await family({ parentBalance: '20' });
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '90' }).expect(200);
  const order = (await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body;
  // The seller spends their balance before the payment is confirmed.
  await write(agent, 'post', `/api/admin/users/${parent.id}/balance`, { amount: '10', direction: 'debit', note: 'test', idempotencyKey: 'sf-debit-0001' }).expect(200);
  gw.pay(); await waitDue(pool);
  assert.equal((await kid.get(`/api/me/sub-payments/${order.id}`).expect(200)).body.status, 'held');
  assert.equal(await balance(kid), '1000'); assert.equal(await balance(as), '0');
  await write(agent, 'post', `/api/admin/users/${parent.id}/balance`, { amount: '15', direction: 'credit', note: 'test', idempotencyKey: 'sf-credit-0001' }).expect(200);
  assert.equal((await as.get('/api/me/sub-sellers/payment').expect(200)).body.payments[0].status, 'paid');
  assert.equal(await balance(kid), '1556'); assert.equal(await balance(as), '944');
});

test("the seller's rate stays hidden and the admin's rupee rate is charged until the admin gives the own-rate access", async () => {
  const { as, kid, child, agent, parent } = await family({ ownRate: false });
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  // No access: a typed rate is refused, and with no admin rate nobody can pay.
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '90' }).expect(403);
  const first = (await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key' }).expect(200)).body;
  assert.equal(first.own_rate, false); assert.equal(first.rate, ''); assert.equal(first.ready, false);
  await kid.post('/api/me/sub-payments', { amount: '5' }).expect(409);
  await write(agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  const hidden = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(hidden.rate_in_use, 25); assert.equal(hidden.ready, true);
  assert.equal((await kid.get('/api/me/sub-payments').expect(200)).body.rate, 25);
  assert.equal((await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body.credit_cents, '2000');
  // Access given: the seller's own rate is charged once typed; until then the admin's rate still holds.
  assert.equal((await write(agent, 'patch', `/api/admin/users/${parent.id}`, { subOwnRate: true }).expect(200)).body.sub_own_rate, true);
  assert.equal((await as.get('/api/me/sub-sellers/payment').expect(200)).body.rate_in_use, 25);
  const own = (await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '90' }).expect(200)).body;
  assert.equal(own.own_rate, true); assert.equal(own.rate, '90'); assert.equal(own.rate_in_use, 90);
  assert.equal((await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body.credit_cents, '556');
  // Access taken away: back to the admin's rate, and the seller's typed rate is erased.
  await write(agent, 'patch', `/api/admin/users/${parent.id}`, { subOwnRate: false }).expect(200);
  const back = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(back.rate, ''); assert.equal(back.rate_in_use, 25);
  assert.equal((await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body.credit_cents, '2000');
  // Access given again: the old 90 does not come back; the admin's rate holds until the seller types a new one.
  await write(agent, 'patch', `/api/admin/users/${parent.id}`, { subOwnRate: true }).expect(200);
  const again = (await as.get('/api/me/sub-sellers/payment').expect(200)).body;
  assert.equal(again.own_rate, true); assert.equal(again.rate, ''); assert.equal(again.rate_in_use, 25);
});

test("a sub-seller's payment made after the pay screen was closed is still added by the server's own round", async () => {
  const { as, kid, child, gw, pool } = await family();
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '25' }).expect(200);
  const before = Number(await balance(kid));
  const order = (await kid.post('/api/me/sub-payments', { amount: '5' }).expect(201)).body;
  await kid.post(`/api/me/sub-payments/${order.id}/cancel`).expect(200);
  gw.pay(); await pool.query("UPDATE sub_deposits SET checked_at=now()-interval '1 minute'");
  assert.equal(await checkOpenSubDeposits(pool, { fetcher: gw.fetcher }), 1);
  assert.equal(Number(await balance(kid)), before + Number(order.credit_cents));
  await pool.query("UPDATE sub_deposits SET checked_at=now()-interval '1 minute'");
  assert.equal(await checkOpenSubDeposits(pool, { fetcher: gw.fetcher }), 0);
  assert.equal(Number(await balance(kid)), before + Number(order.credit_cents));
});

test("a paid deposit that waited for the seller's wallet is added by itself once the wallet can cover it, exactly once", async () => {
  const { as, kid, child, gw, pool, agent, parent } = await family({ parentBalance: '22' });
  await as.patch(`/api/me/sub-sellers/${child.id}`, { canAddFunds: true }).expect(200);
  await as.put('/api/me/sub-sellers/payment', { apiKey: 'pp-seller-key', rate: '25' }).expect(200);
  await kid.post('/api/me/sub-payments', { amount: '3' }).expect(201);   // adds $12, all the seller has left
  await as.post(`/api/me/sub-sellers/${child.id}/balance`, { amount: '5', direction: 'give' }).expect(200);
  gw.pay(); await waitDue(pool);
  const round = () => checkOpenSubDeposits(pool, { fetcher: gw.fetcher });
  await round(); await round();
  assert.equal((await pool.query('SELECT status FROM sub_deposits')).rows[0].status, 'held');
  assert.equal(await balance(kid), '1500');
  await write(agent, 'post', `/api/admin/users/${parent.id}/balance`, { amount: '5', direction: 'credit', note: 'top up', idempotencyKey: 'held-top-up' }).expect(200);
  assert.equal(await round(), 1); assert.equal(await round(), 0);
  assert.equal(await balance(kid), '2700'); assert.equal(await balance(as), '0');
});
