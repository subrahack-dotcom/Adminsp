import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { customerPricePaise } from '../src/bot/screens.js';
import { parseAmountPaise } from '../src/bot/deposits.js';
import { parseChangePaise } from '../src/bot/admin.js';
import { couponPricePaise } from '../src/bot/purchases.js';
import { settleOrder } from '../src/orders.js';
import { publicUrl } from '../src/bot/runtime.js';
import { commissionPaise, parseOdds, payReferral, pickPrize, resellerFeePaise } from '../src/bot/rewards.js';
import { stripStyles } from '../src/bot/telegram.js';
import { createProduct, createUser, closeAll, harness, mapUpstream, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const BASE = 'https://shop-server.example.test';
// A stand-in for Telegram that records every call (method + body) and never sees the network.
function telegram() {
  const calls = [];
  // Stands in for the bot owner's PanelPay account: remembers orders and reports the status the test sets.
  const gateway = { key: '', orders: new Map(), created: [], busy: new Set(), checks: 0, pages: 0, pageUpi: false };
  const f = async (url, init) => {
    if (String(url).startsWith('https://panlpe-production.up.railway.app/api/checkout/')) {
      const id = String(url).split('/').pop(); gateway.pages += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, data: gateway.pageUpi ? { id, upi_link: `upi://pay?pa=owner@fam&tr=${id}` } : { id } }) };
    }
    if (String(url).startsWith('https://panlpe-production.up.railway.app/')) {
      if (init.headers.Authorization !== `Bearer ${gateway.key}`) return { ok: false, status: 401, json: async () => ({ code: 'invalid_api_key' }) };
      if (init.method === 'POST' && gateway.reply) return gateway.reply;
      if (init.method === 'POST') {
        const sent = JSON.parse(init.body); const id = `ord_T${gateway.orders.size + 1}`;
        if (gateway.busy.has(sent.amount)) return { ok: false, status: 409, json: async () => ({ code: 'amount_busy', message: 'Another unpaid order for this exact amount is already open.' }) };
        gateway.orders.set(id, { order_id: id, status: 'pending', amount: sent.amount, order_reference: sent.order_reference, payment_url: `https://pay.example.test/${id}`,
          ...(gateway.noUpi ? {} : { upi_link: `upi://pay?pa=owner@fam&pn=Owner&am=${sent.amount}&tr=${id}` }) });
        gateway.created.push(sent);
        return { ok: true, status: 201, json: async () => gateway.orders.get(id) };
      }
      gateway.checks += 1;
      return { ok: true, status: 200, json: async () => gateway.orders.get(String(url).split('/').pop()) };
    }
    if (String(url).startsWith('https://provider.example/') && f.provider) return f.provider(String(url), init);   // stands in for the real shop's API
    const method = String(url).split('/').pop();
    calls.push({ method, token: String(url).split('/bot')[1].split('/')[0], body: init?.body instanceof FormData ? Object.fromEntries([...init.body].map(([k, v]) => [k, k === 'reply_markup' ? JSON.parse(v) : v])) : init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' } : true }) };
  };
  f.calls = calls; f.of = method => calls.filter(c => c.method === method); f.gateway = gateway;
  return f;
}
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body), del: path => auth(api.delete(path)) };
};
async function hostedBot(name = 'Raj Keys') {
  const fetcher = telegram();
  const h = await harness({ fetcher, env: { PUBLIC_URL: BASE, SPIN_DELAY_MS: '0' } });
  await createUser(h.agent, 'bot_owner', { startingBalance: '10' });
  const product = await createProduct(h.agent, { price: '2.00', name: 'Windows Key' });
  const plan = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(h.api, 'bot_owner');
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name, token: TOKEN, adminId: '8200000001', idempotencyKey: 'run-buy-01' }).expect(201)).body.bot;
  // Load products needs an API key; these bots use this shop's own.
  await as.post(`/api/me/hosting/bots/${bot.id}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  const secret = fetcher.of('setWebhook')[0].body.secret_token;
  let n = 0;
  const update = (payload, key = secret) => h.api.post(`/api/telegram/${bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', key).send({ update_id: ++n, ...payload });
  const from = { id: 555000111, first_name: 'Asha', username: 'asha_k' };
  const text = t => ({ message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: t } });
  const press = data => ({ callback_query: { id: 'cb1', from, data, message: { message_id: 7, chat: { id: from.id, type: 'private' } } } });
  return { ...h, fetcher, as, bot, product, secret, update, text, press, from };
}

plain('a customer pays their own price, else the reseller price, else the normal price; unpriced plans are not sold', () => {
  const set = { price_paise: '10000', reseller_price_paise: '8000' };
  assert.equal(customerPricePaise(set, { is_reseller: false }, undefined), 10000);
  assert.equal(customerPricePaise(set, { is_reseller: true }, undefined), 8000);
  assert.equal(customerPricePaise({ ...set, reseller_price_paise: '0' }, { is_reseller: true }, undefined), 10000);
  assert.equal(customerPricePaise(set, { is_reseller: true }, '6500'), 6500);
  assert.equal(customerPricePaise({ price_paise: '0', reseller_price_paise: '8000' }, { is_reseller: true }, '6500'), 0);
  assert.equal(customerPricePaise(undefined, {}, undefined), 0);
});
plain('the public address comes from PUBLIC_URL or Railway, and must be https', () => {
  assert.equal(publicUrl({ PUBLIC_URL: 'https://a.example/' }), 'https://a.example');
  assert.equal(publicUrl({ RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }), 'https://x.up.railway.app');
  assert.equal(publicUrl({ PUBLIC_URL: 'http://a.example' }), '');
  assert.equal(publicUrl({}), '');
});
plain('button colours are removed for Telegram versions that reject them', () => {
  const out = stripStyles({ reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'a', style: 'success', icon_custom_emoji_id: '5' }]] } });
  assert.deepEqual(out.reply_markup.inline_keyboard, [[{ text: 'A', callback_data: 'a' }]]);
  assert.equal(stripStyles({ text: 'x' }), null);
});

test('buying a bot puts it online under its own name, and only Telegram with that bot\'s secret can reach it', async () => {
  const t = await hostedBot('Raj Keys');
  // Online at once: its own webhook address registered with its own token, shown as running, token never returned.
  const hook = t.fetcher.of('setWebhook')[0];
  assert.equal(hook.token, TOKEN); assert.equal(hook.body.url, `${BASE}/api/telegram/${t.bot.id}`); assert.ok(hook.body.secret_token.length >= 32);
  assert.equal(t.bot.running, true); assert.equal(t.bot.bot_token, undefined); assert.equal(t.bot.webhook_secret, undefined);
  const listed = (await t.as.get('/api/me/hosting').expect(200)).body.bots[0];
  assert.equal(listed.running, true); assert.equal(listed.webhook_secret, undefined);
  // A stranger cannot post updates.
  await t.update(t.text('/start'), 'wrong-secret').expect(401);
  await t.api.post(`/api/telegram/${t.bot.id}`).send({ update_id: 99 }).expect(401);
  assert.equal(t.fetcher.of('sendMessage').length, 0);
  // /start shows the demo menu with this bot's own name and remembers the customer.
  await t.update(t.text('/start')).expect(200);
  const menu = t.fetcher.of('sendMessage')[0];
  assert.equal(menu.token, TOKEN); assert.equal(menu.body.chat_id, t.from.id);
  assert.match(menu.body.text, /RAJ KEYS/); assert.match(menu.body.text, /Hello, Asha!/);
  assert.deepEqual(menu.body.reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['Shop Now'], ['My Profile', 'Add Balance'], ['All Orders', 'Referral'],
    ['Lucky Spin', 'How To Buy'], ['Top Buyers'], ['Services'], ['Unlock Reseller', 'Support']]);
  const users = (await t.as.get(`/api/me/hosting/bots/${t.bot.id}/ctl/users`).expect(200)).body.users;
  assert.equal(users.length, 1); assert.equal(users[0].user_id, String(t.from.id)); assert.equal(users[0].name, 'Asha');
  // The same update delivered twice is handled once.
  const before = t.fetcher.of('sendMessage').length;
  await t.api.post(`/api/telegram/${t.bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', t.secret).send({ update_id: 2, ...t.text('/start') }).expect(200);   // update 1 was the refused one above
  assert.equal(t.fetcher.of('sendMessage').length, before);
});

test('the shop shows only plans the seller priced, at this customer\'s price; banned customers are blocked', async () => {
  const t = await hostedBot();
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('shop')).expect(200);
  let screen = t.fetcher.of('editMessageText').at(-1).body;
  assert.match(screen.text, /No products here yet/);   // nothing priced yet
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${t.product.plans[0].id}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.press('shop')).expect(200);
  screen = t.fetcher.of('editMessageText').at(-1).body;
  assert.deepEqual(screen.reply_markup.inline_keyboard[0].map(b => [b.text, b.callback_data]), [['WINDOWS KEY', `prod:${t.product.id}`]]);
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  screen = t.fetcher.of('editMessageText').at(-1).body;
  assert.match(screen.text, /Price: ₹120\.00/); assert.equal(screen.reply_markup.inline_keyboard[0][0].text, '1 Day — ₹120.00');
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/users/${t.from.id}/flags`, { is_reseller: true }).expect(200);
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /Price: ₹100\.00/);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/users/${t.from.id}/flags`, { is_banned: true }).expect(200);
  await t.update(t.text('/start')).expect(200);
  assert.match(t.fetcher.of('sendMessage').at(-1).body.text, /blocked/);
});

test('with the Bot maintenance switch on, customers only get the maintenance message; the bot\'s own admin still gets in', async () => {
  const t = await hostedBot();
  const settings = `/api/me/hosting/bots/${t.bot.id}/ctl/settings`;
  const toChat = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id).at(-1)?.body;
  await t.as.post(settings, { values: { bot_maintenance: '1' } }).expect(200);
  // A customer: every message and every button gives the maintenance notice and nothing else.
  await t.update(t.text('/start')).expect(200);
  assert.match(toChat(t.from.id).text, /UNDER MAINTENANCE/); assert.equal(toChat(t.from.id).reply_markup, undefined);
  const sent = t.fetcher.of('sendMessage').length;
  await t.update(t.press('shop')).expect(200);
  assert.equal(t.fetcher.of('editMessageText').length, 0);   // the shop screen never opened
  assert.equal(t.fetcher.of('sendMessage').length, sent + 1); assert.match(toChat(t.from.id).text, /UNDER MAINTENANCE/);
  // The bot's own admin is not locked out.
  const admin = { id: 8200000001, first_name: 'Owner' };
  await t.update({ message: { message_id: 1, chat: { id: admin.id, type: 'private' }, from: admin, text: '/start' } }).expect(200);
  assert.match(toChat(admin.id).text, /Hello, Owner!/);
  // Switched off again: the customer gets the menu back.
  await t.as.post(settings, { values: { bot_maintenance: '0' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  assert.match(toChat(t.from.id).text, /Hello, Asha!/);
});

test('a product disabled in the main shop shows as a maintenance button even when the seller never priced it', async () => {
  const t = await hostedBot();
  await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [t.product.id]);
  await t.pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [t.product.id]);
  await t.pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1', [t.bot.id]);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('shop')).expect(200);
  const markup = JSON.stringify(t.fetcher.of('editMessageText').at(-1).body.reply_markup);
  assert.equal(markup.includes(`pm:${t.product.id}`), true);
  assert.equal(markup.includes('maintenance'), true);
});

test('a product switched off in the main shop shows as under maintenance in the bot and cannot be bought', async () => {
  const t = await hostedBot();
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/products/load`).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1', [t.bot.id]);
  const last = () => t.fetcher.of('editMessageText').at(-1).body;
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  assert.match(last().text, /Stock: In Stock/); assert.match(last().text, /Price: ₹50\.00/);   // loaded at the seller's shop price: $2.00 x ₹25
  await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [t.product.id]);
  await t.pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [t.product.id]);
  await t.update(t.press('shop')).expect(200);
  assert.equal(JSON.stringify(last().reply_markup).includes(`pm:${t.product.id}`), true);   // still listed, as a maintenance button
  assert.equal(JSON.stringify(last().reply_markup).includes(`prod:${t.product.id}`), false);
  const edits = t.fetcher.of('editMessageText').length;
  await t.update(t.press(`pm:${t.product.id}`)).expect(200);   // only a popup; the product never opens
  assert.equal(t.fetcher.of('editMessageText').length, edits);
  assert.equal(t.fetcher.of('answerCallbackQuery').at(-1).body.show_alert, true);
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);   // an old product button falls back to the list
  assert.equal(JSON.stringify(last().reply_markup).includes(`plan:${planId}`), false);
  await t.update(t.press(`plan:${planId}`)).expect(200);
  assert.match(last().text, /UNDER MAINTENANCE/);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.equal(JSON.stringify(last().reply_markup).includes('buy:'), false);
  const user = (await t.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1', [t.bot.id])).rows[0];
  assert.equal(Number(user.wallet_paise), 50000);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
});

test('a bot goes offline when its plan ends, when switched off, and when deleted; a broadcast reaches its customers once', async () => {
  const t = await hostedBot();
  await t.update(t.text('/start')).expect(200);
  // Broadcast from the website is delivered by the bot and finishes.
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/broadcast`, { text: 'Sale today' }).expect(201);
  await t.app.locals.botRuntime.sweep();
  const sale = t.fetcher.of('sendMessage').filter(c => c.body.text === 'Sale today');
  assert.equal(sale.length, 1); assert.equal(sale[0].body.chat_id, t.from.id);
  assert.deepEqual((await t.as.get(`/api/me/hosting/bots/${t.bot.id}/broadcast`).expect(200)).body, { state: 'done', total: 1, sent: 1, failed: 0, blocked: 0 });
  await t.app.locals.botRuntime.sweep();
  assert.equal(t.fetcher.of('sendMessage').filter(c => c.body.text === 'Sale today').length, 1);
  // Switched off by the owner, then on again.
  assert.equal((await t.as.post(`/api/me/hosting/bots/${t.bot.id}/running`, { running: false }).expect(200)).body.bot.running, false);
  assert.equal(t.fetcher.of('deleteWebhook').length, 1);
  const quiet = t.fetcher.of('sendMessage').length;
  await t.update(t.text('/start')).expect(200);
  assert.equal(t.fetcher.of('sendMessage').length, quiet);
  await t.app.locals.botRuntime.sweep();   // a switched-off bot is not restarted by the periodic check
  assert.equal(t.fetcher.of('setWebhook').length, 1);
  assert.equal((await t.as.post(`/api/me/hosting/bots/${t.bot.id}/running`, { running: true }).expect(200)).body.bot.running, true);
  assert.equal(t.fetcher.of('setWebhook').length, 2);
  // Plan ended: the periodic check takes it offline.
  await t.pool.query("UPDATE hosted_bots SET expires_at=now()-interval '1 minute' WHERE id=$1", [t.bot.id]);
  await t.app.locals.botRuntime.sweep();
  assert.equal(t.fetcher.of('deleteWebhook').length, 2);
  assert.equal((await t.as.get('/api/me/hosting').expect(200)).body.bots[0].running, false);
  // Deleting removes the webhook from Telegram too.
  await t.as.del(`/api/me/hosting/bots/${t.bot.id}?confirm=yes`).expect(204);
  assert.equal(t.fetcher.of('deleteWebhook').length, 3);
  await t.update(t.text('/start')).expect(401);
});

plain('a typed Add Balance amount must be between ₹1 and ₹1,00,000', () => {
  assert.equal(parseAmountPaise('150'), 15000); assert.equal(parseAmountPaise('₹249.50'), 24950); assert.equal(parseAmountPaise('1'), 100);
  assert.equal(parseAmountPaise('100000'), 10000000);
  for (const bad of ['0', '0.99', '100001', '12.345', '-5', 'abc', '']) assert.equal(parseAmountPaise(bad), null);
});

test('Add Balance uses the bot owner\'s own gateway key and adds the money once, only after the gateway says it was received', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const last = method => t.fetcher.of(method).at(-1).body;
  const wallet = async () => (await t.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1', [t.bot.id])).rows[0].wallet_paise;
  await t.update(t.text('/start')).expect(200);
  // No key saved yet: the customer is told, and nothing is sent to any gateway.
  await t.update(t.press('addbal')).expect(200);
  assert.match(last('editMessageText').text, /not set up in this shop yet/);
  await t.update(t.press('amt:50')).expect(200);
  assert.equal(gw.created.length, 0);
  // The owner saves their key in Manage My Shop -> Payment; the demo bot's amount screen appears.
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.press('addbal')).expect(200);
  assert.deepEqual(last('editMessageText').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['₹10', '₹20'], ['₹50', '₹100'], ['₹200', '₹500'], ['Custom Amount (INR)'], ['Back']]);
  // ₹50: an order for exactly 50.00 on the owner's account, shown as a QR picture to scan (not a link).
  await t.update(t.press('amt:50')).expect(200);
  assert.equal(gw.created[0].amount, '50.00');
  const pay = last('sendPhoto');
  assert.match(pay.caption, /Total Amount: <b>₹50\.00<\/b>/); assert.match(pay.caption, /Ref ID: <code>ord_T1<\/code>/); assert.match(pay.caption, /Scan this UPI QR/);
  assert.deepEqual([...new Uint8Array(await pay.photo.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);   // a PNG picture
  assert.ok(!JSON.stringify(pay.reply_markup).includes('url'));
  const depositId = pay.reply_markup.inline_keyboard[0][0].callback_data.split(':')[1];
  assert.equal(gw.created[0].order_reference, depositId);
  // "I Have Paid" before the gateway has the money adds nothing.
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.match(last('sendMessage').text, /not received yet/); assert.equal(await wallet(), '0');
  // A wrong amount reported by the gateway is not accepted either.
  gw.orders.get('ord_T1').status = 'captured'; gw.orders.get('ord_T1').amount = '5.00';
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.equal(await wallet(), '0');
  // Received: the periodic check credits ₹50 and tells the customer. Checking again never adds twice.
  gw.orders.get('ord_T1').amount = '50.00';
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(await wallet(), '5000');
  assert.match(last('sendMessage').text, /PAYMENT RECEIVED/); assert.match(last('sendMessage').text, /New balance: <b>₹50\.00<\/b>/);
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  await t.app.locals.botRuntime.sweep();
  assert.equal(await wallet(), '5000');
  // Custom amount typed by the customer; a bad amount is refused and asked again.
  await t.update(t.press('amtc')).expect(200);
  await t.update(t.text('abc')).expect(200);
  assert.match(last('sendMessage').text, /valid amount/);
  await t.update(t.text('249.50')).expect(200);
  assert.equal(gw.created[1].amount, '249.50'); assert.match(last('sendPhoto').caption, /₹249\.50/);
  // An order the gateway reports as paid late is closed without adding money.
  gw.orders.get('ord_T2').status = 'late_payment';
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(await wallet(), '5000');
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_deposits WHERE status='expired'")).rows[0].n, '1');
  // History and profile show the deposit.
  await t.update(t.press('orders')).expect(200);
  assert.match(last('editMessageText').text, /Total deposited: ₹50\.00 \(1 deposits\)/);
  // Payment maintenance switch pauses Add Balance; a rejected key is reported to the owner, never credited.
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { payment_maintenance: '1' } }).expect(200);
  await t.update(t.press('amt:10')).expect(200);
  assert.match(last('editMessageText').text, /paused/); assert.equal(gw.created.length, 2);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { payment_maintenance: '0', fampay_api_key: 'wrong-key' } }).expect(200);
  await t.update(t.press('amt:10')).expect(200);
  assert.match(last('editMessageText').text, /not set up in this shop yet/); assert.equal(gw.created.length, 2);
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_events WHERE bot_id=$1 AND line LIKE 'Add Balance failed%'", [t.bot.id])).rows[0].n, '1');
});

test('a picked plan offers Pay with Wallet and Pay with UPI; UPI shows a QR for the exact price and a short wallet is refused', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const last = method => t.fetcher.of(method).at(-1).body;
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press(`plan:${planId}`)).expect(200);
  const screen = last('editMessageText');
  assert.match(screen.text, /WINDOWS KEY/); assert.match(screen.text, /Your total: <b>₹40\.00<\/b>/); assert.match(screen.text, /Choose a payment method:/);
  assert.deepEqual(screen.reply_markup.inline_keyboard.map(r => r.map(b => [b.text, b.callback_data])),
    [[['Pay with Wallet (₹40.00) · Balance ₹0.00', `payw:${planId}`]], [['Pay with UPI (INR)', `payu:${planId}`]], [['Back', `prod:${t.product.id}`]]]);
  // Wallet with too little money: refused, nothing is taken.
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(last('editMessageText').text, /INSUFFICIENT BALANCE/); assert.match(last('editMessageText').text, /Need: ₹40\.00/);
  // UPI: an order for exactly the plan's price on the owner's gateway, shown as a QR picture.
  await t.update(t.press(`payu:${planId}`)).expect(200);
  assert.equal(gw.created.length, 1); assert.equal(gw.created[0].amount, '40.00');
  const qr = last('sendPhoto');
  assert.match(qr.caption, /PAYMENT FOR WINDOWS KEY \(1 Day\)/); assert.match(qr.caption, /Total Amount: <b>₹40\.00<\/b>/);
  assert.equal((await qr.photo.arrayBuffer()).byteLength > 500, true);
  // A gateway reply without a UPI link still lets the customer pay, through the gateway's page.
  gw.noUpi = true;
  await t.update(t.press(`payu:${planId}`)).expect(200);
  assert.equal(last('editMessageText').reply_markup.inline_keyboard[0][0].url, 'https://pay.example.test/ord_T2');
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_events WHERE bot_id=$1 AND line LIKE 'QR could not be made%reply fields:%'", [t.bot.id])).rows[0].n, '1');
  // When only the gateway's payment page knows the UPI link, the QR is made from there.
  gw.pageUpi = true; const photos = t.fetcher.of('sendPhoto').length;
  await t.update(t.press(`payu:${planId}`)).expect(200);
  assert.equal(t.fetcher.of('sendPhoto').length, photos + 1); assert.match(last('sendPhoto').caption, /ord_T3/);
  // An unknown plan never opens a payment.
  await t.update(t.press('payu:00000000-0000-4000-8000-000000000000')).expect(200);
  assert.equal(gw.created.length, 3);
});

test('when the gateway refuses or sends an unreadable reply, the owner\'s log says what it answered and nothing is credited', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  const lines = async () => (await t.pool.query("SELECT line FROM bot_events WHERE bot_id=$1 AND line LIKE 'Payment could not be started%' ORDER BY created_at,id", [t.bot.id])).rows.map(r => r.line);
  await t.update(t.text('/start')).expect(200);
  gw.reply = { ok: false, status: 422, json: async () => ({ error: 'Connect your FamPay account first', code: 'fampay_not_connected' }) };
  await t.update(t.press('amt:50')).expect(200);
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /could not be started/);
  gw.reply = { ok: true, status: 201, json: async () => ({ reference: 'abc', secret_value: 'do-not-log' }) };
  await t.update(t.press('amt:50')).expect(200);
  const seen = await lines();
  assert.match(seen[0], /answered 422: fampay_not_connected · Connect your FamPay account first/);
  assert.match(seen[1], /no order id in the gateway reply; reply fields: reference, secret_value/); assert.ok(!seen[1].includes('do-not-log'));
  assert.equal((await t.pool.query('SELECT count(*) AS n FROM bot_deposits')).rows[0].n, '0');
});

test('when the gateway already has an unpaid order for an amount, the next free amount is used and credited in full', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key'; gw.busy.add('50.00').add('50.01');
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('amt:50')).expect(200);
  assert.equal(gw.created.at(-1).amount, '50.02');
  const qr = t.fetcher.of('sendPhoto').at(-1).body;
  assert.match(qr.caption, /Total Amount: <b>₹50\.02<\/b>/); assert.match(qr.caption, /Pay exactly <b>₹50\.02<\/b>/);
  const deposit = (await t.pool.query('SELECT * FROM bot_deposits')).rows[0];
  assert.equal(deposit.amount_paise, '5002');
  gw.orders.get(deposit.gateway_order_id).status = 'captured';
  await t.update(t.press(`dep:${deposit.id}`)).expect(200);
  assert.equal((await t.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1', [t.bot.id])).rows[0].wallet_paise, '5002');
  // Every nearby amount taken: the customer is told to try another amount, and nothing is opened.
  for (let p = 2000; p < 2015; p += 1) gw.busy.add((p / 100).toFixed(2));
  await t.update(t.press('amt:20')).expect(200);
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /slightly different amount/);
  assert.equal((await t.pool.query('SELECT count(*) AS n FROM bot_deposits')).rows[0].n, '1');
});

test('a restart from the website and the periodic sweep never register the same bot with Telegram twice at once', async () => {
  const t = await hostedBot();
  const before = t.fetcher.of('setWebhook').length;
  await t.pool.query('UPDATE hosted_bots SET restart_requested_at=now() WHERE id=$1', [t.bot.id]);
  const runtime = t.app.locals.botRuntime;
  await Promise.all([runtime.sync(t.bot.id), runtime.sweep(), runtime.sync(t.bot.id)]);
  assert.equal(t.fetcher.of('setWebhook').length, before + 1);
});

plain('a spin prize follows the owner\'s odds; an unset shop uses the demo bot\'s odds; a prize of nothing is no prize', () => {
  const odds = parseOdds({});
  assert.deepEqual(odds, { balance_pct: 20, coupon_pct: 15, balance_min: 1, balance_max: 10, coupon_min: 5, coupon_max: 15 });
  assert.deepEqual(pickPrize(odds, 0.1, 0), { type: 'balance', value: 1 });
  assert.deepEqual(pickPrize(odds, 0.1, 0.999), { type: 'balance', value: 10 });
  assert.deepEqual(pickPrize(odds, 0.25, 0.5), { type: 'coupon', value: 10 });
  assert.deepEqual(pickPrize(odds, 0.35, 0.5), { type: 'none', value: 0 });
  assert.deepEqual(pickPrize(parseOdds({ spin_balance_pct: '100', spin_balance_min: '0', spin_balance_max: '0' }), 0.5, 0.5), { type: 'none', value: 0 });
});
plain('the reseller upgrade price counts only while the reseller system is on; commission is a percent of the price', () => {
  assert.equal(resellerFeePaise({ reseller_enabled: '1', reseller_upgrade_price: '250' }), 25000);
  assert.equal(resellerFeePaise({ reseller_enabled: '0', reseller_upgrade_price: '250' }), 0);
  assert.equal(resellerFeePaise({ reseller_enabled: '1', reseller_upgrade_price: '' }), 0);
  assert.equal(commissionPaise(4000, 1), 40); assert.equal(commissionPaise(4000, 2.5), 100);
});

test('Referral, Lucky Spin, How To Buy video, Top Buyers prize and Unlock Reseller follow what the bot owner set', async () => {
  const t = await hostedBot();
  const last = method => t.fetcher.of(method).at(-1).body;
  const set = values => t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values }).expect(200);
  const user = async id => (await t.pool.query('SELECT * FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, id])).rows[0];
  const as = from => ({ text: x => ({ message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: x } }),
    press: data => ({ callback_query: { id: 'cb', from, data, message: { message_id: 7, chat: { id: from.id, type: 'private' } } } }) });
  await t.update(t.text('/start')).expect(200);

  // Referral: Asha's link carries her ID; a new customer who opens it is counted once, and never for themselves or a stranger.
  await t.update(t.press('ref')).expect(200);
  assert.match(last('editMessageText').text, /Earn 1% commission/);
  assert.match(last('editMessageText').text, new RegExp(`https://t\\.me/my_shop_bot\\?start=ref_${t.from.id}</code>`));
  const ravi = { id: 555000222, first_name: 'Ravi' }; const self = { id: 555000333, first_name: 'Self' };
  await t.update(as(ravi).text(`/start ref_${t.from.id}`)).expect(200);
  await t.update(as(self).text('/start ref_555000333')).expect(200);
  await t.update(as(self).text(`/start ref_${t.from.id}`)).expect(200);   // already a customer: an invite later changes nothing
  assert.equal((await user(ravi.id)).referred_by, String(t.from.id)); assert.equal((await user(self.id)).referred_by, null);
  await set({ referral_pct: '5' });
  await t.update(t.press('ref')).expect(200);
  assert.match(last('editMessageText').text, /Earn 5% commission/); assert.match(last('editMessageText').text, /Referrals: 1/);
  // The commission for one order of an invited customer reaches the referrer once.
  const bot = (await t.pool.query('SELECT * FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0];
  const order = '11111111-1111-4111-8111-111111111111';
  assert.equal(await payReferral(t.pool, bot, ravi.id, order, 4000), 200);
  assert.equal(await payReferral(t.pool, bot, ravi.id, order, 4000), 0);
  assert.equal(await payReferral(t.pool, bot, self.id, '22222222-2222-4222-8222-222222222222', 4000), 0);
  assert.equal((await user(t.from.id)).ref_balance_paise, '200');

  // Lucky Spin is closed until the owner switches it on; then one spin a day, and a money prize lands in the wallet.
  await t.update(t.press('spinnow')).expect(200);
  assert.match(last('editMessageText').text, /closed in this shop/);
  assert.equal((await t.pool.query('SELECT count(*) AS n FROM bot_spins')).rows[0].n, '0');
  await set({ spin_enabled: '1', spin_balance_pct: '100', spin_coupon_pct: '0', spin_balance_min: '7', spin_balance_max: '7' });
  await t.update(t.press('spin')).expect(200);
  assert.deepEqual(last('editMessageText').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['Spin Now'], ['Back']]);
  await t.update(t.press('spinnow')).expect(200);
  assert.match(last('editMessageText').text, /You won ₹7\.00/); assert.equal((await user(t.from.id)).wallet_paise, '700');
  await t.update(t.press('spinnow')).expect(200);
  assert.match(last('editMessageText').text, /already used today/); assert.equal((await user(t.from.id)).wallet_paise, '700');
  await set({ spin_balance_pct: '0', spin_coupon_pct: '100', spin_coupon_min: '10', spin_coupon_max: '10' });
  await t.update(as(ravi).press('spinnow')).expect(200);
  assert.match(last('editMessageText').text, /10% coupon: <code>SPIN-[A-Z2-9]{6}<\/code>/);
  assert.equal((await t.pool.query('SELECT percent FROM bot_coupons WHERE tg_user_id=$1', [ravi.id])).rows[0].percent, 10);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { spin_balance_pct: '60' } }).expect(400);   // 60% + 100% is more than one wheel

  // How To Buy: only the bot's own admin can set the video, by sending it to the bot.
  await t.update(t.press('howto')).expect(200);
  assert.match(last('editMessageText').text, /not configured yet/); assert.doesNotMatch(last('editMessageText').text, /Admin/);
  const video = from => ({ message: { message_id: 3, chat: { id: from.id, type: 'private' }, from, video: { file_id: 'VIDEO_FILE_1' } } });
  await t.update(video(t.from)).expect(200); await t.update(t.press('hv:set')).expect(200);
  await t.update(t.press('howto')).expect(200);
  assert.equal(t.fetcher.of('sendVideo').length, 0);
  const admin = { id: 8200000001, first_name: 'Owner' };
  await t.update(video(admin)).expect(200);
  assert.deepEqual(last('sendMessage').reply_markup.inline_keyboard.map(r => r.map(b => b.callback_data)), [['hv:set'], ['hv:no']]);
  await t.update(as(admin).press('hv:set')).expect(200);
  await t.update(t.press('howto')).expect(200);
  assert.equal(last('sendVideo').video, 'VIDEO_FILE_1'); assert.match(last('sendVideo').caption, /HOW TO USE — VIDEO GUIDE/);
  assert.deepEqual(last('sendVideo').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['Back']]);
  await t.update(as(admin).press('howto')).expect(200);
  assert.deepEqual(last('sendVideo').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['Remove Video'], ['Back']]);
  await t.update(t.press('hv:del')).expect(200);   // a customer cannot remove it
  assert.equal((await t.pool.query('SELECT settings FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0].settings.howto_video, 'VIDEO_FILE_1');

  // Top Buyers shows the owner's prize only when one is set.
  await t.update(t.press('top')).expect(200);
  assert.doesNotMatch(last('editMessageText').text, /#1 Buyer wins/);
  await set({ top_buyer_prize: '10' });
  await t.update(t.press('top')).expect(200);
  assert.match(last('editMessageText').text, /#1 Buyer wins ₹10\.00 after month end/);

  // Unlock Reseller: closed until the owner opens it; then a one-time price from the wallet, taken once and never when the wallet is short.
  await t.update(t.press('reseller')).expect(200);
  assert.match(last('editMessageText').text, /not open in this shop/);
  await t.update(t.press('rslb')).expect(200);
  assert.equal((await user(t.from.id)).is_reseller, false); assert.equal((await user(t.from.id)).wallet_paise, '700');
  await set({ reseller_enabled: '1', reseller_upgrade_price: '250' });
  await t.update(t.press('reseller')).expect(200);
  assert.match(last('editMessageText').text, /Upgrade Price: ₹250\.00/);
  assert.deepEqual(last('editMessageText').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['Unlock Reseller (₹250.00)'], ['Add Balance'], ['Back']]);
  await t.update(t.press('rslc')).expect(200); await t.update(t.press('rslb')).expect(200);   // wallet has ₹7
  assert.match(last('editMessageText').text, /INSUFFICIENT BALANCE/); assert.match(last('editMessageText').text, /Need: ₹250\.00/);
  assert.equal((await user(t.from.id)).is_reseller, false); assert.equal((await user(t.from.id)).wallet_paise, '700');
  await t.pool.query('UPDATE bot_users SET wallet_paise=60000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  await t.update(t.press('rslb')).expect(200);
  assert.match(last('editMessageText').text, /RESELLER UNLOCKED/); assert.match(last('editMessageText').text, /New balance: <b>₹350\.00<\/b>/);
  assert.equal((await user(t.from.id)).is_reseller, true); assert.equal((await user(t.from.id)).wallet_paise, '35000');
  await t.update(t.press('rslb')).expect(200);   // a second press takes nothing
  assert.equal((await user(t.from.id)).wallet_paise, '35000');
  assert.match(last('editMessageText').text, /You are a reseller\. Reseller prices are active\./);
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1 AND item='Reseller upgrade' AND price_paise=25000", [t.bot.id])).rows[0].n, '1');
});

// Updates as sent by one Telegram account.
const person = from => ({
  text: (t, extra = {}) => ({ message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: t, ...extra } }),
  press: data => ({ callback_query: { id: 'cb1', from, data, message: { message_id: 7, chat: { id: from.id, type: 'private' } } } }),
});
const ADMIN = { id: 8200000001, first_name: 'Boss', username: 'boss_admin' };
const walletOf = async (t, id) => Number((await t.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, id])).rows[0].wallet_paise);

plain('a typed wallet change must be above zero and at most ₹99,99,999', () => {
  assert.equal(parseChangePaise('150'), 15000); assert.equal(parseChangePaise('₹0.50'), 50); assert.equal(parseChangePaise('9999999'), 999999900);
  for (const bad of ['0', '0.00', '10000000', '-5', '1.234', 'abc', '']) assert.equal(parseChangePaise(bad), null);
});

test('a support ticket reaches the bot admin, the admin\'s reply reaches the customer, and only the admin can close it', async () => {
  const t = await hostedBot();
  const admin = person(ADMIN);
  const sentTo = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id);
  await t.update(admin.text('/start')).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('support')).expect(200);
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /Open a support ticket/);
  // Opening a ticket twice without writing gives the same ticket.
  await t.update(t.press('tkt')).expect(200);
  const created = sentTo(t.from.id).at(-1).body.text;
  assert.match(created, /TICKET CREATED/);
  const id = /TKT-[A-Z0-9]{6}/.exec(created)[0];
  await t.update(t.press('tkt')).expect(200);
  assert.match(sentTo(t.from.id).at(-1).body.text, new RegExp(id));
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_tickets WHERE bot_id=$1', [t.bot.id])).rows[0].n), 1);
  // What the customer types goes to the admin's own chat with the ticket number.
  await t.update(t.text('My key is <not> working')).expect(200);
  const forwarded = sentTo(ADMIN.id).at(-1).body;
  assert.match(forwarded.text, new RegExp(id)); assert.match(forwarded.text, /My key is &lt;not&gt; working/); assert.match(forwarded.text, /Asha/);
  assert.equal(sentTo(t.from.id).at(-1).body.text, '✅ Message sent to admin.');
  // The admin answers by replying to that message.
  await t.update(admin.text('Send your order ID', { reply_to_message: { text: forwarded.text.replace(/<[^>]+>/g, '') } })).expect(200);
  assert.match(sentTo(t.from.id).at(-1).body.text, /Admin reply/); assert.match(sentTo(t.from.id).at(-1).body.text, /Send your order ID/);
  assert.equal(sentTo(ADMIN.id).at(-1).body.text, `✅ Reply sent (${id}).`);
  // The customer simply types to continue the same ticket.
  await t.update(t.text('It is 4411')).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /It is 4411/);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_ticket_messages WHERE bot_id=$1 AND ticket_id=$2', [t.bot.id, id])).rows[0].n), 3);
  // A customer cannot close a ticket or read the ticket list.
  await t.update(t.press(`tkc:${id}`)).expect(200);
  await t.update(t.press('admt')).expect(200);
  assert.equal((await t.pool.query('SELECT status FROM bot_tickets WHERE bot_id=$1 AND id=$2', [t.bot.id, id])).rows[0].status, 'open');
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /Hello, Asha!/);
  // The admin sees it in Open Tickets and closes it; the customer is told, and later text opens no ticket.
  await t.update(admin.press('admt')).expect(200);
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, new RegExp(id));
  await t.update(admin.press(`tkc:${id}`)).expect(200);
  assert.equal((await t.pool.query('SELECT status FROM bot_tickets WHERE bot_id=$1 AND id=$2', [t.bot.id, id])).rows[0].status, 'closed');
  assert.match(sentTo(t.from.id).at(-1).body.text, /was closed/);
  const before = sentTo(ADMIN.id).length;
  await t.update(t.text('hello again')).expect(200);
  assert.equal(sentTo(ADMIN.id).length, before);
  assert.match(sentTo(t.from.id).at(-1).body.text, /Hello, Asha!/);
});

test('only the bot admin gets the Admin Panel: user details, add and cut balance once per confirm, never below zero, and a broadcast', async () => {
  const t = await hostedBot();
  const admin = person(ADMIN);
  const sentTo = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id);
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  await t.update(t.text('/start')).expect(200);
  await t.update(admin.text('/start')).expect(200);
  assert.deepEqual(sentTo(ADMIN.id).at(-1).body.reply_markup.inline_keyboard.at(-1).map(b => [b.text, b.callback_data]), [['Admin Panel', 'adm']]);
  // A customer pressing admin buttons gets the normal menu and changes nothing.
  await t.update(t.press('adm')).expect(200);
  assert.match(lastEdit().text, /Hello, Asha!/);
  await t.update(t.press(`abk:${t.from.id}:500000:0`)).expect(200);
  await t.update(t.text('/admin')).expect(200);
  assert.match(sentTo(t.from.id).at(-1).body.text, /Hello, Asha!/);
  assert.equal(await walletOf(t, t.from.id), 0);
  // The admin finds the customer by ID.
  await t.update(admin.press('adm')).expect(200);
  assert.match(lastEdit().text, /ADMIN PANEL/); assert.match(lastEdit().text, /Customers: 2/);
  await t.update(admin.press('admu')).expect(200);
  await t.update(admin.text('999')).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /No customer of this bot/);
  await t.update(admin.text('@asha_k')).expect(200);
  const card = sentTo(ADMIN.id).at(-1).body;
  assert.match(card.text, /USER DETAILS/); assert.match(card.text, /Asha/); assert.match(card.text, /Balance: ₹0\.00/);
  // Add ₹150: asked to confirm first, then added once even when Confirm is pressed twice.
  await t.update(admin.press(`aba:${t.from.id}`)).expect(200);
  await t.update(admin.text('150')).expect(200);
  const confirm = sentTo(ADMIN.id).at(-1).body;
  assert.match(confirm.text, /After: <b>₹150\.00<\/b>/);
  const add = confirm.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(add, `abk:${t.from.id}:15000:0`);
  assert.equal(await walletOf(t, t.from.id), 0);
  await t.update(admin.press(add)).expect(200);
  assert.match(lastEdit().text, /New balance: <b>₹150\.00<\/b>/);
  await t.update(admin.press(add)).expect(200);
  assert.match(lastEdit().text, /BALANCE NOT CHANGED/);
  assert.equal(await walletOf(t, t.from.id), 15000);
  // Cutting more than the customer has is refused; a smaller cut works.
  await t.update(admin.press(`abc:${t.from.id}`)).expect(200);
  await t.update(admin.text('200')).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /has only ₹150\.00/);
  await t.update(admin.text('50')).expect(200);
  const cut = sentTo(ADMIN.id).at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(cut, `abk:${t.from.id}:-5000:15000`);
  await t.update(admin.press(cut)).expect(200);
  assert.equal(await walletOf(t, t.from.id), 10000);
  await t.update(admin.press(`abk:${t.from.id}:-20000:10000`)).expect(200);   // a made-up button cannot take the wallet below zero
  assert.equal(await walletOf(t, t.from.id), 10000);
  // Broadcast: typed, confirmed, delivered once to every customer.
  await t.update(admin.press('admb')).expect(200);
  await t.update(admin.text('Sale today')).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /Goes to <b>2<\/b> customers/);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_broadcasts WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
  await t.update(admin.press('abs')).expect(200);
  assert.match(lastEdit().text, /BROADCAST STARTED/);
  await t.update(admin.press('abs')).expect(200);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_broadcasts WHERE bot_id=$1', [t.bot.id])).rows[0].n), 1);
  await t.app.locals.botRuntime.sweep();
  const sale = t.fetcher.of('sendMessage').filter(c => c.body.text === 'Sale today');
  assert.deepEqual(sale.map(c => c.body.chat_id).sort(), [t.from.id, ADMIN.id].sort());
});

const sellerCents = async t => Number((await t.pool.query("SELECT balance_cents FROM users WHERE username='bot_owner'")).rows[0].balance_cents);
const confirmButton = body => body.reply_markup.inline_keyboard[0][0].callback_data;

plain('a coupon takes its percent off the price', () => {
  assert.equal(couponPricePaise(12000, 10), 10800); assert.equal(couponPricePaise(999, 15), 849); assert.equal(couponPricePaise(5000, 100), 0); assert.equal(couponPricePaise(5000, 0), 5000);
});

test('Pay with Wallet takes the price once, delivers a key from own stock through the owner\'s account, and refunds when no key can be given', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // Confirm first: nothing is taken yet.
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /CONFIRM PURCHASE/); assert.match(lastEdit().text, /Price: ₹120\.00/);
  const confirm = confirmButton(lastEdit());
  assert.match(confirm, new RegExp(`^buy:${planId}:[0-9a-f]{12}$`));
  assert.equal(await walletOf(t, t.from.id), 50000);
  // Confirm & Buy: ₹120 leaves the customer's wallet, the owner's wallet ($9 after paying for hosting) pays the owner's price ($2), the key arrives.
  await t.update(t.press(confirm)).expect(200);
  assert.match(lastEdit().text, /PURCHASE SUCCESSFUL/); assert.match(lastEdit().text, /<code>KEY-1<\/code>/); assert.match(lastEdit().text, /New balance: ₹380\.00/);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 700);
  // Pressing the same Confirm again buys nothing more.
  await t.update(t.press(confirm)).expect(200);
  assert.match(lastEdit().text, /ALREADY CONFIRMED/);
  await t.update(t.press(`buy:${planId}:`)).expect(200);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 700);
  // The key is under My Keys and the sale is in the owner's figures.
  await t.update(t.press('keys')).expect(200);
  assert.match(lastEdit().text, /WINDOWS KEY — 1 DAY/); assert.match(lastEdit().text, /<code>KEY-1<\/code>/);
  const orders = (await t.pool.query('SELECT item,price_paise FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows;
  assert.deepEqual(orders.map(o => [o.item, Number(o.price_paise)]), [['Windows Key — 1 Day', 12000]]);
  // A coupon is applied automatically, and comes back with the money when the key cannot be delivered.
  await t.pool.query("INSERT INTO bot_coupons(bot_id,code,tg_user_id,percent) VALUES ($1,'SPIN-AAAAAA',$2,10)", [t.bot.id, t.from.id]);
  await t.pool.query("UPDATE users SET balance_cents=0 WHERE username='bot_owner'");   // the owner's own wallet is empty
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Price: ₹108\.00/); assert.match(lastEdit().text, /SPIN-AAAAAA/);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(lastEdit().text, /PURCHASE FAILED/); assert.match(lastEdit().text, /₹108\.00 is back in your wallet/);
  assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal((await t.pool.query("SELECT used_at FROM bot_coupons WHERE code='SPIN-AAAAAA'")).rows[0].used_at, null);
  assert.match((await t.pool.query('SELECT line FROM bot_events WHERE bot_id=$1 ORDER BY id DESC LIMIT 1', [t.bot.id])).rows[0].line, /Your own shop wallet is too low/);
  // With money in the owner's wallet the coupon price is charged and the second key is given; then stock is empty and the next order is refunded.
  await t.pool.query("UPDATE users SET balance_cents=1000 WHERE username='bot_owner'");
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(lastEdit().text, /<code>KEY-2<\/code>/);
  assert.equal(await walletOf(t, t.from.id), 27200);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(lastEdit().text, /PURCHASE FAILED/);
  assert.equal(await walletOf(t, t.from.id), 27200); assert.equal(await sellerCents(t), 800);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows[0].n), 2);
});

test('a UPI payment for a plan delivers its key as soon as the money arrives, once', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press(`payu:${planId}`)).expect(200);
  await t.app.locals.botRuntime.sweep();   // not paid yet: nothing is delivered
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n), 0);
  for (const order of gw.orders.values()) order.status = 'captured';
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  const got = t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text;
  assert.match(got, /PURCHASE SUCCESSFUL/); assert.match(got, /<code>KEY-1<\/code>/);
  assert.equal(await walletOf(t, t.from.id), 0); assert.equal(await sellerCents(t), 700);
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n), 1);
});

test('an API order left unfinished keeps the customer\'s payment waiting; the key or the refund follows the shop owner\'s decision', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const toCustomer = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text;
  const planId = t.product.plans[0].id;
  await mapUpstream(t.pool, t.product);   // this product now comes from the API, which gives no answer in this test
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const buy = async () => { await t.update(t.press(`payw:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200); };
  await buy();
  assert.match(lastEdit().text, /ORDER RECEIVED/);
  assert.equal(await walletOf(t, t.from.id), 38000);
  await t.app.locals.botRuntime.sweep();   // still waiting: no key, no refund
  assert.equal(await walletOf(t, t.from.id), 38000);
  const first = (await t.pool.query('SELECT seller_order_id FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0].seller_order_id;
  await settleOrder(t.pool, first, { action: 'complete', key: 'API-KEY-9' }, null);
  await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /PURCHASE SUCCESSFUL/); assert.match(toCustomer(), /<code>API-KEY-9<\/code>/);
  await buy();
  const second = (await t.pool.query("SELECT seller_order_id FROM bot_purchases WHERE bot_id=$1 AND status='pending'", [t.bot.id])).rows[0].seller_order_id;
  await settleOrder(t.pool, second, { action: 'refund' }, null);
  await t.app.locals.botRuntime.sweep(); await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /PURCHASE FAILED/);
  assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows[0].n), 1);
});

test('a Glory plan asks for a Guild ID, orders the launch through the owner\'s account from the real shop, shows each step the real shop reports, completes on done and refunds only on failed + refunded', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const sent = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body;
  const planId = t.product.plans[0].id;
  await mapUpstream(t.pool, t.product);
  await t.pool.query('UPDATE product_plans SET needs_guild_id=true WHERE id=$1', [planId]);
  const asked = [];
  let launchState = 'pending', launchRefunded = false;
  const recheck = () => t.pool.query("UPDATE purchase_orders SET updated_at=now()-interval '1 minute' WHERE status='pending'");
  t.fetcher.provider = async (url, init) => {
    asked.push({ url, body: init.body ? JSON.parse(init.body) : null });
    const reply = data => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });
    if (url.includes('/glory?guild_id=999999')) return reply({ valid: false, message: 'Guild not found' });
    if (url.includes('/glory?guild_id=')) return reply({ valid: true });
    if (url.includes('/glory?id=')) return { ok: true, status: 200, json: async () => ({ ok: true, launches: [{ id: 77, state: launchState, guild_id: '123456', price: 40.0, refunded: launchRefunded, detail: 'Glory 9524' }] }) };
    return reply({ launch: { id: 77, state: 'queued' } });
  };
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // The plan asks for the Guild ID first; there is nothing to pay with yet, and a forged Buy takes no money.
  await t.update(t.press(`plan:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Send your <b>Guild ID<\/b>/);
  assert.equal(JSON.stringify(lastEdit().reply_markup).includes('payw:'), false);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Send your <b>Guild ID<\/b>/);
  await t.update(t.text('my guild')).expect(200);
  assert.match(sent().text, /Enter a valid Guild ID/);
  await t.update(t.text('999999')).expect(200);
  assert.match(sent().text, /Guild not found/);
  assert.equal(await walletOf(t, t.from.id), 50000);
  // A Guild ID the real shop accepts opens the two ways to pay.
  await t.update(t.text('123456')).expect(200);
  assert.match(sent().text, /Guild ID: <code>123456<\/code>/);
  assert.equal(sent().reply_markup.inline_keyboard[0][0].callback_data, `payw:${planId}`);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /CONFIRM PURCHASE/); assert.match(lastEdit().text, /Guild ID: <code>123456<\/code>/);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  // The launch went to the real shop with the Guild ID; customer and owner have both paid once, and the customer waits.
  assert.deepEqual({ ...asked.at(-1).body, idempotency_key: undefined }, { product_id: 62, quantity: 1, guild_id: '123456', idempotency_key: undefined });
  assert.match(lastEdit().text, /LAUNCH REQUEST RECEIVED/); assert.match(lastEdit().text, /123456/);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 700);
  await t.app.locals.botRuntime.sweep();
  assert.equal((await t.pool.query('SELECT status FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0].status, 'pending');
  const order = (await t.pool.query('SELECT seller_order_id,guild_id FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0];
  assert.equal(order.guild_id, '123456');
  // Still running in the real shop: the customer keeps waiting. Once the real shop says done, nobody has to press anything.
  await recheck(); await t.app.locals.botRuntime.sweep();
  assert.equal((await t.pool.query('SELECT status FROM purchase_orders WHERE id=$1', [order.seller_order_id])).rows[0].status, 'pending');
  // The real shop starts the launch: the customer is told once, and Check Status shows the step with the shop's detail.
  launchState = 'running';
  await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(sent().text, /GLORY LAUNCH RUNNING/);
  const told = t.fetcher.of('sendMessage').length;
  await recheck(); await t.app.locals.botRuntime.sweep();
  assert.equal(t.fetcher.of('sendMessage').length, told);
  await t.update(t.press('gst')).expect(200);
  assert.match(lastEdit().text, /GLORY STATUS/); assert.match(lastEdit().text, /Status: <b>🚀 Running<\/b>/); assert.match(lastEdit().text, /Glory 9524/);
  launchState = 'done';
  await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(sent().text, /GLORY LAUNCH DONE/);
  assert.equal((await t.pool.query('SELECT status FROM purchase_orders WHERE id=$1', [order.seller_order_id])).rows[0].status, 'completed');
  assert.equal(await sellerCents(t), 700);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows[0].n), 1);
  await t.update(t.press('keys')).expect(200);
  assert.match(lastEdit().text, /Guild <code>123456<\/code> — launch done/);
  // The next launch asks for a Guild ID again; a refunded launch gives the money back.
  await t.update(t.press(`plan:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Send your <b>Guild ID<\/b>/);
  await t.update(t.text('654321')).expect(200);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.equal(await walletOf(t, t.from.id), 26000);
  const second = (await t.pool.query("SELECT seller_order_id FROM bot_purchases WHERE bot_id=$1 AND status='pending'", [t.bot.id])).rows[0].seller_order_id;
  // Failed but the real shop has not given the money back: nobody is refunded, the customer is told it is being checked.
  launchState = 'failed';
  await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(sent().text, /GLORY LAUNCH FAILED/);
  assert.equal(await walletOf(t, t.from.id), 26000); assert.equal(await sellerCents(t), 500);
  // Once the real shop reports its own refund, the owner's wallet and the customer's wallet both get the money back, once.
  launchRefunded = true;
  await recheck(); await t.app.locals.botRuntime.sweep(); await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(sent().text, /PURCHASE FAILED/);
  assert.equal((await t.pool.query('SELECT status FROM purchase_orders WHERE id=$1', [second])).rows[0].status, 'refunded');
  assert.equal(await sellerCents(t), 700);
  await t.update(t.press('gst')).expect(200);
  assert.match(lastEdit().text, /money returned to your wallet/);
  assert.equal(await walletOf(t, t.from.id), 38000);
});

// A bot the admin switched to the real admin shop's API: products, prices and orders come straight from there with the bot owner's own token.
test('a bot on the Real Admin Shop API loads the real shop\'s products at the real price times the admin\'s rupee rate, orders with the owner\'s token and never touches the owner\'s wallet here', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const toCustomer = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text;
  await mapUpstream(t.pool, t.product);   // gives this shop its real-shop address; the token below is the bot owner's, not this shop's
  const asked = []; let generate = 'key';
  t.fetcher.provider = async (url, init) => {
    asked.push({ url, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
    const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (init.headers.Authorization !== 'Bearer owner-real-token') return reply({ ok: false, error: { message: 'Invalid token' } }, 401);
    if (url.endsWith('/catalog?include=glory')) return reply({ ok: true, data: { products: [
      { product_id: 71, product_name: 'Real Panel', duration: '1 Day', price_usd: 1.5 },
      { product_id: 72, product_name: 'Real Panel', duration: '7 Days', price_usd: 4 },
      { product_id: 80, product_name: 'Old Panel', duration: '1 Day', price_usd: 1, disabled: true }] } });
    if (url.endsWith('/generate')) {
      if (generate === 'key') return reply({ ok: true, data: { keys: ['REAL-KEY-1'] } });
      if (generate === 'refuse') return reply({ ok: false, error: { message: 'Insufficient balance' } }, 402);
      return reply({}, 502);
    }
    return reply({ ok: false }, 404);
  };
  // The box is closed until the admin opens it for this bot.
  let settings = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.equal(settings.direct_allowed, false); assert.equal('real_api_key' in settings.settings, false);
  await t.as.post(`${base}/ctl/settings`, { values: { real_api_key: 'owner-real-token' } }).expect(400);
  await t.as.post(`/api/admin/hosted-bots/${t.bot.id}/direct`, { on: true }).expect(403);   // a seller cannot open it for themselves
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/direct`, { on: true }).expect(200);
  // Only one of the two keys at a time: the Shop Collection key has to go before the real token can be set, and the other way round.
  assert.match((await t.as.post(`${base}/ctl/settings`, { values: { real_api_key: 'owner-real-token' } }).expect(400)).body.error, /Remove your Shop Collection API key first/);
  await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: '' } }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { real_api_key: 'owner-real-token' } }).expect(200);
  assert.match((await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(400)).body.error, /Remove your Real Admin Shop API token first/);
  settings = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.deepEqual([settings.direct_allowed, settings.direct_on, settings.settings.real_api_key], [true, true, '••••••••oken']);
  // Load: the real shop's list, at its own price x ₹25, with no margin of this shop. This shop's own product is no longer listed.
  const loaded = (await t.as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([loaded.source, loaded.products, loaded.added], ['real', 2, 3]);
  assert.equal(asked[0].auth, 'Bearer owner-real-token');
  const products = (await t.as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual(products.map(p => [p.name, p.disabled, p.maintenance, p.plans.map(x => [x.duration, x.price, x.cost])]),
    [['Old Panel', true, true, [['1 Day', 25, 25]]], ['Real Panel', false, false, [['1 Day', 37.5, 37.5], ['7 Days', 100, 100]]]]);
  // Loading again changes nothing; a price changed by hand goes back to the real shop's price on the next Load.
  const planId = products[1].plans[0].id;
  assert.equal((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 60, reseller_price: 0 }).expect(200);
  assert.equal((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 1);
  assert.equal((await t.as.get(`${base}/ctl/products`).expect(200)).body.products[1].plans[0].price, 37.5);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 60, reseller_price: 0 }).expect(200);
  // A sale: ordered at the real shop with the owner's token; the owner's wallet in this shop does not move.
  const before = await sellerCents(t);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const buy = async () => { await t.update(t.press(`payw:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200); };
  await buy();
  assert.match(lastEdit().text, /PURCHASE SUCCESSFUL/); assert.match(lastEdit().text, /<code>REAL-KEY-1<\/code>/);
  const order = asked.at(-1);
  assert.equal(order.auth, 'Bearer owner-real-token'); assert.equal(order.body.product_id, 71); assert.equal(order.body.quantity, 1);
  assert.equal(await walletOf(t, t.from.id), 44000); assert.equal(await sellerCents(t), before);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM purchase_orders')).rows[0].n), 0);
  // The real shop clearly says no: the customer gets the money back.
  generate = 'refuse'; await buy();
  assert.match(lastEdit().text, /PURCHASE FAILED/); assert.equal(await walletOf(t, t.from.id), 44000);
  // No clear answer: nothing is retried or refunded; it waits for the bot owner, who gives the key.
  generate = 'unclear'; await buy();
  assert.match(lastEdit().text, /ORDER RECEIVED/); assert.equal(await walletOf(t, t.from.id), 38000);
  const calls = asked.length;
  await t.app.locals.botRuntime.sweep();
  assert.equal(asked.length, calls); assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal((await t.as.get(`${base}/ctl/waiting`).expect(200)).body.orders.length, 0);   // may still be on its way
  await t.pool.query("UPDATE bot_purchases SET created_at=now()-interval '5 minutes' WHERE status='pending'");
  await t.app.locals.botRuntime.sweep();
  assert.equal(await walletOf(t, t.from.id), 38000);   // older orders are still not refunded by themselves
  const waiting = (await t.as.get(`${base}/ctl/waiting`).expect(200)).body.orders;
  assert.equal(waiting.length, 1); assert.equal(waiting[0].price, 60);
  await t.as.post(`${base}/ctl/waiting/${waiting[0].id}`, { action: 'complete' }).expect(400);
  await t.as.post(`${base}/ctl/waiting/${waiting[0].id}`, { action: 'complete', key: 'REAL-KEY-2' }).expect(200);
  assert.match(toCustomer(), /<code>REAL-KEY-2<\/code>/);
  await t.as.post(`${base}/ctl/waiting/${waiting[0].id}`, { action: 'refund' }).expect(409);
  assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal(await sellerCents(t), before);
  // The admin closes it: the bot is back on this shop's own products.
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/direct`, { on: false }).expect(200);
  assert.deepEqual((await t.as.get(`${base}/ctl/products`).expect(200)).body.products.map(p => p.name), ['Windows Key']);
  // Closed with no Shop Collection key: nothing loads. Saving a Shop Collection key now drops the old real token for good.
  assert.match((await t.as.post(`${base}/ctl/products/load`).expect(400)).body.error, /API key is not set/);
  await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: 'ask_shop_key_1234' } }).expect(200);
  assert.equal((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.source, 'shop');
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/direct`, { on: true }).expect(200);
  settings = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.deepEqual([settings.direct_on, settings.api_auto, settings.settings.real_api_key], [false, false, '']);
});

test('a Glory launch on the Real Admin Shop API is checked with the owner\'s token and settles from the real shop\'s own states', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const toCustomer = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text;
  await mapUpstream(t.pool, t.product);
  let launch = { id: 12, state: 'pending', guild_id: '123456', refunded: false, detail: '' }; const auths = new Set();
  t.fetcher.provider = async (url, init) => {
    auths.add(init.headers.Authorization);
    const reply = data => ({ ok: true, status: 200, json: async () => ({ ok: true, ...data }) });
    if (url.endsWith('/catalog?include=glory')) return reply({ data: { products: [{ product_id: 62, product_name: 'Guild Glory', duration: '1 Day', price_usd: 0.5, needs_guild_id: true }] } });
    if (url.includes('/glory?guild_id=')) return reply({ data: { guild_id: '123456', valid: true, message: '' } });
    if (url.endsWith('/generate')) return reply({ data: { launch } });
    return reply({ launches: [launch] });
  };
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/direct`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: '' } }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { real_api_key: 'owner-real-token' } }).expect(200);
  await t.as.post(`${base}/ctl/products/load`).expect(200);
  const planId = (await t.as.get(`${base}/ctl/products`).expect(200)).body.products[0].plans[0].id;
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=10000 WHERE bot_id=$1', [t.bot.id]);
  const recheck = () => t.pool.query("UPDATE bot_purchases SET checked_at=now()-interval '1 minute' WHERE status='pending'");
  const buy = async () => {
    await t.update(t.press(`plan:${planId}`)).expect(200); await t.update(t.text('123456')).expect(200);
    await t.update(t.press(`payw:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  };
  await buy();
  assert.match(lastEdit().text, /LAUNCH REQUEST RECEIVED/); assert.equal(await walletOf(t, t.from.id), 8750);   // $0.50 x ₹25
  launch = { ...launch, state: 'running', detail: 'Glory 9524' }; await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /GLORY LAUNCH RUNNING/);
  await t.update(t.press('gst')).expect(200);
  assert.match(lastEdit().text, /Status: <b>🚀 Running<\/b>/); assert.match(lastEdit().text, /Glory 9524/);
  launch = { ...launch, state: 'done' }; await recheck(); await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /GLORY LAUNCH DONE/); assert.equal(await walletOf(t, t.from.id), 8750);
  // A failed launch gives the money back only once the real shop says it refunded.
  launch = { id: 13, state: 'pending', guild_id: '123456', refunded: false, detail: '' }; await buy();
  assert.equal(await walletOf(t, t.from.id), 7500);
  launch = { ...launch, state: 'failed' }; await recheck(); await t.app.locals.botRuntime.sweep();
  assert.equal(await walletOf(t, t.from.id), 7500);
  launch = { ...launch, refunded: true }; await recheck(); await t.app.locals.botRuntime.sweep();
  assert.equal(await walletOf(t, t.from.id), 8750);
  assert.deepEqual([...auths], ['Bearer owner-real-token']);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM purchase_orders')).rows[0].n), 0);
});

test('a bot on the Real Admin Shop API also sells this shop\'s own stock, paid from the owner\'s wallet here as before', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const upstream = await createProduct(t.agent, { price: '9.00', name: 'Api Panel' });
  await mapUpstream(t.pool, upstream);   // this shop's API product: not sold by a bot on the real shop's API
  const asked = [];
  t.fetcher.provider = async url => { asked.push(url); return { ok: true, status: 200, json: async () => ({ ok: true, data: { products: [{ product_id: 71, product_name: 'Real Panel', duration: '1 Day', price_usd: 1.5 }] } }) }; };
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/direct`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: '' } }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { real_api_key: 'owner-real-token' } }).expect(200);
  assert.deepEqual((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 2);
  const products = (await t.as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual(products.map(p => [p.name, p.plans[0].price]), [['Real Panel', 37.5], ['Windows Key', 50]]);   // real price, and the seller's own shop price for stock
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1', [t.bot.id]);
  const before = await sellerCents(t); const calls = asked.length;
  await t.update(t.press(`payw:${t.product.plans[0].id}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(lastEdit().text, /<code>KEY-1<\/code>/);
  assert.equal(await sellerCents(t), before - 200); assert.equal(asked.length, calls);   // own stock: the owner's wallet pays $2.00, the real shop is not called
});
