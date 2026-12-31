import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createUser, closeAll, harness, REAL, write } from './helper.js';
import { parseOffers, quote, amountAgrees, checkOpenPayments } from '../src/payments.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const KEY = 'test-gateway-key';
const login = async (api, username) => (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body;
const asUser = (api, token) => ({
  get: path => api.get(path).set('Authorization', `Bearer ${token}`),
  post: (path, body = {}) => api.post(path).set('Authorization', `Bearer ${token}`).send(body),
});
// Stands in for famgateway.in: remembers created orders and reports the state the test sets.
function fakeGateway() {
  const state = { orders: new Map(), calls: [], n: 0 };
  const json = body => ({ ok: true, json: async () => body });
  state.fetcher = async (url, init = {}) => {
    state.calls.push({ url: String(url), init });
    if (String(url).endsWith('/api/create-order')) {
      assert.equal(init.headers['X-Api-Key'], KEY);
      const amount = JSON.parse(init.body).amount; const id = `fg_TEST${++state.n}`;
      state.orders.set(id, { status: 'pending', amount });
      return json({ status: 'success', data: { order_id: id, upi_id: 'shop@fam', amount: String(amount), payable_amount: String(amount),
        upi_intent: `upi://pay?pa=shop@fam&am=${amount}`, expires_at_ist: '01-01-2099 10:00:00' } });
    }
    const id = new URL(String(url)).searchParams.get('order_id'); const o = state.orders.get(id);
    return json(o.status === 'success' ? { status: 'success', order_id: id, amount: Number(o.paid ?? o.amount).toFixed(2), utr: o.utr } : { status: o.status, order_id: id });
  };
  return state;
}
async function setup() {
  const gw = fakeGateway();
  const h = await harness({ fetcher: gw.fetcher, env: { FAMGATEWAY_API_KEY: KEY, RAILWAY_PUBLIC_DOMAIN: 'shop.example.test' } });
  await write(h.agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  await createUser(h.agent, 'payer_one');
  const as = asUser(h.api, (await login(h.api, 'payer_one')).token);
  return { ...h, gw, as };
}

nodeTest('paying $1 always costs 100 rupees; the admin rate decides how much balance it adds', () => {
  assert.deepEqual(parseOffers('3, 50=0.5'), [{ payCents: 300, bonusPct: 0 }, { payCents: 5000, bonusPct: 0.5 }]);
  const at25 = { add_funds_map: '', inr_per_usd: 25, pro_inr_per_usd: null };
  assert.deepEqual(quote({ tier: 'user' }, at25, '1'), { payCents: 100, creditCents: 400, inr: '100.00' });
  assert.deepEqual(quote({ tier: 'user' }, at25, '3'), { payCents: 300, creditCents: 1200, inr: '300.00' });
  assert.deepEqual(quote({ tier: 'user' }, at25, '50'), { payCents: 5000, creditCents: 20100, inr: '5000.00' });
  assert.deepEqual(quote({ tier: 'user' }, at25, '100'), { payCents: 10000, creditCents: 40200, inr: '10000.00' });
  // A different admin rate changes only what is received, never the rupees paid.
  assert.deepEqual(quote({ tier: 'user' }, { ...at25, inr_per_usd: 50 }, '3'), { payCents: 300, creditCents: 600, inr: '300.00' });
  assert.deepEqual(quote({ tier: 'pro' }, { add_funds_map: '3', inr_per_usd: 25, pro_inr_per_usd: 20 }, '3'), { payCents: 300, creditCents: 1500, inr: '300.00' });
  assert.throws(() => quote({ tier: 'user' }, at25, '4'), /listed amounts/);
  assert.throws(() => quote({ tier: 'user' }, { add_funds_map: '', inr_per_usd: null }, '3'), /not set up/);
});

test('paying $3 with balance at 25 rupees per dollar asks for 300 rupees and adds $12 exactly once', async () => {
  const { as, gw } = await setup();
  const order = (await as.post('/api/me/payments', { amount: '3' }).expect(201)).body;
  assert.equal(order.inr, '300.00'); assert.equal(order.credit_cents, '1200'); assert.equal(order.status, 'pending');
  assert.equal(order.upi_id, 'shop@fam'); assert.match(order.qr_url, /^https:\/\/famgateway\.in\/api\/qr-image\.php\?order_id=fg_TEST1$/);
  assert.equal(JSON.parse(gw.calls[0].init.body).webhook_url, 'https://shop.example.test/api/webhooks/famgateway');
  assert.equal((await as.get(`/api/me/payments/${order.id}`).expect(200)).body.status, 'pending');
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '0');
  Object.assign(gw.orders.get('fg_TEST1'), { status: 'success', utr: '428712345678' });
  await new Promise(r => setTimeout(r, 3200));
  const paid = (await as.get(`/api/me/payments/${order.id}`).expect(200)).body;
  assert.equal(paid.status, 'paid'); assert.equal(paid.balance_cents, '1200');
  await as.get(`/api/me/payments/${order.id}`).expect(200);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '1200');
  const deposits = (await as.get('/api/me/deposits').expect(200)).body;
  assert.equal(deposits.total, 1); assert.equal(deposits.data[0].status, 'approved'); assert.equal(deposits.data[0].credited_cents, '1200');
});

test('a signed gateway callback credits once; bad signatures, wrong amounts and other users get nothing', async () => {
  const { api, agent, as } = await setup();
  const order = (await as.post('/api/me/payments', { amount: '1' }).expect(201)).body;
  const send = (body, key = KEY) => { const raw = JSON.stringify(body);
    return api.post('/api/webhooks/famgateway').set('Content-Type', 'application/json').set('X-FamGateway-Signature', createHmac('sha256', key).update(raw).digest('hex')).send(raw); };
  const event = { event: 'payment.success', order_id: 'fg_TEST1', amount: '100.00', payable_amount: '100.00', status: 'success', utr: '111122223333' };
  await send(event, 'wrong-key').expect(401);
  await api.post('/api/webhooks/famgateway').send(event).expect(401);
  assert.equal((await send({ ...event, payable_amount: '1.00', amount: '1.00' }).expect(200)).body.outcome, 'mismatch');
  // A callback that names no amount, or an unreadable one, credits nothing.
  const { payable_amount: _p, amount: _a, ...bare } = event;
  assert.equal((await send(bare).expect(200)).body.outcome, 'unverified');
  assert.equal((await send({ ...bare, amount: '' }).expect(200)).body.outcome, 'unverified');
  assert.equal((await send({ ...bare, amount: 'abc' }).expect(200)).body.outcome, 'unverified');
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '0');
  assert.equal((await send(event).expect(200)).body.outcome, 'paid');
  assert.equal((await send(event).expect(200)).body.outcome, 'already');
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '400');
  await createUser(agent, 'payer_two');
  const other = asUser(api, (await login(api, 'payer_two')).token);
  await other.get(`/api/me/payments/${order.id}`).expect(404);
  await other.post(`/api/me/payments/${order.id}/cancel`).expect(404);
  await other.post('/api/me/payments', { amount: '4' }).expect(400);
});

test('a cancelled order adds nothing unless the gateway later confirms the money arrived', async () => {
  const { as, gw } = await setup();
  const order = (await as.post('/api/me/payments', { amount: '5' }).expect(201)).body;
  assert.equal((await as.post(`/api/me/payments/${order.id}/cancel`).expect(200)).body.status, 'cancelled');
  assert.equal((await as.get(`/api/me/payments/${order.id}`).expect(200)).body.balance_cents, '0');
  Object.assign(gw.orders.get('fg_TEST1'), { status: 'success', utr: '999988887777' });
  await new Promise(r => setTimeout(r, 3200));
  assert.equal((await as.get(`/api/me/payments/${order.id}`).expect(200)).body.balance_cents, '2000');
});

test('without a gateway key or a rupee rate no order is opened', async () => {
  const h = await harness({ env: {} });
  await createUser(h.agent, 'payer_three');
  const as = asUser(h.api, (await login(h.api, 'payer_three')).token);
  await as.post('/api/me/payments', { amount: '3' }).expect(409);
  await write(h.agent, 'put', '/api/admin/settings', { inr_per_usd: 25 }).expect(200);
  await as.post('/api/me/payments', { amount: '3' }).expect(503);
});

nodeTest('a payment is credited only for a readable amount equal to the amount asked', () => {
  assert.equal(amountAgrees('100.00', '100.00'), true);
  assert.equal(amountAgrees(100, '100.00'), true);
  for (const amount of [undefined, null, '', ' ', 'abc', NaN, {}, [], true, '99.00', 1, 0]) assert.equal(amountAgrees(amount, '100.00'), false);
});

test('a payment made after the pay screen was closed is still added by the server\'s own round, exactly once', async () => {
  const { as, gw, pool } = await setup();
  const env = { FAMGATEWAY_API_KEY: KEY };
  const order = (await as.post('/api/me/payments', { amount: '3' }).expect(201)).body;
  // The user cancels after paying; nobody opens the pay screen again.
  await as.post(`/api/me/payments/${order.id}/cancel`).expect(200);
  Object.assign(gw.orders.get('fg_TEST1'), { status: 'success', utr: '428700000001' });
  assert.equal(await checkOpenPayments(pool, { fetcher: gw.fetcher, env }), 1);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '1200');
  await pool.query("UPDATE payment_orders SET checked_at=now()-interval '1 minute'");
  assert.equal(await checkOpenPayments(pool, { fetcher: gw.fetcher, env }), 0);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '1200');
});

test('a payment of another amount adds nothing and the admin is told once', async () => {
  const { as, gw, pool } = await setup();
  const env = { FAMGATEWAY_API_KEY: KEY };
  await as.post('/api/me/payments', { amount: '3' }).expect(201);
  Object.assign(gw.orders.get('fg_TEST1'), { status: 'success', utr: '428700000002', paid: 299 });
  for (let i = 0; i < 2; i += 1) {
    await pool.query("UPDATE payment_orders SET checked_at=now()-interval '1 minute'");
    assert.equal(await checkOpenPayments(pool, { fetcher: gw.fetcher, env }), 0);
  }
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '0');
  const told = (await pool.query("SELECT n.body FROM notices n JOIN user_notices c ON c.notice_id=n.id WHERE c.for_admin AND n.title='Payment needs a look'")).rows;
  assert.equal(told.length, 1); assert.match(told[0].body, /fg_TEST1: payer_one was asked to pay ₹300\.00, but the gateway reports ₹299/);
});

const pending = async agent => (await agent.get('/api/admin/deposits?status=pending&limit=100').expect(200)).body.data;
const wallet = async as => Number((await as.get('/api/me/overview').expect(200)).body.balance_cents);

test('one payment is added once, however its reference is written and whoever sends it', async () => {
  const { api, agent, as, pool } = await setup();
  await createUser(agent, 'payer_two');
  const other = asUser(api, (await login(api, 'payer_two')).token);
  const say = (who, reference) => who.post('/api/me/deposits', { amount: '5', method: 'upi', reference });
  // Sent many times at the same moment: one is taken.
  const sent = await Promise.all(['428712345678', 'UPI 428712345678', 'utr: 4287 1234 5678', '4287-1234-5678'].flatMap(r => [say(as, r), say(other, r)]));
  assert.equal(sent.filter(r => r.status === 201).length, 1);
  assert.equal(sent.filter(r => r.status === 409).length, 7);
  // The admin cannot add it again either.
  const { user_id: userId, id } = (await pending(agent))[0];
  const byHand = body => write(agent, 'post', '/api/admin/deposits', { userId, amount: '5', ...body });
  await byHand({ reference: '428712345678' }).expect(409);
  // Two waiting copies from before this check: only one can be approved, also at the same moment; the other can be rejected.
  await pool.query(`INSERT INTO deposits(id,user_id,amount_cents,reference,method) VALUES ('00000000-0000-4000-8000-000000000001',$1,500,'utr 428712345678','upi')`, [userId]);
  const copies = [id, '00000000-0000-4000-8000-000000000001'];
  const done = await Promise.all(copies.map(d => write(agent, 'post', `/api/admin/deposits/${d}/review`, { status: 'approved' })));
  assert.deepEqual(done.map(r => r.status).sort(), [200, 409]);
  assert.equal(await wallet(as) + await wallet(other), 500);
  await write(agent, 'post', `/api/admin/deposits/${copies[done.findIndex(r => r.status === 409)]}/review`, { status: 'rejected' }).expect(200);
});

test('a rejected reference can be sent again, so a typing mistake never costs the payer', async () => {
  const { agent, as } = await setup();
  const first = (await as.post('/api/me/deposits', { amount: '50', method: 'upi', reference: '428700000009' }).expect(201)).body;
  await write(agent, 'post', `/api/admin/deposits/${first.id}/review`, { status: 'rejected' }).expect(200);
  await as.post('/api/me/deposits', { amount: '5', method: 'upi', reference: '428700000009' }).expect(201);
});

test('a payment the admin added by hand is not added again by the gateway; only a missing part is', async () => {
  for (const [amount, expected] of [['12', 1200], ['5', 1200]]) {
    const { agent, as, gw } = await setup();
    const order = (await as.post('/api/me/payments', { amount: '3' }).expect(201)).body;
    const made = (await as.post('/api/me/deposits', { amount, method: 'upi', reference: '428711110000' }).expect(201)).body;
    await write(agent, 'post', `/api/admin/deposits/${made.id}/review`, { status: 'approved' }).expect(200);
    Object.assign(gw.orders.get(`fg_TEST1`), { status: 'success', utr: '428711110000' });
    await new Promise(r => setTimeout(r, 3200));
    assert.equal((await as.get(`/api/me/payments/${order.id}`).expect(200)).body.status, 'paid');
    assert.equal(await wallet(as), expected);
    // And a gateway payment cannot be claimed by hand afterwards, by its UTR or its order ID.
    await as.post('/api/me/deposits', { amount: '3', method: 'upi', reference: 'utr 4287 1111 0000' }).expect(409);
    if (amount === '5') await as.post('/api/me/deposits', { amount: '3', method: 'upi', reference: 'fg_TEST1' }).expect(409);
  }
});

test('another user naming the payer\'s UTR does not take the payer\'s balance', async () => {
  const { api, agent, as, gw } = await setup();
  await createUser(agent, 'payer_two');
  const other = asUser(api, (await login(api, 'payer_two')).token);
  const order = (await as.post('/api/me/payments', { amount: '3' }).expect(201)).body;
  const claim = (await other.post('/api/me/deposits', { amount: '3', method: 'upi', reference: 'UPI 428711112222' }).expect(201)).body;
  Object.assign(gw.orders.get('fg_TEST1'), { status: 'success', utr: '428711112222' });
  await new Promise(r => setTimeout(r, 3200));
  await as.get(`/api/me/payments/${order.id}`).expect(200);
  assert.equal(await wallet(as), 1200);
  await write(agent, 'post', `/api/admin/deposits/${claim.id}/review`, { status: 'approved' }).expect(409);
  assert.equal(await wallet(other), 0);
});
