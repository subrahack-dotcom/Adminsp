// Pending orders (owner's rules, 2026-12-21): the supplier gets 60 seconds, the main admin sees who/where/why on a waiting order,
// the buyer is notified (bell + push) when the admin settles it, and a hosted bot's admin is alerted when an order is left waiting.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pendingReason, placeOrder, settledNotice } from '../src/orders.js';
import { saveUpstream, UPSTREAM_TIMEOUT_MS } from '../src/upstream.js';
import { ALERT_KINDS, alertText, savedAlerts } from '../src/bot/alerts.js';
import { purchaseMessage } from '../src/bot/screens.js';
import { harness, closeAll, createProduct, createUser, REAL, write } from './helper.js';

after(closeAll);
async function setup() {
  const h = await harness();
  const user = await createUser(h.agent, 'order_user', { startingBalance: '10' });
  const product = await createProduct(h.agent, { price: '2.50' });
  await h.pool.query("UPDATE products SET source='upstream' WHERE id=$1", [product.id]);
  await h.pool.query('UPDATE product_plans SET source_plan_id=$2 WHERE id=$1', [product.plans[0].id, '62']);
  await saveUpstream(h.pool, { url: 'https://provider.example/api/v1', token: 'test-provider-key' });
  const notices = async () => (await h.pool.query('SELECT n.title,n.body,c.pushed_at FROM user_notices c JOIN notices n ON n.id=c.notice_id WHERE c.user_id=$1 ORDER BY c.id', [user.id])).rows;
  return { ...h, user, product, notices, req: { user: { id: user.id }, portal: true }, body: { planId: product.plans[0].id, idempotency_key: 'order-1001' } };
}
const timeout = async () => { throw new Error('Timeout'); };

test('the supplier is given 60 seconds before an order is left waiting', async () => {
  assert.equal(UPSTREAM_TIMEOUT_MS, 60000);
  let signal;
  await placeOrderLike(async (url, options) => { signal = options.signal; throw new Error('stop'); });
  assert.ok(signal instanceof AbortSignal);
});
// upstreamCall alone, without a database: only the options it passes to fetch are looked at.
async function placeOrderLike(fetcher) {
  const { upstreamCall } = await import('../src/upstream.js');
  await upstreamCall({ url: 'https://provider.example/api/v1', token: 't' }, 'GET', '/balance', null, fetcher).catch(() => {});
}

test('the pending alert names the buyer, the product, what was paid and why it waits', () => {
  assert.deepEqual(ALERT_KINDS.find(k => k.id === 'pending'), { id: 'pending', label: 'Order pending (awaiting key / delayed)' });
  assert.equal(savedAlerts({}).events.pending, true);   // on until the owner switches it off, like every other kind
  const text = alertText('pending', { tg_user_id: 5400113187, username: 'ravi', name: 'Ravi' },
    { item: 'Demon X — 1 day', price_paise: 2300, paid_by: 'upi', id: '4d5c5a39-1c90-d9d5-aaaa-000000000000', reason: 'Parent shop timeout / awaiting key delivery' }, new Date('2026-12-15T11:54:53Z'));
  assert.equal(text, ['⏳ ORDER PENDING ALERT', '━━━━━━━━━━━━━━━━━━━━', '👤 User Id: 5400113187', '👤 User Name: @ravi', '👤 Name: Ravi', '📦 Product: DEMON X', '⏱ Validity: 1 day', '💰 Paid: ₹23.00',
    '🚫 Paid by: UPI', '🆔 Order ID: ORD-4D5C5A391C90D9D5', '⚠️ Pending Reason: Parent shop timeout / awaiting key delivery', '🕒 15-Dec-2026 05:24:53 PM IST', '━━━━━━━━━━━━━━━━━━━━'].join('\n'));
  assert.match(alertText('pending', {}, { item: 'A — B', id: 'x' }), /Pending Reason: Supplier delayed \/ manual review required/);
});

test('a bot customer whose order waits is told the payment arrived and the money is safe', () => {
  const said = purchaseMessage({ state: 'pending', purchase: { id: 'p-1', item: 'Demon X — 1 day', price_paise: 2300, guild_id: '' } }, {}).text;
  assert.match(said, /ORDER PROCESSING \/ PENDING/);
  assert.match(said, /Your payment has been received, but the supplier is taking longer than usual to generate your key\. Our team has been alerted and your key will be delivered shortly\. Your funds are 100% safe\./);
});

test('why an order waits is put in the admin\'s words', () => {
  const at = new Date().toISOString();
  assert.match(pendingReason({ status: 'pending', upstream_state: 'uncertain', created_at: at }), /timeout or unclear answer/);
  // Owner's rule (2026-12-26): with the real answer kept, the main admin reads that instead of a general "timeout".
  assert.equal(pendingReason({ status: 'pending', upstream_state: 'uncertain', supplier_message: 'Invalid product', supplier_reply: 'HTTP 400 after 0.4s: {"ok":false,"error":"Invalid product"}', created_at: at }),
    'The supplier gave no key. What came back: HTTP 400 after 0.4s: {"ok":false,"error":"Invalid product"} · Check the supplier account before settling.');
  assert.match(pendingReason({ status: 'pending', upstream_state: 'running', guild_id: '1', upstream_launch_id: '12', created_at: at }), /Glory launch awaiting confirmation \(supplier state: running\)/);
  assert.match(pendingReason({ status: 'pending', upstream_state: 'delivered', created_at: at }), /saved key/);
  assert.match(pendingReason({ status: 'pending', upstream_state: '', created_at: '2026-01-01T00:00:00Z' }), /Awaiting manual key assignment/);
  assert.equal(pendingReason({ status: 'completed', upstream_state: 'uncertain', created_at: at }), '');
});

test('the admin sees who placed a waiting order, where it came from and why it waits', { skip: !REAL }, async () => {
  const h = await setup();
  const result = await placeOrder(h.pool, h.req, h.body, timeout);
  assert.equal(result.status, 'pending');
  const [row] = (await h.agent.get('/api/admin/orders?status=pending').expect(200)).body.data;
  assert.equal(row.id, result.order_id); assert.equal(row.buyer_username, 'order_user'); assert.equal(row.parent_reseller_username, null);
  assert.equal(row.source, 'dashboard'); assert.equal(row.bot_username, null);
  assert.match(row.pending_reason, /^The supplier gave no key\. What came back: No reply: /);
  // An order placed for a hosted bot's customer is recognised by its 'bot-<purchase id>' key and shows that bot.
  const botId = '11111111-1111-4111-8111-111111111111', purchaseId = '22222222-2222-4222-8222-222222222222';
  await h.pool.query("INSERT INTO hosted_bots(id,user_id,name,bot_username,bot_token,admin_telegram_id,expires_at) VALUES ($1,$2,'Demo bot','demo_shop_bot','123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','5400113187',now()+interval '30 days')", [botId, h.user.id]);
  await h.pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name) VALUES ($1,777000111,'Ravi')", [botId]);
  await h.pool.query("INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise) VALUES ($1,$2,777000111,$3,'Key — 1 day',2300)", [purchaseId, botId, h.product.plans[0].id]);
  await placeOrder(h.pool, { user: { id: h.user.id } }, { planId: h.product.plans[0].id, idempotency_key: `bot-${purchaseId}` }, timeout);
  const rows = (await h.agent.get('/api/admin/orders?status=pending').expect(200)).body.data;
  const bot = rows.find(r => r.source === 'bot');
  assert.equal(bot.bot_username, 'demo_shop_bot'); assert.equal(bot.bot_name, 'Demo bot'); assert.equal(bot.bot_customer_id, '777000111');
  assert.equal(rows.length, 2);   // the join never doubles an order
  // The buyer's own list says how many of their orders still wait.
  const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'order_user', password: 'seller-pass' }).expect(200)).body.token;
  const mineOrders = (await h.api.get('/api/me/orders?limit=5').set('Authorization', `Bearer ${token}`).expect(200)).body;
  assert.equal(mineOrders.pending, 2); assert.equal(mineOrders.limit, 5);
});

test('the buyer is notified once when the admin delivers the key of a waiting order', { skip: !REAL }, async () => {
  const h = await setup();
  const result = await placeOrder(h.pool, h.req, h.body, timeout);
  assert.equal((await h.notices()).length, 0);   // an order left waiting writes nothing by itself
  const path = `/api/admin/orders/${result.order_id}/review`;
  await write(h.agent, 'post', path, { action: 'pending', note: 'Still checking' }).expect(200);
  assert.equal((await h.notices()).length, 0);
  await write(h.agent, 'post', path, { action: 'complete', key: 'LATE-KEY-1', note: 'Verified' }).expect(200);
  const [notice, ...more] = await h.notices();
  assert.equal(more.length, 0);
  assert.equal(notice.title, `Key Delivered — ${h.product.name}`);
  assert.equal(notice.body, `Your pending order for ${h.product.name} (${h.product.plans[0].label}) is complete! Key: LATE-KEY-1`);
  await write(h.agent, 'post', path, { action: 'complete', key: 'LATE-KEY-1', note: 'Again' }).expect(409);
  assert.equal((await h.notices()).length, 1);
  // The buyer reads it under their own bell.
  const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username: 'order_user', password: 'seller-pass' }).expect(200)).body.token;
  const bell = (await h.api.get('/api/me/notifications').set('Authorization', `Bearer ${token}`).expect(200)).body;
  assert.equal(bell.unread, 1); assert.match(bell.data[0].body, /LATE-KEY-1/);
});

test('the buyer is notified of a manual refund with the amount returned, and the money moves once', { skip: !REAL }, async () => {
  const h = await setup();
  const result = await placeOrder(h.pool, h.req, h.body, timeout);
  await write(h.agent, 'post', `/api/admin/orders/${result.order_id}/review`, { action: 'refund', note: 'Not delivered' }).expect(200);
  const [notice, ...more] = await h.notices();
  assert.equal(more.length, 0);
  assert.equal(notice.title, `Order Refunded — ${h.product.name}`);
  assert.equal(notice.body, `Your pending order for ${h.product.name} (${h.product.plans[0].label}) was refunded. $2.50 has been returned to your wallet.`);
  assert.equal(Number((await h.pool.query('SELECT balance_cents FROM users WHERE id=$1', [h.user.id])).rows[0].balance_cents), 1000);
});

test('an order the supplier answers at once is not announced: the buyer already has the key', { skip: !REAL }, async () => {
  const h = await setup();
  const result = await placeOrder(h.pool, h.req, h.body, async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { keys: ['FAST-KEY'] } }) }));
  assert.equal(result.status, 'completed');
  assert.equal((await h.notices()).length, 0);
});

test('the text of the settlement notification', () => {
  assert.deepEqual(settledNotice({ status: 'completed', product_name: 'Demon X', plan_label: '1 Day', delivery: { key: 'K-1' } }), { title: 'Key Delivered — Demon X', body: 'Your pending order for Demon X (1 Day) is complete! Key: K-1' });
  assert.deepEqual(settledNotice({ status: 'refunded', product_name: 'Demon X', plan_label: '1 Day', price_cents: '750', delivery: {} }), { title: 'Order Refunded — Demon X', body: 'Your pending order for Demon X (1 Day) was refunded. $7.50 has been returned to your wallet.' });
});

test('a hosted bot\'s admin is alerted once, with the reason, when a customer\'s order is left waiting', { skip: !REAL }, async () => {
  const { fulfilPurchase } = await import('../src/bot/purchases.js');
  const h = await setup();
  const botId = '33333333-3333-4333-8333-333333333333', purchaseId = '44444444-4444-4444-8444-444444444444';
  await h.pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_username,bot_token,admin_telegram_id,expires_at,alerts_allowed,alerts)
    VALUES ($1,$2,'Demo bot','demo_shop_bot','123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','5400113187',now()+interval '30 days',true,$3)`,
    [botId, h.user.id, JSON.stringify({ on: true, token: '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', send_admin: true })]);
  await h.pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,username) VALUES ($1,777000111,'Ravi','ravi_k')", [botId]);
  const purchase = (await h.pool.query("INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise) VALUES ($1,$2,777000111,$3,'Key — 1 day',2300) RETURNING *", [purchaseId, botId, h.product.plans[0].id])).rows[0];
  const bot = (await h.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [botId])).rows[0];
  const outcome = await fulfilPurchase(h.pool, timeout, bot, purchase);
  assert.equal(outcome.state, 'pending');
  const alerts = async () => (await h.pool.query("SELECT body FROM bot_admin_alerts WHERE bot_id=$1 AND kind='pending'", [botId])).rows;
  const [alert, ...more] = await alerts();
  assert.equal(more.length, 0);
  assert.match(alert.body, /^⏳ ORDER PENDING ALERT\n[\s\S]*User Id: 777000111\n👤 User Name: @ravi_k\n👤 Name: Ravi\n📦 Product: KEY\n⏱ Validity: 1 day\n💰 Paid: ₹23\.00\n🚫 Paid by: Wallet\n🆔 Order ID: ORD-4444444444444444\n⚠️ Pending Reason: Parent shop timeout \/ awaiting key delivery\n/);
  // The customer's money is still held and nothing was refunded or bought twice.
  assert.equal((await h.pool.query('SELECT status FROM bot_purchases WHERE id=$1', [purchaseId])).rows[0].status, 'pending');
  await fulfilPurchase(h.pool, timeout, bot, purchase);
  assert.equal((await alerts()).length, 1);
  assert.equal(Number((await h.pool.query('SELECT count(*) AS n FROM purchase_orders')).rows[0].n), 1);
});

test('a bot customer gets the money back when the key service is temporarily unavailable; only the bot owner reads the exact answer', { skip: !REAL }, async () => {
  const { fulfilPurchase } = await import('../src/bot/purchases.js');
  const h = await setup();
  const DOWN = 'Key service is temporarily unavailable. Please try again in a few minutes.';
  const botId = '55555555-5555-4555-8555-555555555555', purchaseId = '66666666-6666-4666-8666-666666666666';
  await h.pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_username,bot_token,admin_telegram_id,expires_at,alerts_allowed,alerts)
    VALUES ($1,$2,'Demo bot','demo_shop_bot','123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','5400113187',now()+interval '30 days',true,$3)`,
    [botId, h.user.id, JSON.stringify({ on: true, token: '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', send_admin: true })]);
  await h.pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,username,wallet_paise) VALUES ($1,777000111,'Ravi','ravi_k',0)", [botId]);
  const purchase = (await h.pool.query("INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise) VALUES ($1,$2,777000111,$3,'Key — 1 day',2300) RETURNING *", [purchaseId, botId, h.product.plans[0].id])).rows[0];
  const bot = (await h.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [botId])).rows[0];
  const outcome = await fulfilPurchase(h.pool, async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: { message: DOWN } }) }), bot, purchase);
  assert.equal(outcome.state, 'refunded'); assert.equal(outcome.wallet, 2300);
  // The owner's shop wallet got its money back too.
  assert.equal(Number((await h.pool.query('SELECT balance_cents FROM users WHERE id=$1', [h.user.id])).rows[0].balance_cents), 1000);
  // The bot owner's log and alert carry the exact answer...
  assert.ok((await h.pool.query('SELECT line FROM bot_events WHERE bot_id=$1', [botId])).rows.some(r => r.line.includes(DOWN)));
  assert.ok((await h.pool.query("SELECT body FROM bot_admin_alerts WHERE bot_id=$1 AND kind='refund'", [botId])).rows[0].body.includes('Key service is temporarily unavailable'));
  // ...and the customer's message is the usual one.
  const told = purchaseMessage(outcome, {}).text;
  assert.doesNotMatch(told, /Key service/); assert.match(told, /Your ₹23 has been returned to your wallet\./);
});
