import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { extendedExpiry, hostingPriceCents, botTokenSchema, splitHostingCharge } from '../src/routes/hosting.js';
import { cleanCreditCode, newCreditCode } from '../src/bot-credit.js';
import { createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const telegram = (ok = true) => { const seen = []; const f = async url => { seen.push(url); return { ok, json: async () => ok ? { ok: true, result: { is_bot: true, username: 'my_shop_bot' } } : { ok: false } }; }; f.seen = seen; return f; };
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  return { get: path => api.get(path).set('Authorization', `Bearer ${token}`), post: (path, body = {}) => api.post(path).set('Authorization', `Bearer ${token}`).send(body) };
};

plain('hosting price is the plan price plus the markup for the seller tier', () => {
  const settings = { hosting_markup_user: 1.5, hosting_markup_reseller: 0.25 };
  assert.equal(hostingPriceCents({ price_cents: '500' }, 'user', settings), 650);
  assert.equal(hostingPriceCents({ price_cents: '500' }, 'reseller', settings), 525);
  assert.equal(hostingPriceCents({ price_cents: '500' }, 'pro', { hosting_markup_user: null, hosting_markup_reseller: null }), 500);
});
plain('renewing adds days to the time left; an expired bot restarts from now', () => {
  const now = new Date('2026-12-14T00:00:00Z');
  assert.equal(extendedExpiry('2026-12-20T00:00:00Z', 3, now).toISOString(), '2026-12-23T00:00:00.000Z');
  assert.equal(extendedExpiry('2026-12-01T00:00:00Z', 15, now).toISOString(), '2026-12-29T00:00:00.000Z');
  assert.equal(extendedExpiry(null, 1, now).toISOString(), '2026-12-15T00:00:00.000Z');
});
plain('bot tokens must look like BotFather tokens', () => {
  assert.equal(botTokenSchema.safeParse(TOKEN).success, true);
  for (const bad of ['', 'abc', '123:short', 'ask_' + 'a'.repeat(64)]) assert.equal(botTokenSchema.safeParse(bad).success, false);
});

test('a seller buys a hosted bot from the wallet, renews it, and never sees the token back', async () => {
  const fetcher = telegram();
  const { api, agent } = await harness({ fetcher });
  await createUser(agent, 'host_one', { startingBalance: '10' });
  await createUser(agent, 'host_two', { startingBalance: '10' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '3 Days', days: 3, price: '4.00' }).expect(201)).body;
  const as = await signIn(api, 'host_one');
  const body = { planId: plan.id, name: 'My Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'first-buy-1' };
  await as.post('/api/me/hosting/bots', body).expect(403); // hosting is off until the admin opens it
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 1, hosting_markup_user: 1 }).expect(200);
  assert.equal((await as.get('/api/me/hosting').expect(200)).body.plans[0].price_cents, '500');
  const made = (await as.post('/api/me/hosting/bots', body).expect(201)).body;
  assert.equal(made.balance_cents, '500'); assert.equal(made.bot.bot_username, 'my_shop_bot'); assert.equal(made.bot.bot_token, undefined); assert.equal(String(made.bot.admin_telegram_id), '8200000001');
  await as.post('/api/me/hosting/bots', { ...body, adminId: 'abc', idempotencyKey: 'bad-admin-1' }).expect(400);
  // Same request again: no second charge.
  await as.post('/api/me/hosting/bots', body).expect(200);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '500');
  // At the limit, and the same bot cannot be hosted twice.
  await as.post('/api/me/hosting/bots', { ...body, token: TOKEN.replace('123456789', '987654321'), idempotencyKey: 'second-buy' }).expect(409);
  const other = await signIn(api, 'host_two');
  await other.post('/api/me/hosting/bots', { ...body, idempotencyKey: 'other-buy-1' }).expect(409);
  await other.post(`/api/me/hosting/bots/${made.bot.id}/renew`, { planId: plan.id, idempotencyKey: 'other-renew' }).expect(404);
  assert.equal((await other.get('/api/me/overview').expect(200)).body.balance_cents, '1000');
  const renewed = (await as.post(`/api/me/hosting/bots/${made.bot.id}/renew`, { planId: plan.id, idempotencyKey: 'renew-one-1' }).expect(200)).body;
  assert.equal(renewed.balance_cents, '0');
  assert.ok(Math.abs(new Date(renewed.bot.expires_at) - Date.now() - 6 * 86400000) < 60000);
  await as.post(`/api/me/hosting/bots/${made.bot.id}/renew`, { planId: plan.id, idempotencyKey: 'renew-two-1' }).expect(402);
  assert.equal((await as.post(`/api/me/hosting/bots/${made.bot.id}/running`, { running: false }).expect(200)).body.bot.running, false);
  const page = (await as.get('/api/me/hosting').expect(200)).body;
  assert.equal(page.payments.length, 2); assert.equal(page.bots.length, 1); assert.equal(JSON.stringify(page).includes(TOKEN), false);
  const admin = (await agent.get('/api/admin/hosted-bots').expect(200)).body;
  assert.equal(admin.total, 1); assert.equal(admin.data[0].username, 'host_one'); assert.equal(JSON.stringify(admin).includes(TOKEN), false);
});
test('a token Telegram refuses is not charged', async () => {
  const { api, agent } = await harness({ fetcher: telegram(false) });
  await createUser(agent, 'host_bad', { startingBalance: '10' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '2.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true }).expect(200);
  const as = await signIn(api, 'host_bad');
  await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'Bad', token: TOKEN, adminId: '8200000001', idempotencyKey: 'bad-token-1' }).expect(400);
  assert.equal((await as.get('/api/me/overview').expect(200)).body.balance_cents, '1000');
  assert.equal((await as.get('/api/me/hosting').expect(200)).body.bots.length, 0);
});

plain('a hosting price is paid from bot credit first, then the wallet', () => {
  assert.deepEqual(splitHostingCharge(500, 0, 500), { fromCredit: 0, fromWallet: 500 });
  assert.deepEqual(splitHostingCharge(500, 800, 0), { fromCredit: 500, fromWallet: 0 });
  assert.deepEqual(splitHostingCharge(500, 200, 300), { fromCredit: 200, fromWallet: 300 });
  assert.throws(() => splitHostingCharge(500, 200, 299), /Not enough balance/);
});
test('bot credit comes only from the admin and buys only bot hosting', async () => {
  const fetcher = telegram();
  const { api, agent, pool } = await harness({ fetcher });
  const user = await createUser(agent, 'credit_one', { startingBalance: '2' });
  const plan = (await write(agent, 'post', '/api/admin/hosting-plans', { label: '3 Days', days: 3, price: '4.00' }).expect(201)).body;
  await write(agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2 }).expect(200);
  const as = await signIn(api, 'credit_one');
  // A seller cannot give themselves bot credit.
  const mine = await as.post(`/api/admin/users/${user.id}/bot-credit`, { amount: '5', direction: 'credit', note: 'x', idempotencyKey: 'self-credit-1' });
  assert.ok([401, 403].includes(mine.status));
  const give = { amount: '5.00', direction: 'credit', note: 'Bot credit from admin', idempotencyKey: 'give-credit-1' };
  await write(agent, 'post', `/api/admin/users/${user.id}/bot-credit`, give).expect(200);
  await write(agent, 'post', `/api/admin/users/${user.id}/bot-credit`, give).expect(200);   // same press again: not added twice
  const seen = (await agent.get(`/api/admin/users/${user.id}`).expect(200)).body;
  assert.equal(String(seen.bot_credit_cents), '500'); assert.equal(String(seen.balance_cents), '200');   // the wallet is untouched
  assert.equal((await as.get('/api/me/hosting').expect(200)).body.bot_credit_cents, '500');
  // $4 plan: all from bot credit, the wallet stays.
  const made = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'Credit Shop', token: TOKEN, adminId: '8200000001', idempotencyKey: 'credit-buy-1' }).expect(201)).body;
  assert.equal(made.bot_credit_cents, '100'); assert.equal(made.balance_cents, '200');
  // Renewal: $1 of credit left, the other $3 would come from the wallet, which has only $2.
  await as.post(`/api/me/hosting/bots/${made.bot.id}/renew`, { planId: plan.id, idempotencyKey: 'credit-renew-1' }).expect(402);
  await write(agent, 'post', `/api/admin/users/${user.id}/balance`, { amount: '1.00', direction: 'credit', note: 'top up', idempotencyKey: 'wallet-top-1' }).expect(200);
  const renewed = (await as.post(`/api/me/hosting/bots/${made.bot.id}/renew`, { planId: plan.id, idempotencyKey: 'credit-renew-2' }).expect(200)).body;
  assert.equal(renewed.bot_credit_cents, '0'); assert.equal(renewed.balance_cents, '0');
  const pays = (await as.get('/api/me/hosting').expect(200)).body.payments;
  assert.deepEqual(pays.map(p => [String(p.price_cents), String(p.credit_cents)]).sort(), [['400', '100'], ['400', '400']]);
  // The admin can take credit back, never below zero.
  await write(agent, 'post', `/api/admin/users/${user.id}/bot-credit`, { amount: '1', direction: 'debit', note: 'take', idempotencyKey: 'take-credit-1' }).expect(409);
  const history = (await agent.get(`/api/admin/users/${user.id}/bot-credit`).expect(200)).body;
  assert.equal(history.total, 3);
  assert.equal(Number((await pool.query('SELECT bot_credit_cents FROM users WHERE id=$1', [user.id])).rows[0].bot_credit_cents), 0);
});

plain('a bot credit code is easy to type and read back the same', () => {
  assert.match(newCreditCode(), /^BOT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.notEqual(newCreditCode(), newCreditCode());
  assert.equal(cleanCreditCode('  bot-abcd-efgh-jkmn '), 'BOT-ABCD-EFGH-JKMN');
});
test('the admin makes a bot credit code; a seller redeems it once into bot credit, not the wallet', async () => {
  const { api, agent } = await harness({ fetcher: telegram() });
  const one = await createUser(agent, 'redeem_one', { startingBalance: '2' });
  await createUser(agent, 'redeem_two');
  const as = await signIn(api, 'redeem_one'), other = await signIn(api, 'redeem_two');
  // Only the admin makes codes.
  assert.ok([401, 403].includes((await as.post('/api/admin/bot-credit-codes', { amount: '5' })).status));
  await write(agent, 'post', '/api/admin/bot-credit-codes', { amount: '0' }).expect(400);
  const [code, spare] = (await write(agent, 'post', '/api/admin/bot-credit-codes', { amount: '7.50', count: 2 }).expect(201)).body.data;
  assert.equal(String(code.amount_cents), '750'); assert.notEqual(code.code, spare.code);
  await as.post('/api/me/hosting/redeem', { code: 'BOT-AAAA-AAAA-AAAA' }).expect(400);
  const got = (await as.post('/api/me/hosting/redeem', { code: ` ${code.code.toLowerCase()} ` }).expect(200)).body;
  assert.deepEqual(got, { added_cents: '750', bot_credit_cents: '750' });
  // Used once: not again by the same seller, not by another.
  await as.post('/api/me/hosting/redeem', { code: code.code }).expect(400);
  await other.post('/api/me/hosting/redeem', { code: code.code }).expect(400);
  const seen = (await agent.get(`/api/admin/users/${one.id}`).expect(200)).body;
  assert.equal(String(seen.bot_credit_cents), '750'); assert.equal(String(seen.balance_cents), '200');
  const list = (await agent.get('/api/admin/bot-credit-codes').expect(200)).body.data;
  assert.equal(list.find(c => c.id === code.id).redeemed_by, 'redeem_one'); assert.equal(list.find(c => c.id === spare.id).redeemed_by, null);
  // A used code stays as a record; an unused one can be deleted and then no longer works.
  await write(agent, 'delete', `/api/admin/bot-credit-codes/${code.id}`).expect(409);
  await write(agent, 'delete', `/api/admin/bot-credit-codes/${spare.id}`).expect(204);
  await other.post('/api/me/hosting/redeem', { code: spare.code }).expect(400);
  // Giving by hand still works next to codes.
  await write(agent, 'post', `/api/admin/users/${one.id}/bot-credit`, { amount: '1', direction: 'credit', note: 'by hand', idempotencyKey: 'hand-credit-1' }).expect(200);
  assert.equal((await as.get('/api/me/hosting').expect(200)).body.bot_credit_cents, '850');
});
