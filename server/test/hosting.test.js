import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { extendedExpiry, hostingPriceCents, botTokenSchema } from '../src/routes/hosting.js';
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
