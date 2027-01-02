import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { customerPricePaise } from '../src/bot/screens.js';
import { creditDeposit, LATE_MINUTES, parseAmountPaise, PAY_MINUTES } from '../src/bot/deposits.js';
import { parseChangePaise } from '../src/bot/admin.js';
import { couponPricePaise } from '../src/bot/purchases.js';
import { settleOrder } from '../src/orders.js';
import { createBotRuntime, publicUrl } from '../src/bot/runtime.js';
import { commissionPaise, parseOdds, payReferral, pickPrize, resellerFeePaise } from '../src/bot/rewards.js';
import { stripStyles } from '../src/bot/telegram.js';
import { fontButtons, fontText } from '../src/bot/fonts.js';
import { WIDE_LINE } from '../src/bot/layout.js';
import { ALERT_LINE, alertText, istStamp } from '../src/bot/alerts.js';
import { DEFAULT_TEXT, buttonUrl, cleanNotify, maskKey, noticeValues, renderNotice } from '../src/bot/notify.js';
import { createProduct, createUser, closeAll, harness, mapUpstream, REAL, write, ownKey } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const BASE = 'https://shop-server.example.test';
// A stand-in for Telegram that records every call (method + body) and never sees the network.
function telegram() {
  const calls = [];
  // Stands in for the bot owner's PanelPay account: remembers orders and reports the status the test sets.
  const gateway = { key: '', orders: new Map(), created: [], busy: new Set(), checks: 0, pages: 0, pageUpi: false };
  // Stands in for the bot owner's famgateway.in account.
  const cloud = { calls: [], kept: new Map(), fail: false };
  const fam = { key: '', orders: new Map(), created: [], hooks: [], extraPaise: 0, checks: 0, fail: null, throws: null };   // `fail` = { status, body }: what a question about an order is answered with
  const f = async (url, init) => {
    if (String(url).startsWith('https://famgateway.in/')) {
      const reply = body => ({ ok: true, status: 200, json: async () => body });
      if (init.headers['X-Api-Key'] !== fam.key) return reply({ status: 'error', message: 'Invalid API key' });
      if (String(url).endsWith('/api/create-order')) {
        const amount = JSON.parse(init.body).amount; const id = `fg_T${fam.orders.size + 1}`;
        const payable = (amount + fam.extraPaise / 100).toFixed(2);
        fam.orders.set(id, { order_id: id, status: 'pending', amount: amount.toFixed(2), payable_amount: payable });
        fam.created.push(amount); fam.hooks.push(JSON.parse(init.body).webhook_url);
        return reply({ status: 'success', data: { order_id: id, upi_id: 'owner@fam', amount: amount.toFixed(2), payable_amount: payable, upi_intent: `upi://pay?pa=owner@fam&am=${payable}&tr=${id}`, expires_at_ist: '01-01-2099 10:00:00' } });
      }
      fam.checks += 1;
      if (fam.throws) throw fam.throws;   // the question never gets an answer: a timeout or a broken connection
      if (fam.fail) return { ok: false, status: fam.fail.status, json: async () => fam.fail.body };
      return reply({ status: 'success', data: fam.orders.get(new URL(String(url)).searchParams.get('order_id')) ?? { status: 'not_found' } });
    }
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
    // Stands in for the owner's Cloudinary account: keeps what is uploaded and forgets what is erased.
    if (String(url).startsWith('https://api.cloudinary.com/')) {
      const sent = Object.fromEntries([...init.body]); const action = String(url).split('/').pop();
      cloud.calls.push({ action, url: String(url), public_id: sent.public_id, signed: Boolean(sent.signature && sent.api_key === 'cloud-key' && sent.timestamp), secret: JSON.stringify(sent).includes('cloud-secret') });
      if (cloud.fail) return { ok: false, status: 500, json: async () => ({ error: { message: 'Upload failed' } }) };
      if (action === 'destroy') { cloud.kept.delete(sent.public_id); return { ok: true, status: 200, json: async () => ({ result: 'ok' }) }; }
      cloud.kept.set(sent.public_id, sent.file.size);
      return { ok: true, status: 200, json: async () => ({ public_id: sent.public_id, secure_url: `https://res.cloudinary.com/demo-cloud/image/upload/v1/${sent.public_id}.jpg` }) };
    }
    if (String(url).startsWith('https://provider.example/') && f.provider) return f.provider(String(url), init);   // stands in for the real shop's API
    const method = String(url).split('/').pop();
    calls.push({ method, token: String(url).split('/bot')[1].split('/')[0], body: init?.body instanceof FormData ? Object.fromEntries([...init.body].map(([k, v]) => [k, k === 'reply_markup' ? JSON.parse(v) : v])) : init?.body ? JSON.parse(init.body) : null });
    // f.refuse answers one call the way Telegram refuses it ({ error_code, description }); nothing set = every call goes through.
    const refused = f.refuse?.(method, calls.at(-1).body);
    if (refused) return { ok: false, status: refused.error_code, json: async () => ({ ok: false, ...refused }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' } : method === 'sendPhoto' && f.photoId ? { photo: [{ file_id: 'small' }, { file_id: f.photoId }] } : true }) };
  };
  f.calls = calls; f.of = method => calls.filter(c => c.method === method); f.gateway = gateway; f.fam = fam; f.cloud = cloud;
  return f;
}
// The newest message the bot sent the customer as a message of its own (results never edit the pressed bubble).
const said = t => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body;
const signIn = async (api, username) => {
  const token = (await api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
  const auth = r => r.set('Authorization', `Bearer ${token}`);
  return { get: path => auth(api.get(path)), post: (path, body = {}) => auth(api.post(path)).send(body), del: path => auth(api.delete(path)) };
};
// The main admin has set a default bot price on every plan made here (the smallest one, so it is lifted to the owner's cost). A plan
// with no default gets no price at all (owner's rule 2026-12-31); that rule has its own test in bot-shop.test.js.
const adminSetsBotDefaults = pool => pool.query(`CREATE FUNCTION test_bot_default() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.bot_price_paise := COALESCE(NEW.bot_price_paise,1); RETURN NEW; END';
  CREATE TRIGGER test_bot_default BEFORE INSERT ON product_plans FOR EACH ROW EXECUTE FUNCTION test_bot_default()`);
async function hostedBot(name = 'Raj Keys', env = {}) {
  const fetcher = telegram();
  const h = await harness({ fetcher, env: { PUBLIC_URL: BASE, SPIN_DELAY_MS: '0', CLOUDINARY_URL: 'cloudinary://cloud-key:cloud-secret@demo-cloud', ...env } });
  await createUser(h.agent, 'bot_owner', { startingBalance: '10' });
  await adminSetsBotDefaults(h.pool);
  const product = await createProduct(h.agent, { price: '2.00', name: 'Windows Key' });
  const plan = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const as = await signIn(h.api, 'bot_owner');
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name, token: TOKEN, adminId: '8200000001', idempotencyKey: 'run-buy-01' }).expect(201)).body.bot;
  // Load products needs an API key; these bots use this shop's own.
  await as.post(`/api/me/hosting/bots/${bot.id}/ctl/settings`, { values: { store_api_key: await ownKey(as) } }).expect(200);
  const secret = fetcher.of('setWebhook')[0].body.secret_token;
  await h.pool.query('UPDATE hosted_bots SET wide_messages=false WHERE id=$1', [bot.id]);   // exact wording below; the width line has its own test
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
plain("a button style redraws only letters and digits, in the owner's four example styles and the others", () => {
  assert.equal(fontText('Product 1', 'bold_small_caps'), '𝐏ʀᴏᴅᴜᴄᴛ 𝟏');
  assert.equal(fontText('Product 1', 'sans_bold_caps'), '𝗣𝗥𝗢𝗗𝗨𝗖𝗧 𝟭');
  assert.equal(fontText('Product 1', 'bold_italic'), '𝑷𝒓𝒐𝒅𝒖𝒄𝒕 𝟏');
  assert.equal(fontText('Product 1', 'sans_bold_italic_caps'), '𝙋𝙍𝙊𝘿𝙐𝘾𝙏 𝟭');
  assert.equal(fontText('Product 1', 'bold'), '𝐏𝐫𝐨𝐝𝐮𝐜𝐭 𝟏');
  assert.equal(fontText('Product 1', 'sans_bold'), '𝗣𝗿𝗼𝗱𝘂𝗰𝘁 𝟭');
  assert.equal(fontText('Product 1', 'small_caps'), 'ᴘʀᴏᴅᴜᴄᴛ 1');
  assert.equal(fontText('Product 1', 'mono'), '𝙿𝚛𝚘𝚍𝚞𝚌𝚝 𝟷');
  assert.equal(fontText('Product 1', 'none'), 'Product 1'); assert.equal(fontText('Product 1', 'no-such-style'), 'Product 1');
  // Emojis, ₹, arrows and keycap emojis stay as typed; every word starts with its own capital.
  assert.equal(fontText('🛍️ Shop Now ↗', 'bold_small_caps'), '🛍️ 𝐒ʜᴏᴘ 𝐍ᴏᴡ ↗');
  assert.equal(fontText('1️⃣ ₹50', 'sans_bold_caps'), '1️⃣ ₹𝟱𝟬');
  // Only the names change: where a button leads stays untouched.
  const body = { chat_id: 1, reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'menu', style: 'danger' }, { text: 'Open', url: 'https://t.me/Back' }]] } };
  assert.deepEqual(fontButtons(body, 'sans_bold_caps').reply_markup.inline_keyboard, [[{ text: '𝗕𝗔𝗖𝗞', callback_data: 'menu', style: 'danger' }, { text: '𝗢𝗣𝗘𝗡', url: 'https://t.me/Back' }]]);
  assert.equal(fontButtons(body, 'none'), body);
  const noButtons = { chat_id: 1, text: 'Back' }; assert.equal(fontButtons(noButtons, 'bold'), noButtons);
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

test('a product opens in the standard look until its owner designs it; then every plan button carries the owner\'s own name', async () => {
  const t = await hostedBot();
  const plan = t.product.plans[0];
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/products/load`).expect(200);
  await t.update(t.text('/start')).expect(200);
  const last = () => t.fetcher.of('editMessageText').at(-1).body;
  const buttons = () => last().reply_markup.inline_keyboard.map(row => row.map(b => [b.text, b.callback_data]));
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  const label = /✅ <b>(.+)<\/b>/.exec(last().text)[1];
  assert.equal(last().text, `🔑 <b>WINDOWS KEY</b>\n━━━━━━━━━━━━━━━\n\n📊 <b>PLANS &amp; PRICING:</b>\n━━━━━━━━━━━━━━━\n\n✅ <b>${label}</b>\n— 💰 Price: ₹50.00\n\n🎯 <b>SELECT YOUR PLAN:</b>\n━━━━━━━━━━━━━━━`);
  assert.deepEqual(buttons(), [[[`${label} — ₹50.00`, `plan:${plan.id}`]], [['Back', 'shop']]]);
  // The owner's own Product screen: text, plan button and Back.
  const design = `/api/me/hosting/bots/${t.bot.id}/ctl/design`;
  await t.as.post(design, { screens: { product: { text: '<b>{product}</b>\n{plans}\nPick one:', rows: [[{ id: 'plan', label: '🔥 Buy {plan} ({price})', color: 'blue' }], [{ id: 'back', label: 'All products', color: 'none' }]] } } }).expect(200);
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  assert.equal(last().text, `<b>Windows Key</b>\n✅ <b>${label}</b>\n— 💰 Price: ₹50.00\n\nPick one:`);
  assert.deepEqual(buttons(), [[[`🔥 Buy ${label} (₹50.00)`, `plan:${plan.id}`]], [['All products', 'shop']]]);
  // A plan button without {plan} is refused, so two plans can never look the same.
  const refused = await t.as.post(design, { screens: { product: { text: 'x', rows: [[{ id: 'plan', label: 'Buy', color: 'blue' }], [{ id: 'back', label: 'Back', color: 'red' }]] } } }).expect(400);
  assert.match(JSON.stringify(refused.body), /Keep \{plan\} in the name/);
});
test('the shop shows only plans the seller priced, at this customer\'s price; banned customers are blocked', async () => {
  const t = await hostedBot();
  await t.pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1', [t.bot.id]);   // the default prices the saved API key brought are taken off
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

test('a bot that never loaded or priced a product does not list it, even when the main shop has it under maintenance', async () => {
  const t = await hostedBot();
  await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [t.product.id]);
  await t.pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [t.product.id]);
  await t.pool.query('DELETE FROM bot_plan_prices WHERE bot_id=$1', [t.bot.id]);
  await t.pool.query('DELETE FROM bot_products WHERE bot_id=$1', [t.bot.id]);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('shop')).expect(200);
  const markup = JSON.stringify(t.fetcher.of('editMessageText').at(-1).body.reply_markup);
  assert.equal(markup.includes(`pm:${t.product.id}`), false);
});

test('a product this bot sells that is disabled in the main shop shows as a maintenance button', async () => {
  const t = await hostedBot();
  await t.pool.query('INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise,reseller_price_paise) VALUES ($1,$2,5000,0) ON CONFLICT(bot_id,plan_id) DO UPDATE SET price_paise=5000', [t.bot.id, t.product.plans[0].id]);
  await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [t.product.id]);
  await t.pool.query('UPDATE product_plans SET disabled=true WHERE product_id=$1', [t.product.id]);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('shop')).expect(200);
  const markup = JSON.stringify(t.fetcher.of('editMessageText').at(-1).body.reply_markup);
  assert.equal(markup.includes(`pm:${t.product.id}`), true);
  assert.equal(markup.includes('🛠️'), true);
  assert.equal(markup.includes('maintenance'), false);   // owner's rule: no word after the name, the button stays short
});

test("the owner's one button style from Design redraws every button name of the bot, and nothing else", async () => {
  const t = await hostedBot();
  const font = `/api/me/hosting/bots/${t.bot.id}/ctl/design/button-font`;
  const names = () => t.fetcher.of('sendMessage').at(-1).body.reply_markup.inline_keyboard.flat();
  await t.update(t.text('/start')).expect(200);
  const before = names();
  assert.equal(before[0].text, 'Shop Now');
  const view = async () => (await t.as.get(`/api/me/hosting/bots/${t.bot.id}/ctl/design`).expect(200)).body;
  assert.equal((await view()).button_font, 'none'); assert.equal((await view()).button_fonts.includes('sans_bold_caps'), true);
  assert.equal((await t.as.post(font, { font: 'sans_bold_caps' }).expect(200)).body.button_font, 'sans_bold_caps');
  assert.equal((await view()).button_font, 'sans_bold_caps');
  await t.update(t.text('/start')).expect(200);
  const after = names();
  assert.equal(after[0].text, '𝗦𝗛𝗢𝗣 𝗡𝗢𝗪');
  assert.deepEqual(after.map(b => b.callback_data ?? b.url), before.map(b => b.callback_data ?? b.url));   // every button still does its own job
  assert.equal(t.fetcher.of('sendMessage').at(-1).body.text, t.fetcher.of('sendMessage').at(-2).body.text);   // the message itself is untouched
  // The products of the Shop are buttons too.
  await t.update(t.press('shop')).expect(200);
  assert.equal(t.fetcher.of('editMessageText').at(-1).body.reply_markup.inline_keyboard.flat().every(b => !/[A-Za-z0-9]/.test(b.text)), true);
  await t.as.post(font, { font: 'none' }).expect(200);
  await t.update(t.text('/start')).expect(200);
  assert.equal(names()[0].text, 'Shop Now');
  await t.as.post(font, { font: 'comic' }).expect(400);
  await t.as.post(font, {}).expect(400);
});

test("the owner's one Design setting puts every product on a half line or every product on a full line, maintenance ones included", async () => {
  const t = await hostedBot();
  for (const name of ['Second Key', 'Third Key', 'Fourth Key']) {
    const extra = await createProduct(t.agent, { price: '2.00', name });
    await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [extra.id]);   // shown as maintenance buttons
    await t.pool.query('INSERT INTO bot_products(bot_id,product_id) VALUES ($1,$2)', [t.bot.id, extra.id]);   // the bot has them
  }
  const widths = async () => {
    await t.update(t.press('shop')).expect(200);
    return t.fetcher.of('editMessageText').at(-1).body.reply_markup.inline_keyboard.slice(0, -1).map(row => row.length);   // without the Back row
  };
  await t.update(t.text('/start')).expect(200);
  // Owner's rule (2026-12-30): a bot starts on Half line, and nothing moves a product to a full line by itself.
  assert.deepEqual(await widths(), [2, 2]);
  const line = `/api/me/hosting/bots/${t.bot.id}/ctl/design/products-line`;
  await t.as.post(line, { layout: 'auto' }).expect(400);   // there is no automatic layout
  assert.equal((await t.as.post(line, { layout: 'full' }).expect(200)).body.products_layout, 'full');
  assert.equal((await t.as.post(line, { layout: 'half' }).expect(200)).body.products_layout, 'half');
  const half = await widths(); const count = half.reduce((a, b) => a + b, 0);
  assert.equal(count >= 3, true);
  assert.deepEqual(half, count % 2 ? [...Array((count - 1) / 2).fill(2), 1] : Array(count / 2).fill(2));   // half line, two side by side
  assert.equal((await t.as.post(line, { full: true }).expect(200)).body.products_full_line, true);
  assert.deepEqual(await widths(), Array(count).fill(1));
  const view = (await t.as.get(`/api/me/hosting/bots/${t.bot.id}/ctl/design`).expect(200)).body;
  assert.equal(view.products_full_line, true);
  assert.deepEqual(view.screens.find(s => s.id === 'shop').sample_rows.map(row => row.length), [1, 1, 1, 1]);   // the bot's own products
  await t.as.post(line, { full: false }).expect(200);
  assert.deepEqual(await widths(), half);
  await t.as.post(line, { full: 'yes' }).expect(400);
  await t.as.post(line, {}).expect(400);
});

test('a product switched off in the main shop shows as under maintenance in the bot and cannot be bought', async () => {
  const t = await hostedBot();
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/products/load`).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1', [t.bot.id]);
  const last = () => t.fetcher.of('editMessageText').at(-1).body;
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  assert.match(last().text, /PLANS &amp; PRICING/); assert.doesNotMatch(last().text, /Stock:/); assert.match(last().text, /Price: ₹50\.00/);   // loaded at the seller's shop price: $2.00 x ₹25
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
  assert.deepEqual((await t.as.get(`/api/me/hosting/bots/${t.bot.id}/broadcast`).expect(200)).body, { state: 'done', total: 1, sent: 1, failed: 0, blocked: 0, max_buttons: 2, button_colors: ['red', 'green', 'blue', 'yellow'], can_test: true, emoji_tokens: true, text_styles: true });
  assert.equal(sale[0].body.reply_markup, undefined);   // no buttons were asked for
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
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay', pay_link: '1' } }).expect(200);
  await t.update(t.press('addbal')).expect(200);
  assert.deepEqual(last('editMessageText').reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['₹10', '₹20'], ['₹50', '₹100'], ['₹200', '₹500'], ['Custom Amount (INR)'], ['Back']]);
  // ₹50: an order for exactly 50.00 on the owner's account, shown as a QR picture to scan (not a link).
  await t.update(t.press('amt:50')).expect(200);
  assert.equal(gw.created[0].amount, '50.00');
  const pay = last('sendPhoto');
  assert.match(pay.caption, /Total Amount: <b>₹50\.00<\/b>/); assert.match(pay.caption, /Ref ID: <code>ord_T1<\/code>/); assert.match(pay.caption, /Scan this UPI QR/);
  assert.deepEqual([...new Uint8Array(await pay.photo.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);   // a PNG picture
  // Owner's rule: under a QR only the Pay by link button (the gateway's own page), the payment is checked by itself, and the QR is good for five minutes.
  assert.deepEqual(pay.reply_markup.inline_keyboard, [[{ text: 'Pay by link ↗', url: 'https://pay.example.test/ord_T1', style: 'success' }]]); assert.match(pay.caption, /verified automatically/); assert.match(pay.caption, /expire in 5 minutes/);
  const depositId = (await t.pool.query('SELECT id FROM bot_deposits ORDER BY created_at DESC LIMIT 1')).rows[0].id;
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
  assert.match(last('sendMessage').text, /paused/); assert.equal(gw.created.length, 2);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { payment_maintenance: '0', fampay_api_key: 'wrong-key' } }).expect(200);
  await t.update(t.press('amt:10')).expect(200);
  assert.match(last('sendMessage').text, /not set up in this shop yet/); assert.equal(gw.created.length, 2);
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_events WHERE bot_id=$1 AND line LIKE 'Add Balance failed%'", [t.bot.id])).rows[0].n, '1');
});

test('when the admin switches FamGateway on for a bot, PanelPay is hidden and Add Balance goes through the owner\'s FamGateway key', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const last = method => t.fetcher.of(method).at(-1).body;
  const wallet = async () => (await t.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1', [t.bot.id])).rows[0].wallet_paise;
  await t.update(t.text('/start')).expect(200);
  // Normally: PanelPay only. The FamGateway key is neither shown nor accepted.
  await t.as.post(`${base}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  let seen = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.equal(seen.famgateway, false); assert.ok('fampay_api_key' in seen.settings); assert.ok(!('famgateway_api_key' in seen.settings));
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(400);
  // A PanelPay payment is opened before the switch.
  await t.update(t.press('amt:20')).expect(200);
  assert.equal(gw.created.length, 1);
  // Only the main admin can switch; a seller cannot.
  await t.as.post(`/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(403);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  assert.equal((await t.agent.get('/api/admin/hosted-bots').expect(200)).body.data[0].famgateway, true);
  // Now: FamGateway only. PanelPay keys are hidden and refused; no FamGateway key yet = customers cannot pay.
  seen = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.equal(seen.famgateway, true); assert.equal(seen.settings.famgateway_api_key, '');
  assert.ok(!('fampay_api_key' in seen.settings)); assert.ok(!('paytm_gateway_api_key' in seen.settings)); assert.ok(!('payment_provider' in seen.settings));
  await t.as.post(`${base}/ctl/settings`, { values: { fampay_api_key: 'x' } }).expect(400);
  // Hidden = gone: the PanelPay details are erased and its unpaid payment is closed.
  const kept = async () => (await t.pool.query('SELECT settings FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0].settings;
  assert.ok(!('fampay_api_key' in await kept())); assert.ok(!('payment_provider' in await kept()));
  assert.deepEqual((await t.pool.query('SELECT status,gateway FROM bot_deposits WHERE bot_id=$1', [t.bot.id])).rows, [{ status: 'expired', gateway: 'panelpay' }]);
  await t.update(t.press('addbal')).expect(200);
  assert.match(last('editMessageText').text, /not set up in this shop yet/);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key', pay_link: '1' } }).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/settings`).expect(200)).body.settings.famgateway_api_key, '••••••••-key');
  // ₹50 goes to famgateway.in with the owner's key, never to PanelPay; the gateway asks for ₹50.03, shown as a QR.
  fam.extraPaise = 3;
  await t.update(t.press('amt:50')).expect(200);
  assert.deepEqual(fam.created, [50]); assert.equal(gw.created.length, 1);
  const pay = last('sendPhoto');
  assert.match(pay.caption, /Total Amount: <b>₹50\.03<\/b>/); assert.match(pay.caption, /Ref ID: <code>fg_T1<\/code>/); assert.match(pay.caption, /Pay exactly <b>₹50\.03<\/b>/);
  const depositId = (await t.pool.query("SELECT id FROM bot_deposits WHERE gateway='famgateway'")).rows[0].id;
  assert.deepEqual(pay.reply_markup.inline_keyboard.map(r => r.map(b => [b.text, b.url])), [[['Pay by link ↗', 'https://famgateway.in/pay.php?order_id=fg_T1']]]);   // only Pay by link sits under the QR, and it opens the gateway's own page
  // Not paid yet, a reply that only calls itself "success" (no status on the order, no reference), or a wrong amount: nothing is added.
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.equal(await wallet(), '0');
  fam.orders.get('fg_T1').status = undefined;
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.equal(await wallet(), '0');
  Object.assign(fam.orders.get('fg_T1'), { utr: '428712345678', payable_amount: '5.00' });
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.equal(await wallet(), '0');
  // Paid: credited once with what was really paid.
  fam.orders.get('fg_T1').payable_amount = '50.03';
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(await wallet(), '5003');
  await t.app.locals.botRuntime.sweep();
  await t.update(t.press(`dep:${depositId}`)).expect(200);
  assert.equal(await wallet(), '5003');
  // The PanelPay payment opened before the switch is never confirmed: PanelPay does not work for this bot any more.
  gw.orders.get('ord_T1').status = 'captured';
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(await wallet(), '5003');
  // A wrong FamGateway key is reported to the owner, never credited.
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'wrong-key' } }).expect(200);
  await t.update(t.press('amt:10')).expect(200);
  assert.match(last('editMessageText').text, /not set up in this shop yet/); assert.equal(fam.created.length, 1);
  // Switched back: the FamGateway key is erased, and PanelPay has no key until the owner types it again.
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: false }).expect(200);
  assert.ok(!('famgateway_api_key' in await kept())); assert.ok(!('fampay_api_key' in await kept()));
  await t.update(t.press('amt:10')).expect(200);
  assert.match(last('editMessageText').text, /not set up in this shop yet/);
  assert.equal(gw.created.length, 1); assert.equal(fam.created.length, 1);
  await t.as.post(`${base}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key' } }).expect(200);
  await t.update(t.press('amt:10')).expect(200);
  assert.equal(gw.created.length, 2); assert.equal(fam.created.length, 1);
});

test('a picked plan offers Pay with Wallet and Pay with UPI; UPI shows a QR for the exact price and a short wallet is refused', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const last = method => t.fetcher.of(method).at(-1).body;
  const planId = t.product.plans[0].id;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);   // the plan costs the bot owner ₹30, under the prices below
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press(`plan:${planId}`)).expect(200);
  const screen = last('editMessageText');
  assert.match(screen.text, /WINDOWS KEY/); assert.match(screen.text, /Your total: <b>₹40\.00<\/b>/); assert.match(screen.text, /Choose a payment method:/);
  const payWallet = screen.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(payWallet, new RegExp(`^buy:${planId}:[0-9a-f]{12}$`));
  assert.deepEqual(screen.reply_markup.inline_keyboard.map(r => r.map(b => [b.text, b.callback_data])),
    [[['Pay with Wallet (₹40.00)', payWallet]], [['Pay with UPI (INR)', `payu:${planId}`]], [['Back', `prod:${t.product.id}`]]]);
  // Wallet with too little money: refused, nothing is taken.
  await t.update(t.press(payWallet)).expect(200);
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
  assert.equal(last('sendMessage').reply_markup.inline_keyboard[0][0].url, 'https://pay.example.test/ord_T2');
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
  assert.match(t.fetcher.of('sendMessage').at(-1).body.text, /could not be started/);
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
  assert.match(t.fetcher.of('sendMessage').at(-1).body.text, /slightly different amount/);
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
  // It is in the wallet at once, with a line in the wallet history; money from before that rule stays as it was and is shown.
  assert.deepEqual([(await user(t.from.id)).wallet_paise, (await user(t.from.id)).ref_balance_paise], ['200', '0']);
  assert.deepEqual((await t.pool.query('SELECT delta_paise,note FROM bot_wallet_lines WHERE bot_id=$1', [t.bot.id])).rows, [{ delta_paise: '200', note: 'Referral commission' }]);
  await t.update(t.press('ref')).expect(200);
  assert.match(last('editMessageText').text, /Earned: ₹2\.00/); assert.doesNotMatch(last('editMessageText').text, /Ref balance/);
  await t.pool.query('UPDATE bot_users SET ref_balance_paise=700 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  await t.update(t.press('ref')).expect(200);
  assert.match(last('editMessageText').text, /Ref balance: ₹7\.00/);
  await t.pool.query('UPDATE bot_users SET ref_balance_paise=0,wallet_paise=0 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);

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

test('the bot admin messages one customer: Message User, the Telegram ID, then any message, which is copied only to that customer', async () => {
  const t = await hostedBot();
  const admin = person(ADMIN);
  const media = (id, extra) => ({ message: { message_id: id, chat: { id: ADMIN.id, type: 'private' }, from: ADMIN, ...extra } });
  const sentTo = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id);
  const copies = () => t.fetcher.of('copyMessage').map(c => c.body);
  await t.update(t.text('/start')).expect(200);
  await t.update(admin.text('/start')).expect(200);
  await t.update(admin.press('adm')).expect(200);
  assert.ok(t.fetcher.calls.at(-1).body.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'admm' && b.text === 'Message User'));
  // An ID that is not a customer of this bot is refused and asked again.
  await t.update(admin.press('admm')).expect(200);
  await t.update(admin.text('999')).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /No customer of this bot matches/);
  await t.update(admin.text(String(t.from.id))).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, new RegExp(`Type the message for <b>Asha</b> \\(<code>${t.from.id}</code>\\)`));
  // A forwarded video: nothing goes out before Send, then exactly that message goes to that one customer.
  await t.update(media(61, { video: { file_id: 'V9' }, caption: 'For you', forward_origin: { type: 'user' } })).expect(200);
  const confirm = sentTo(ADMIN.id).at(-1).body;
  assert.match(confirm.text, /CONFIRM MESSAGE[\s\S]*Goes only to <b>Asha<\/b>[\s\S]*The video you just sent[\s\S]*with its caption/);
  assert.equal(confirm.reply_markup.inline_keyboard[0][0].callback_data, `ams:${t.from.id}:61`);
  assert.equal(copies().length, 0);
  await t.update(admin.press(`ams:${t.from.id}:61`)).expect(200);
  assert.deepEqual(copies(), [{ chat_id: t.from.id, from_chat_id: ADMIN.id, message_id: 61 }]);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_broadcasts WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
  // Typed text works the same way, from the user's own card.
  await t.update(admin.press(`amu:${t.from.id}`)).expect(200);
  await t.update(media(62, { text: 'Hello Asha' })).expect(200);
  await t.update(admin.press(`ams:${t.from.id}:62`)).expect(200);
  assert.deepEqual(copies().at(-1), { chat_id: t.from.id, from_chat_id: ADMIN.id, message_id: 62 });
  // A customer pressing a made-up Send button sends nothing, and neither does a Send for someone who is not a customer.
  await t.update(t.press(`ams:${ADMIN.id}:5`)).expect(200);
  await t.update(admin.press('ams:999:62')).expect(200);
  assert.equal(copies().length, 2);
});

test('a photo or video sent to the bot after the Broadcast button is copied once to every customer, and a video sent at any other time is not', async () => {
  const t = await hostedBot();
  const admin = person(ADMIN);
  const media = (id, extra) => ({ message: { message_id: id, chat: { id: ADMIN.id, type: 'private' }, from: ADMIN, ...extra } });
  const sentTo = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id);
  const rows = async () => (await t.pool.query('SELECT body,copy_chat_id,copy_message_id FROM bot_broadcasts WHERE bot_id=$1 ORDER BY created_at', [t.bot.id])).rows;
  await t.update(t.text('/start')).expect(200);
  await t.update(admin.text('/start')).expect(200);
  // A video outside a broadcast is the How To Buy video offer, as before: nothing is queued.
  await t.update(media(41, { video: { file_id: 'V0' } })).expect(200);
  await t.update(admin.press('abs')).expect(200);
  assert.equal((await rows()).length, 0);
  // Broadcast button, then a forwarded video with a caption: confirm, and every customer gets a copy of that message.
  await t.update(admin.press('admb')).expect(200);
  await t.update(media(42, { video: { file_id: 'V1' }, caption: 'New panel', forward_origin: { type: 'user' } })).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /Goes to <b>2<\/b> customers[\s\S]*The video you just sent[\s\S]*with its caption/);
  assert.equal((await rows()).length, 0);
  await t.update(admin.press('abs')).expect(200);
  await t.update(admin.press('abs')).expect(200);   // a second press sends nothing more
  assert.deepEqual(await rows(), [{ body: '', copy_chat_id: String(ADMIN.id), copy_message_id: '42' }]);
  await t.app.locals.botRuntime.sweep();
  const copies = t.fetcher.of('copyMessage').map(c => c.body);
  assert.deepEqual(copies.map(c => c.chat_id).sort(), [t.from.id, ADMIN.id].sort());
  assert.ok(copies.every(c => c.from_chat_id === ADMIN.id && c.message_id === 42));
  // A photo works the same way; typed text after it replaces it, so only the text goes out.
  await t.update(admin.press('admb')).expect(200);
  await t.update(media(43, { photo: [{ file_id: 'P1' }] })).expect(200);
  assert.match(sentTo(ADMIN.id).at(-1).body.text, /The photo you just sent/);
  await t.update(admin.press('admb')).expect(200);
  await t.update(admin.text('Only text')).expect(200);
  await t.update(admin.press('abs')).expect(200);
  assert.deepEqual((await rows()).at(-1), { body: 'Only text', copy_chat_id: null, copy_message_id: null });
});

const sellerCents = async t => Number((await t.pool.query("SELECT balance_cents FROM users WHERE username='bot_owner'")).rows[0].balance_cents);
const confirmButton = body => body.reply_markup.inline_keyboard[0][0].callback_data;

plain('a coupon takes its percent off the price', () => {
  assert.equal(couponPricePaise(12000, 10), 10800); assert.equal(couponPricePaise(999, 15), 849); assert.equal(couponPricePaise(5000, 100), 0); assert.equal(couponPricePaise(5000, 0), 5000);
});

test('Your stock: keys the bot owner uploaded for a shop plan are sold first and cost the owner nothing; when none is left the key is ordered from the shop; View keys lists keys in stock first, then the sold ones with their buyer', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const sent = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text;
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  const keys = `${base}/ctl/own/plans/${planId}/keys`, history = `${base}/ctl/own/plans/${planId}/history`;
  const stock = async () => { const body = (await t.as.get(`${base}/ctl/products`).expect(200)).body; assert.equal(body.key_history, true); return body.products.find(p => p.pid === t.product.id).plans[0].stock; };
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  assert.equal(await stock(), 0);
  assert.deepEqual((await t.as.post(keys, { keys: ['MINE-1', 'MINE-2'], dup_alert: true }).expect(201)).body, { added: 2, skipped: 0, stock: 2 });
  assert.equal(await stock(), 2);
  // A plan that is not in this bot's shop takes no keys.
  await t.as.post(`${base}/ctl/own/plans/11111111-1111-4111-8111-111111111111/keys`, { keys: ['X'] }).expect(404);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const buy = async () => { await t.update(t.press(`plan:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200); return sent(); };
  // The first two sales give the owner's own keys, oldest first: the customer pays, the owner's shop wallet ($9) is not touched.
  assert.match(await buy(), /🔑 Key: <code>MINE-1<\/code>/);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 900);
  assert.match(await buy(), /🔑 Key: <code>MINE-2<\/code>/);
  assert.equal(await walletOf(t, t.from.id), 26000); assert.equal(await sellerCents(t), 900); assert.equal(await stock(), 0);
  // None left: the very next sale is ordered from the shop as before, at the owner's price ($2), and the customer sees the same message.
  assert.match(await buy(), /^✅ Payment Successful!\n\n🎮 Game: [^\n]+\n\n⏳ Duration: [^\n]+\n\n📦Quantity :1\n\n🔑 Key: <code>KEY-1<\/code>/);
  assert.equal(await walletOf(t, t.from.id), 14000); assert.equal(await sellerCents(t), 700);
  assert.deepEqual((await t.pool.query('SELECT own_stock FROM bot_purchases WHERE bot_id=$1 ORDER BY created_at', [t.bot.id])).rows.map(r => r.own_stock), [true, true, false]);
  // View keys: keys in stock on top (oldest first), sold keys under them (newest sale first) with when and who.
  await t.as.post(keys, { keys: ['MINE-3', 'MINE-4'], dup_alert: true }).expect(201);
  const seen = (await t.as.get(history).expect(200)).body;
  assert.deepEqual([seen.available, seen.sold, seen.total, seen.page, seen.limit], [2, 2, 4, 1, 20]);
  assert.deepEqual(seen.keys.map(k => [k.key, k.sold]), [['MINE-3', false], ['MINE-4', false], ['MINE-2', true], ['MINE-1', true]]);
  const sold = seen.keys[3];
  assert.deepEqual([sold.user_id, sold.name, sold.username, sold.price, sold.paid_by], ['555000111', 'Asha', 'asha_k', 120, 'wallet']);
  assert.ok(Date.now() - new Date(sold.sold_at).getTime() < 60000);
  assert.equal(seen.keys[0].sold_at, undefined);
  // A page at a time.
  const second = (await t.as.get(`${history}?page=2&limit=3`).expect(200)).body;
  assert.deepEqual([second.keys.map(k => k.key), second.total, second.page], [['MINE-1'], 4, 2]);
  // A sold key is a duplicate for the Duplicate alert, and only an unsold key can be removed.
  assert.deepEqual((await t.as.post(keys, { keys: ['mine-1'], dup_alert: true }).expect(200)).body.duplicates, [{ key: 'mine-1', kind: 'stock', where: 'Already in Windows Key — 1 Day (sold)' }]);
  await t.as.del(`${keys}/${sold.id}`).expect(409);
  await t.as.del(`${keys}/${seen.keys[0].id}`).expect(204);
  assert.equal(await stock(), 1);
  // Sold keys can be cleared from the list, one or all after an explicit yes; a key in stock is not touched and the buyer keeps the key.
  const soldPath = `${base}/ctl/own/plans/${planId}/sold`;
  await t.as.del(`${soldPath}/${seen.keys[1].id}`).expect(409);   // MINE-4 is still in stock
  await t.as.del(`${soldPath}/${sold.id}`).expect(204);
  await t.as.del(`${soldPath}/${sold.id}`).expect(409);
  assert.deepEqual((await t.as.get(history).expect(200)).body.keys.map(k => [k.key, k.sold]), [['MINE-4', false], ['MINE-2', true]]);
  await t.as.del(soldPath).expect(400);
  assert.deepEqual((await t.as.del(`${soldPath}?all=yes`).expect(200)).body, { removed: 1 });
  const left = (await t.as.get(history).expect(200)).body;
  assert.deepEqual([left.available, left.sold, left.clear_sold, left.keys.map(k => k.key)], [1, 0, true, ['MINE-4']]);
  assert.deepEqual((await t.pool.query("SELECT key_text FROM bot_purchases WHERE bot_id=$1 AND status='completed' ORDER BY created_at", [t.bot.id])).rows.map(r => r.key_text), ['MINE-1', 'MINE-2', 'KEY-1']);
  assert.equal((await t.as.get(`${base}/ctl/products`).expect(200)).body.products.find(p => p.pid === t.product.id).plans[0].sold, 3);
});

test('Pay with Wallet takes the price once, delivers a key from own stock through the owner\'s account, and refunds when no key can be given', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const planId = t.product.plans[0].id;
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // There is no Confirm step: the plan screen's own Pay with Wallet button buys, and carries a one-time code.
  await t.update(t.press(`plan:${planId}`)).expect(200);
  assert.doesNotMatch(lastEdit().text, /CONFIRM/); assert.match(lastEdit().text, /Choose a payment method/); assert.match(lastEdit().text, /Your total: <b>₹120\.00/);
  assert.match(lastEdit().reply_markup.inline_keyboard[0][0].text, /^Pay with Wallet/);
  const confirm = confirmButton(lastEdit());
  assert.match(confirm, new RegExp(`^buy:${planId}:[0-9a-f]{12}$`));
  assert.equal(await walletOf(t, t.from.id), 50000);
  // One press: ₹120 leaves the customer's wallet, the owner's wallet ($9 after paying for hosting) pays the owner's price ($2), the key arrives.
  await t.update(t.press(confirm)).expect(200);
  // The key comes in the next message, in the owner's own wording, with the key in mono style so a tap copies it.
  assert.match(lastEdit().text, /Paid ₹120\.00 from your wallet/); assert.match(lastEdit().text, /New balance: ₹380\.00/); assert.equal(lastEdit().reply_markup, undefined);
  assert.match(t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.text,
    /^✅ Payment Successful!\n\n🎮 Game: [^\n]+\n\n⏳ Duration: [^\n]+\n\n📦Quantity :1\n\n🔑 Key: <code>KEY-1<\/code>\n\n🧾 Order: #\d+\n\n🙏 Thank you for your purchase!$/);
  // Owner's rule (2026-12-22): the key message is a new message with no button under it.
  assert.equal(t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id).at(-1).body.reply_markup, undefined);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 700);
  // Pressing the same button again buys nothing more: the plan is just shown again.
  await t.update(t.press(confirm)).expect(200);
  assert.match(lastEdit().text, /Choose a payment method/);
  await t.update(t.press(`buy:${planId}:`)).expect(200);
  assert.equal(await walletOf(t, t.from.id), 38000); assert.equal(await sellerCents(t), 700);
  // The key is under My Keys and the sale is in the owner's figures.
  await t.update(t.press('keys')).expect(200);
  assert.match(lastEdit().text, /🎮 Windows Key\n   🧾 Order #1\n   ⏳ 1 Day\n   🔑 <code>KEY-1<\/code>\n   💰 ₹120\.00 │ 📅 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
  const orders = (await t.pool.query('SELECT item,price_paise FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows;
  assert.deepEqual(orders.map(o => [o.item, Number(o.price_paise)]), [['Windows Key — 1 Day', 12000]]);
  // Profit (owner's rule 2026-12-26): the customer paid ₹120, the shop charged the bot owner $2 = ₹50, so the owner's profit is ₹70. A later cost change does not rewrite it.
  const figures = async () => { const d = (await t.as.get(`/api/me/hosting/bots/${t.bot.id}/ctl/dashboard`).expect(200)).body; return [d.revenue_inr, d.profit_inr, d.profit_today_inr, d.profit_month_inr]; };
  assert.deepEqual(await figures(), [120, 70, 70, 70]);
  // The owner's website dashboard counts the same ₹70, in dollars at ₹25: $2.80.
  const home = (await t.as.get('/api/me/stats').expect(200)).body;
  assert.deepEqual([home.profitCents, home.profitTodayCents, home.subProfitCents, home.botProfitCents], ['280', '280', '0', '280']);
  await t.pool.query('UPDATE product_plans SET cost_cents=cost_cents+100 WHERE id=$1', [planId]);
  assert.deepEqual(await figures(), [120, 70, 70, 70]);
  await t.pool.query('UPDATE product_plans SET cost_cents=cost_cents-100 WHERE id=$1', [planId]);
  // A coupon is applied automatically, and comes back with the money when the key cannot be delivered.
  await t.pool.query("INSERT INTO bot_coupons(bot_id,code,tg_user_id,percent) VALUES ($1,'SPIN-AAAAAA',$2,10)", [t.bot.id, t.from.id]);
  await t.pool.query("UPDATE users SET balance_cents=0 WHERE username='bot_owner'");   // the owner's own wallet is empty
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Your total: <b>₹108\.00/); assert.match(lastEdit().text, /SPIN-AAAAAA/);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(said(t).text, /Out of Stock!/); assert.match(said(t).text, /Your ₹108 has been returned to your wallet\.\nPlease check back later or contact admin\./);
  assert.match(lastEdit().text, /Choose a payment method/);   // Out of Stock is a new message; the pressed bubble is not overwritten
  assert.deepEqual(said(t).reply_markup.inline_keyboard.map(r => r.map(b => b.text)), [['📞 Contact Admin']]);   // one button only
  assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal((await t.pool.query("SELECT used_at FROM bot_coupons WHERE code='SPIN-AAAAAA'")).rows[0].used_at, null);
  assert.match((await t.pool.query('SELECT line FROM bot_events WHERE bot_id=$1 ORDER BY id DESC LIMIT 1', [t.bot.id])).rows[0].line, /Your own shop wallet is too low/);
  // With money in the owner's wallet the coupon price is charged and the second key is given; then stock is empty and the next order is refunded.
  await t.pool.query("UPDATE users SET balance_cents=1000 WHERE username='bot_owner'");
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-2</code>')), 'the key came in its own message');
  assert.equal(await walletOf(t, t.from.id), 27200);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.match(said(t).text, /Out of Stock!/);
  assert.equal(await walletOf(t, t.from.id), 27200); assert.equal(await sellerCents(t), 800);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows[0].n), 2);
});

test('a UPI payment for a plan delivers its key as soon as the money arrives, once', async () => {
  const t = await hostedBot();
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const planId = t.product.plans[0].id;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);   // the plan costs the bot owner ₹30, under the prices below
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
  assert.match(got, /^✅ Payment Successful!\n\n🎮 Game: [^\n]+\n\n⏳ Duration: [^\n]+\n\n📦Quantity :1\n\n🔑 Key: <code>KEY-1<\/code>\n\n🧾 Order: #\d+\n\n🙏 Thank you for your purchase!$/);
  assert.equal(await walletOf(t, t.from.id), 0); assert.equal(await sellerCents(t), 700);
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await t.app.locals.botRuntime.sweep();
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n), 1);
});

test('a plan cheaper than ₹1 is paid by UPI with ₹1: the key is delivered and the extra stays in the wallet', async () => {
  const t = await hostedBot();
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 0.1 }).expect(200);   // the plan costs the bot owner under the price below
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 0.75, reseller_price: 0.75 }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press(`payu:${planId}`)).expect(200);
  const deposit = (await t.pool.query('SELECT * FROM bot_deposits ORDER BY created_at DESC,id LIMIT 1')).rows[0];
  assert.equal(Number(deposit.amount_paise), 100); assert.equal(deposit.plan_id, planId);
  const caption = t.fetcher.of('sendPhoto').at(-1).body.caption;
  // The Pay by link button is off until the bot owner turns it on in Payment: under this QR sits no button.
  assert.equal((await t.as.get(`${base}/ctl/settings`).expect(200)).body.settings.pay_link, '0');
  assert.equal(t.fetcher.of('sendPhoto').at(-1).body.reply_markup, undefined);
  assert.match(caption, /Total Amount: <b>₹1\.00<\/b>/); assert.match(caption, /UPI payments start at ₹1\.00, so pay exactly <b>₹1\.00<\/b>\. The extra ₹0\.25 stays in your wallet\./);
  Object.assign(fam.orders.get(deposit.gateway_order_id), { status: 'success', utr: 'UTR1', amount: '1.00', payable_amount: '1.00' });
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL'); await t.app.locals.botRuntime.payments();
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n), 1);
  assert.equal(await walletOf(t, t.from.id), 25);
});

test('a QR payment is checked by itself: only that very QR, paid with the exact amount, delivers the key, once; an unpaid QR expires after five minutes', async () => {
  const t = await hostedBot();
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);   // the plan costs the bot owner ₹30, under the prices below
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  const mine = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id);
  const keysGiven = async () => Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n);
  const sweep = async () => { await t.pool.query('UPDATE bot_deposits SET checked_at=NULL'); await t.app.locals.botRuntime.payments(); };
  const open = async () => { await t.update(t.press(`payu:${planId}`)).expect(200); return (await t.pool.query('SELECT * FROM bot_deposits ORDER BY created_at DESC,id LIMIT 1')).rows[0]; };
  await t.as.post(`${base}/ctl/settings`, { values: { pay_link: '1' } }).expect(200);   // the owner turned the Pay by link button on

  // Under the QR sits only Pay by link, which opens the gateway's own payment page (UPI apps refuse a bare UPI link opened from a website). It promises five minutes.
  const first = await open();
  const qr = t.fetcher.of('sendPhoto').at(-1).body;
  assert.deepEqual(qr.reply_markup.inline_keyboard, [[{ text: 'Pay by link ↗', url: `https://famgateway.in/pay.php?order_id=${first.gateway_order_id}`, style: 'success' }]]);
  // This server's own page for the same payment still answers.
  const linkPage = await t.api.get(`/pay/${first.id}`).expect(200);
  assert.ok(linkPage.text.includes(`href="${first.upi_link.replaceAll('&', '&amp;')}"`)); assert.match(linkPage.text, /Pay ₹40\.00/);
  // Some UPI apps refuse a payment opened from a link, so the page carries the same QR to save and scan from the gallery.
  assert.match(linkPage.text, /<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="UPI QR for ₹40\.00">/); assert.match(linkPage.text, /download="upi-qr\.png">Save QR</);
  await t.api.get('/pay/00000000-0000-4000-8000-000000000000').expect(404);
  await t.api.get('/pay/not-an-id').expect(404); assert.match(qr.caption, /expire in 5 minutes/); assert.match(qr.caption, /delivered here after payment confirmation/);
  assert.ok(new Date(first.expires_at) - Date.now() <= 5 * 60000 + 2000);
  const order = fam.orders.get(first.gateway_order_id);
  // Nobody paid: nothing is given.
  await sweep(); assert.equal(await keysGiven(), 0);
  // The reply's own "success" with no status on the order and no reference: nothing.
  order.status = undefined; await sweep(); assert.equal(await keysGiven(), 0);
  // Paid, but another amount: nothing.
  Object.assign(order, { utr: '428712345678', amount: '4.00', payable_amount: '4.00' }); await sweep(); assert.equal(await keysGiven(), 0);
  Object.assign(order, { amount: '400.00', payable_amount: '400.00' }); await sweep(); assert.equal(await keysGiven(), 0);
  // The right amount, but the gateway is talking about another order (someone else's QR): nothing.
  Object.assign(order, { amount: '40.00', payable_amount: '40.00', order_id: 'fg_OTHER' }); await sweep(); assert.equal(await keysGiven(), 0);
  // An answer with no amount at all is not trusted either.
  Object.assign(order, { order_id: first.gateway_order_id, amount: undefined, payable_amount: undefined }); await sweep(); assert.equal(await keysGiven(), 0);
  assert.equal(await walletOf(t, t.from.id), 0);
  // This very QR, the exact amount: the key arrives by itself, and checking again never gives a second one.
  Object.assign(order, { amount: '40.00', payable_amount: '40.00' }); await sweep();
  assert.equal(await keysGiven(), 1); assert.match(mine().at(-1).body.text, /Payment Successful!/);
  await sweep(); await sweep();
  assert.equal(await keysGiven(), 1); assert.equal(await walletOf(t, t.from.id), 0);

  // A second QR left unpaid: after five minutes the QR is taken away, the customer is told once, nothing is given.
  const second = await open();
  await t.pool.query("UPDATE bot_deposits SET message_id=555, expires_at=now()-interval '1 minute' WHERE id=$1", [second.id]);
  const before = mine().length;
  await sweep();
  assert.equal((await t.pool.query('SELECT status FROM bot_deposits WHERE id=$1', [second.id])).rows[0].status, 'expired');
  assert.match(mine().at(-1).body.text, /QR EXPIRED/); assert.equal(mine().length, before + 1);
  assert.match((await t.api.get(`/pay/${second.id}`).expect(404)).text, /expired/);   // the link dies with its QR
  assert.equal(t.fetcher.of('deleteMessage').at(-1).body.message_id, 555);
  await sweep(); assert.equal(mine().length, before + 1);   // told only once
  assert.equal(await keysGiven(), 1);
  // Money that reaches that very QR a little late is not lost: it is delivered, once.
  Object.assign(fam.orders.get(second.gateway_order_id), { status: 'success', utr: '428700000001' });
  await sweep(); await sweep();
  assert.equal(await keysGiven(), 2);
  // A QR that expired long ago is never asked about again, whatever the gateway says later.
  const third = await open();
  await t.pool.query("UPDATE bot_deposits SET expires_at=now()-interval '1 minute' WHERE id=$1", [third.id]);
  await sweep();
  await t.pool.query("UPDATE bot_deposits SET expires_at=now()-interval '40 minutes' WHERE id=$1", [third.id]);
  Object.assign(fam.orders.get(third.gateway_order_id), { status: 'success', utr: '428700000002' });
  await sweep();
  assert.equal(await keysGiven(), 2); assert.equal(await walletOf(t, t.from.id), 0);
});

// Owner's report (2026-12-27): a customer paid a QR and got neither the key nor a word about the payment.
test('a paid QR the gateway cannot confirm yet is never closed as unpaid: the customer is told once it is being checked, and the key arrives when the gateway answers', async () => {
  const t = await hostedBot();
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  const mine = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id);
  const keysGiven = async () => Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n);
  const sweep = async () => { await t.pool.query('UPDATE bot_deposits SET checked_at=NULL'); await t.app.locals.botRuntime.payments(); };
  const statusOf = async id => (await t.pool.query('SELECT status FROM bot_deposits WHERE id=$1', [id])).rows[0].status;
  const open = async () => { await t.update(t.press(`payu:${planId}`)).expect(200); return (await t.pool.query('SELECT * FROM bot_deposits ORDER BY created_at DESC,id LIMIT 1')).rows[0]; };

  // The customer pays ₹40 on the QR, but the gateway cannot check the owner's account (its own error, as its documentation shows it).
  const first = await open();
  Object.assign(fam.orders.get(first.gateway_order_id), { status: 'success', utr: '428712345678', amount: '40.00', payable_amount: '40.00' });
  fam.fail = { status: 500, body: { status: 'error', message: 'FamPay Gmail not connected. Connect it in your dashboard first.' } };
  await sweep(); assert.equal(await keysGiven(), 0);
  // The QR's five minutes end: it is NOT closed as unpaid; the QR is taken away and the customer is told, once, that it is being checked.
  await t.pool.query("UPDATE bot_deposits SET message_id=777, expires_at=now()-interval '1 minute' WHERE id=$1", [first.id]);
  const before = mine().length;
  await sweep();
  assert.equal(await statusOf(first.id), 'pending');
  assert.equal(mine().length, before + 1); assert.match(mine().at(-1).body.text, /PAYMENT BEING CHECKED/); assert.match(mine().at(-1).body.text, /do not pay again/);
  assert.equal(t.fetcher.of('deleteMessage').at(-1).body.message_id, 777);
  await sweep(); await sweep();
  assert.equal(mine().length, before + 1); assert.equal(await statusOf(first.id), 'pending');
  assert.ok(!mine().some(c => /QR EXPIRED/.test(c.body.text)));
  // The gateway answers again: the key arrives by itself, once.
  fam.fail = null;
  await sweep(); await sweep();
  assert.equal(await keysGiven(), 1); assert.equal(await statusOf(first.id), 'paid'); assert.match(mine().at(-1).body.text, /Payment Successful!/);

  // The gateway calls a QR paid with another amount: not credited, not called "expired, nothing was charged" either.
  const second = await open();
  Object.assign(fam.orders.get(second.gateway_order_id), { status: 'success', utr: '428700000009', amount: '4.00', payable_amount: '4.00' });
  await t.pool.query("UPDATE bot_deposits SET expires_at=now()-interval '1 minute' WHERE id=$1", [second.id]);
  await sweep(); await sweep();
  assert.equal(await statusOf(second.id), 'pending'); assert.equal(await keysGiven(), 1);
  assert.match(mine().at(-1).body.text, /PAYMENT BEING CHECKED/);

  // The gateway's rule: one order is asked about at most every 3 seconds. A new QR asked about a second ago is left alone.
  const third = await open();
  await t.pool.query("UPDATE bot_deposits SET checked_at=now()-interval '1 second' WHERE id=$1", [third.id]);
  await t.pool.query("UPDATE bot_deposits SET checked_at=now() WHERE id<>$1", [third.id]);
  let asked = fam.checks;
  await t.app.locals.botRuntime.payments(); assert.equal(fam.checks, asked);
  await t.pool.query("UPDATE bot_deposits SET checked_at=now()-interval '4 seconds' WHERE id=$1", [third.id]);
  await t.app.locals.botRuntime.payments(); assert.equal(fam.checks, asked + 1);
  // "Too many requests" (429): its payments rest for a few seconds instead of being asked again at once, and nothing is closed.
  fam.fail = { status: 429, body: { status: 'error', message: 'Rate limit exceeded. Please throttle requests.' } };
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL WHERE id=$1', [third.id]);
  await t.app.locals.botRuntime.payments();
  asked = fam.checks;
  await sweep(); assert.equal(fam.checks, asked); assert.equal(await statusOf(third.id), 'pending');
  // Only that bot rests: a payment waiting in another bot, with its own gateway key, is still asked about.
  const other = (await t.pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_token,bot_username,expires_at,admin_telegram_id,running,famgateway,settings)
    SELECT gen_random_uuid(),user_id,'Second','111111111:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw','second_bot',expires_at,admin_telegram_id,true,true,settings FROM hosted_bots WHERE id=$1 RETURNING id`, [t.bot.id])).rows[0].id;
  await t.pool.query('INSERT INTO bot_users(bot_id,tg_user_id,name) VALUES ($1,$2,$3)', [other, t.from.id, 'Asha']);
  await t.pool.query(`INSERT INTO bot_deposits(id,bot_id,tg_user_id,amount_paise,gateway_order_id,expires_at,gateway) VALUES (gen_random_uuid(),$1,$2,4000,'fg_OTHER',now()+interval '5 minutes','famgateway')`, [other, t.from.id]);
  fam.fail = null;
  await sweep(); assert.equal(fam.checks, asked + 1);
});

// Owner's rule (2026-12-29): a payment is asked about and credited by itself for eight minutes (the QR's five + three), then never again.
test('a payment is checked and credited for eight minutes only: a last-second payment still arrives, and after that neither an unpaid nor an unanswered payment is asked about or credited', async () => {
  const t = await hostedBot();
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  const ALERT_TOKEN = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/alerts`, { on: true, token: ALERT_TOKEN, send_admin: true, extra_ids: [], events: {} }).expect(200);
  await t.update(t.text('/start')).expect(200);
  const mine = () => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === t.from.id);
  const problems = () => t.fetcher.calls.filter(c => c.method === 'sendMessage' && c.token === ALERT_TOKEN).map(c => c.body.text).filter(text => text.includes('PAYMENT PROBLEM ALERT'));
  const keysGiven = async () => Number((await t.pool.query('SELECT count(*) AS n FROM bot_purchases')).rows[0].n);
  const sweep = async () => { await t.pool.query('UPDATE bot_deposits SET checked_at=NULL'); await t.app.locals.botRuntime.payments(); await t.app.locals.botRuntime.alerts(); };
  const statusOf = async id => (await t.pool.query('SELECT status FROM bot_deposits WHERE id=$1', [id])).rows[0].status;
  const open = async () => { await t.update(t.press(`payu:${planId}`)).expect(200); return (await t.pool.query('SELECT * FROM bot_deposits ORDER BY created_at DESC,id LIMIT 1')).rows[0]; };
  const age = (id, late) => t.pool.query(`UPDATE bot_deposits SET expires_at=now()-interval '${late}' WHERE id=$1`, [id]);
  const paid = (d, utr) => Object.assign(fam.orders.get(d.gateway_order_id), { status: 'success', utr, amount: '40.00', payable_amount: '40.00' });
  assert.equal(PAY_MINUTES, 5); assert.equal(LATE_MINUTES, 3);

  // An unpaid QR runs out and the customer is told. Money that reaches that very QR at 7 minutes 50 seconds is still delivered, once.
  const first = await open();
  await age(first.id, '1 minute'); await sweep();
  assert.equal(await statusOf(first.id), 'expired'); assert.match(mine().at(-1).body.text, /QR EXPIRED/);
  paid(first, '428700000011'); await age(first.id, '2 minutes 50 seconds');
  await sweep(); await sweep();
  assert.equal(await keysGiven(), 1); assert.equal(await statusOf(first.id), 'paid');

  // The same, ten seconds after the eight minutes: the gateway is not even asked, and nothing is given, by a sweep or by the gateway's own call.
  const second = await open();
  await age(second.id, '1 minute'); await sweep();
  assert.equal(await statusOf(second.id), 'expired');
  paid(second, '428700000012'); await age(second.id, '3 minutes 10 seconds');
  let asked = fam.checks;
  await sweep(); await t.api.post(`/api/webhooks/bot-pay/${second.id}`).send({}).expect(200);
  assert.equal(fam.checks, asked); assert.equal(await keysGiven(), 1); assert.equal(await statusOf(second.id), 'expired');
  // Even a confirmation that slips through after the eight minutes adds nothing (the slow answer of a check that started in time).
  assert.deepEqual(await creditDeposit(t.pool, second.id).then(r => ({ credited: r.credited, over: r.over })), { credited: false, over: true });
  assert.equal(await walletOf(t, t.from.id), 0);

  // The customer paid, but the gateway never answers (a timeout). The QR runs out: told once it is being checked, and the admin gets the real reason, once.
  const third = await open();
  paid(third, '428700000013');
  fam.throws = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  await t.pool.query('UPDATE bot_deposits SET message_id=888 WHERE id=$1', [third.id]);
  await age(third.id, '1 minute'); await sweep(); await sweep();
  assert.equal(await statusOf(third.id), 'pending'); assert.match(mine().at(-1).body.text, /PAYMENT BEING CHECKED/);
  assert.equal(problems().length, 1);
  assert.match(problems()[0], /could not be reached or did not answer[\s\S]*🔎 Details: the gateway did not answer within 25 seconds \(timeout\)[\s\S]*Payment still open, could not be checked/);
  assert.ok(!problems()[0].includes('owner-famgateway-key'));
  // Still unanswered when the eight minutes end: checking stops. The payment is closed without being called unpaid, the customer is sent
  // to the shop once, and the admin is told once to settle it by hand.
  await age(third.id, '3 minutes 10 seconds');
  asked = fam.checks; const before = mine().length;
  await sweep();
  assert.equal(fam.checks, asked); assert.equal(await statusOf(third.id), 'expired');
  assert.equal(mine().length, before + 1); assert.match(mine().at(-1).body.text, /PAYMENT NOT CONFIRMED/); assert.match(mine().at(-1).body.text, /do not pay again/);
  assert.ok(mine().at(-1).body.text.includes(third.gateway_order_id));
  assert.equal(problems().length, 2);
  assert.match(problems()[1], /could not be confirmed within 8 minutes\. Automatic checking has stopped[\s\S]*Automatic checking stopped, settle by hand/);
  assert.ok(!mine().slice(before).some(c => /QR EXPIRED/.test(c.body.text)));
  // The gateway answers "paid" again afterwards: nobody asks it, and nothing is added a second time to what the owner settles by hand.
  fam.throws = null;
  await sweep(); await sweep(); await t.api.post(`/api/webhooks/bot-pay/${third.id}`).send({}).expect(200);
  assert.equal(fam.checks, asked); assert.equal(await keysGiven(), 1); assert.equal(await walletOf(t, t.from.id), 0);
  assert.equal(mine().length, before + 1); assert.equal(problems().length, 2);

  // A waiting payment nobody could ask about in time (the bot was stopped) is closed the same way, without a question to the gateway.
  const fourth = await open();
  paid(fourth, '428700000014'); await age(fourth.id, '9 minutes');
  asked = fam.checks;
  await sweep();
  assert.equal(fam.checks, asked); assert.equal(await statusOf(fourth.id), 'expired'); assert.equal(await keysGiven(), 1);
  assert.match(mine().at(-1).body.text, /PAYMENT NOT CONFIRMED/);
});

test('a famgateway check says why a payment was not accepted, and reads the amount however the gateway writes it', async () => {
  const { createFamGateway } = await import('../src/famgateway.js');
  const answers = (status, body) => createFamGateway('k', async () => ({ ok: status < 400, status, json: async () => body }));
  const paid = { status: 'success', order_id: 'fg_A', amount: '19.00', utr: '420987654321' };
  assert.deepEqual(await answers(200, paid).inspect('fg_A', 1900), { state: 'paid', why: '' });
  assert.equal(await answers(200, { ...paid, amount: 19 }).check('fg_A', 1900), 'paid');
  assert.equal(await answers(200, { ...paid, amount: '19' }).check('fg_A', 1900), 'paid');
  assert.deepEqual(await answers(200, { ...paid, amount: '19.01' }).inspect('fg_A', 1900), { state: 'pending', why: 'the gateway says ₹19.01 was paid, the QR asked for ₹19.00' });
  // Owner's report (2026-12-31): a payment made from FamPay can have no UTR. The order saying paid itself, or a transaction id, is enough.
  assert.equal((await answers(200, { ...paid, utr: undefined }).inspect('fg_A', 1900)).state, 'paid');
  assert.equal((await answers(200, { ...paid, utr: '', transaction_id: 'TXN9988' }).inspect('fg_A', 1900)).state, 'paid');
  assert.match((await answers(200, { ...paid, order_id: 'fg_B' }).inspect('fg_A', 1900)).why, /another order/);
  assert.deepEqual(await answers(200, { status: 'pending', order_id: 'fg_A' }).inspect('fg_A', 1900), { state: 'pending', why: '' });
  await assert.rejects(answers(429, { status: 'error' }).check('fg_A', 1900), e => e.code === 'limited');
  await assert.rejects(answers(500, { status: 'error', message: 'FamPay Gmail not connected.' }).check('fg_A', 1900), e => e.code === 'unreachable' && /500: FamPay Gmail not connected/.test(e.detail));
  await assert.rejects(answers(401, {}).check('fg_A', 1900), e => e.code === 'bad_key');
});

test('famgateway answers are read in both shapes its documentation shows, and a 408 means the QR ran out', async () => {
  const { readFamOrder, createFamGateway } = await import('../src/famgateway.js');
  assert.deepEqual(readFamOrder({ status: 'success', order_id: 'fg_A', amount: '199.00', utr: '428712345678' }, 'fg_A'), { state: 'paid', amounts: [19900], utr: '428712345678' });
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_A', amount: '199.00', utr: '4287' } }, 'fg_A').state, 'paid');
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_A', status: 'pending', amount: '199.00', utr: '4287' } }, 'fg_A').state, 'pending');
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_B', amount: '199.00', utr: '4287' } }, 'fg_A').state, 'pending');
  // The reply's own "success" alone, with nothing saying the order was paid, is never money.
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_A', amount: '199.00' } }, 'fg_A').state, 'pending');
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_A', status: 'success', amount: '199.00' } }, 'fg_A').state, 'paid');
  assert.equal(readFamOrder({ status: 'success', data: { order_id: 'fg_A', amount: '199.00', utr: '', transaction_id: 'TXN1' } }, 'fg_A').utr, 'TXN1');
  assert.equal(readFamOrder({ status: 'pending' }, 'fg_A').state, 'pending');
  assert.equal(readFamOrder({ status: 'expired', order_id: 'fg_A' }, 'fg_A').state, 'expired');
  assert.equal(readFamOrder(null, 'fg_A').state, 'pending');
  const gone = createFamGateway('k', async () => ({ ok: false, status: 408, json: async () => ({ status: 'error' }) }));
  assert.equal(await gone.check('fg_A', 19900), 'expired');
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
  assert.match(said(t).text, /ORDER PROCESSING/);
  assert.equal(await walletOf(t, t.from.id), 38000);
  await t.app.locals.botRuntime.sweep();   // still waiting: no key, no refund
  assert.equal(await walletOf(t, t.from.id), 38000);
  const first = (await t.pool.query('SELECT seller_order_id FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows[0].seller_order_id;
  await settleOrder(t.pool, first, { action: 'complete', key: 'API-KEY-9' }, null);
  await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /Payment Successful!/); assert.match(toCustomer(), /🔑 Key: <code>API-KEY-9<\/code>/);
  await buy();
  const second = (await t.pool.query("SELECT seller_order_id FROM bot_purchases WHERE bot_id=$1 AND status='pending'", [t.bot.id])).rows[0].seller_order_id;
  await settleOrder(t.pool, second, { action: 'refund' }, null);
  await t.app.locals.botRuntime.sweep(); await t.app.locals.botRuntime.sweep();
  assert.match(toCustomer(), /Out of Stock!/);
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
  assert.match(sent().reply_markup.inline_keyboard[0][0].callback_data, new RegExp(`^buy:${planId}:[0-9a-f]{12}$`));
  await t.update(t.press(`payw:${planId}`)).expect(200);
  assert.match(lastEdit().text, /Choose a payment method/); assert.match(lastEdit().text, /Guild ID: <code>123456<\/code>/);
  await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  // The launch went to the real shop with the Guild ID; customer and owner have both paid once, and the customer waits.
  assert.deepEqual({ ...asked.at(-1).body, idempotency_key: undefined }, { product_id: 62, quantity: 1, guild_id: '123456', idempotency_key: undefined });
  assert.match(said(t).text, /LAUNCH REQUEST RECEIVED/); assert.match(said(t).text, /123456/);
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
      { product_id: 72, product_name: 'Real Panel', duration: '7 Days', price_usd: 4, default_user_price: 150, default_reseller_price: 120 },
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
  assert.match((await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(t.as) } }).expect(400)).body.error, /Remove your Real Admin Shop API token first/);
  settings = (await t.as.get(`${base}/ctl/settings`).expect(200)).body;
  assert.deepEqual([settings.direct_allowed, settings.direct_on, settings.settings.real_api_key], [true, true, '••••••••oken']);
  // Load: the real shop's list, at its own price x ₹25, with no margin of this shop. This shop's own product is no longer listed.
  const loaded = (await t.as.post(`${base}/ctl/products/load`).expect(200)).body;
  assert.deepEqual([loaded.source, loaded.products, loaded.added], ['real', 2, 3]);
  assert.equal(asked[0].auth, 'Bearer owner-real-token');
  const products = (await t.as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual(products.map(p => [p.name, p.disabled, p.maintenance, p.plans.map(x => [x.duration, x.price, x.cost])]),
    [['Old Panel', true, true, [['1 Day', 25, 25]]], ['Real Panel', false, false, [['1 Day', 37.5, 37.5], ['7 Days', 150, 100]]]]);
  // The real shop's default user and reseller price are used where it sends them; a plan without them goes on sale at cost.
  assert.deepEqual(products[1].plans.map(x => [x.reseller_price, x.default_reseller]), [[0, 0], [120, 120]]);
  // Loading again changes nothing; a price the bot owner changed by hand stays on the next Load (owner's rule 2026-12-25).
  const planId = products[1].plans[0].id;
  assert.equal((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 60, reseller_price: 0 }).expect(200);
  assert.equal((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 0);
  assert.equal((await t.as.get(`${base}/ctl/products`).expect(200)).body.products[1].plans[0].price, 60);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 60, reseller_price: 0 }).expect(200);
  // A sale: ordered at the real shop with the owner's token; the owner's wallet in this shop does not move.
  const before = await sellerCents(t);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const buy = async () => { await t.update(t.press(`payw:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200); };
  await buy();
  assert.match(toCustomer(), /Payment Successful!/); assert.match(toCustomer(), /🔑 Key: <code>REAL-KEY-1<\/code>/);
  const order = asked.at(-1);
  assert.equal(order.auth, 'Bearer owner-real-token'); assert.equal(order.body.product_id, 71); assert.equal(order.body.quantity, 1);
  assert.equal(await walletOf(t, t.from.id), 44000); assert.equal(await sellerCents(t), before);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM purchase_orders')).rows[0].n), 0);
  // The real shop clearly says no: the customer gets the money back.
  generate = 'refuse'; await buy();
  assert.match(said(t).text, /Out of Stock!/); assert.equal(await walletOf(t, t.from.id), 44000);
  // No clear answer: nothing is retried or refunded; it waits for the bot owner, who gives the key.
  generate = 'unclear'; await buy();
  assert.match(said(t).text, /ORDER PROCESSING/); assert.equal(await walletOf(t, t.from.id), 38000);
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
  await t.as.post(`${base}/ctl/settings`, { values: { store_api_key: await ownKey(t.as) } }).expect(200);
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
  assert.match(said(t).text, /LAUNCH REQUEST RECEIVED/); assert.equal(await walletOf(t, t.from.id), 8750);   // $0.50 x ₹25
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
  assert.deepEqual((await t.as.post(`${base}/ctl/products/load`).expect(200)).body.added, 1);   // the own-stock plan was priced when the first key was saved
  const products = (await t.as.get(`${base}/ctl/products`).expect(200)).body.products;
  assert.deepEqual(products.map(p => [p.name, p.plans[0].price]), [['Real Panel', 37.5], ['Windows Key', 50]]);   // real price, and the seller's own shop price for stock
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1', [t.bot.id]);
  const before = await sellerCents(t); const calls = asked.length;
  await t.update(t.press(`payw:${t.product.plans[0].id}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200);
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-1</code>')), 'the key came in its own message');
  assert.equal(await sellerCents(t), before - 200); assert.equal(asked.length, calls);   // own stock: the owner's wallet pays $2.00, the real shop is not called
});

plain('a purchase message fills in the buyer and the item, and its buttons open the bot, a chat or the owner\'s link', () => {
  const bot = { name: 'Raj Keys', bot_username: 'my_shop_bot', settings: {} };
  const values = noticeValues(bot, { name: 'Asha', username: 'asha_k' }, { item: 'Windows Key — 1 Day', price_paise: 12000 });
  assert.equal(renderNotice('{name} ({username}, {masked_name}) bought {product} / {plan} for {price} at {shop} {other}', values), 'Asha (@asha_k, As***a) bought Windows Key / 1 Day for ₹120.00 at Raj Keys {other}');
  // The starter message is the owner's layout; the key shows only its last 3 characters and the time is India time.
  const sold = noticeValues({ name: 'PANEL ARMY', settings: {} }, { name: 'Anirudh Bhati' }, { item: 'DEMON X KERNEL ROOT — 1 day', price_paise: 9600, key_text: 'ABCDEFGHIJKLMNOPQRSTUVWXYD35', settled_at: new Date('2026-12-15T11:54:54Z') });
  assert.equal(renderNotice(DEFAULT_TEXT, sold), ['🔔 ᴘᴜʀᴄʜᴀꜱᴇ ᴄᴏɴꜰɪʀᴍᴇᴅ', '━━━━━━━━━━━━━━━━━━', '👤 ᴄᴜꜱᴛᴏᴍᴇʀ: Anirudh Bhati', '📦 ᴘᴀɴᴇʟ: DEMON X KERNEL ROOT', '⏳ ᴘʟᴀɴ ᴅᴜʀᴀᴛɪᴏɴ: 1 day', '━━━━━━━━━━━━━━━━━━',
    '🔑 ᴋᴇʏ: **********************D35', '🕒 ᴅᴇʟɪᴠᴇʀᴇᴅ: 2026-12-15 17:24:54', '━━━━━━━━━━━━━━━━━━', '💎 ᴛʜᴀɴᴋ ʏᴏᴜ ꜰᴏʀ ᴄʜᴏᴏꜱɪɴɢ PANEL ARMY!'].join('\n\n'));
  assert.equal(maskKey('KEY-1'), '********'); assert.equal(maskKey('ABC-123-XYZ'), '********XYZ');
  assert.ok(!renderNotice(DEFAULT_TEXT, sold).includes('ABCDEFGH'));
  assert.equal(buttonUrl({ kind: 'bot', value: '' }, bot), 'https://t.me/my_shop_bot?start=shop');
  assert.equal(buttonUrl({ kind: 'dm', value: '@raj_help' }, bot), 'https://t.me/raj_help');
  assert.equal(buttonUrl({ kind: 'link', value: 'https://example.com/x' }, bot), 'https://example.com/x');
  const base = { broadcast_on: false, group_on: false, text: 'Hi', group_chat: '', group_topic: '', buttons: [] };
  const button = (kind, value) => ({ label: 'Go', kind, value });
  assert.equal(cleanNotify({ ...base, buttons: [button('dm', 'raj_help')] }).buttons[0].value, '@raj_help');
  assert.throws(() => cleanNotify({ ...base, buttons: [button('bot', ''), button('bot', ''), button('bot', '')] }));          // at most two buttons
  assert.throws(() => cleanNotify({ ...base, buttons: [button('link', 'http://example.com')] }), /https/);
  assert.throws(() => cleanNotify({ ...base, buttons: [button('dm', 'a b')] }), /username/);
  assert.throws(() => cleanNotify({ ...base, group_on: true }), /Group ID/);
  assert.throws(() => cleanNotify({ ...base, group_chat: 'my group' }), /Group ID/);
  assert.throws(() => cleanNotify({ ...base, broadcast_on: true, text: '' }), /message/);
});

test('purchase notifications stay closed until the admin opens them; then only a delivered key is announced, once, to the group topic and to the other customers', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const planId = t.product.plans[0].id;
  const GROUP = -1001234567890;
  const other = { id: 555000222, first_name: 'Ravi' };
  const announced = () => t.fetcher.of('sendMessage').filter(c => String(c.body.text).startsWith('New sale:'));
  const buy = async () => {
    await t.update(t.press(`payw:${planId}`)).expect(200);
    await t.update(t.press(confirmButton(lastEdit()))).expect(200);
    await t.app.locals.botRuntime.notices();
  };
  const config = { broadcast_on: true, group_on: true, text: 'New sale: {name} bought {product} ({plan}) for {price}', group_chat: String(GROUP), group_topic: '77',
    buttons: [{ label: 'Open bot', kind: 'bot', value: '' }, { label: 'Support', kind: 'dm', value: 'raj_help' }] };
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update({ message: { message_id: 1, chat: { id: other.id, type: 'private' }, from: other, text: '/start' } }).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // Closed: the owner cannot set it, the screen says so, and a purchase is announced nowhere.
  assert.equal((await t.as.get(`${base}/info`).expect(200)).body.notify_allowed, false);
  assert.equal((await t.as.get(`${base}/ctl/notify`).expect(200)).body.allowed, false);
  await t.as.post(`${base}/ctl/notify`, config).expect(403);
  await t.as.post(`${base}/ctl/notify/test`).expect(403);
  await t.pool.query('UPDATE hosted_bots SET notify=$2::jsonb WHERE id=$1', [t.bot.id, JSON.stringify(config)]);   // even with a message somehow saved
  await buy();
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-1</code>')), 'the key came in its own message');
  assert.equal(announced().length, 0);
  // Only the main admin opens it.
  await t.as.post(`/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(403);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  assert.equal((await t.as.get(`${base}/info`).expect(200)).body.notify_allowed, true);
  await t.as.post(`${base}/ctl/notify`, { ...config, buttons: [...config.buttons, { label: 'Third', kind: 'bot', value: '' }] }).expect(400);
  await t.as.post(`${base}/ctl/notify`, config).expect(200);
  // The test button sends the sample to the group topic at once.
  await t.as.post(`${base}/ctl/notify/test`).expect(200);
  assert.equal(announced().length, 1); assert.equal(announced()[0].body.chat_id, GROUP); assert.match(announced()[0].body.text, /Rahul bought Sample Product \(7 Days\)/);
  // A delivered key: one message in the group topic and one to the other customer; the buyer gets only their key, and the key is in no announcement.
  await buy();
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-2</code>')), 'the key came in its own message');
  const sale = announced().slice(1);
  assert.deepEqual(sale.map(c => c.body.chat_id).sort(), [GROUP, other.id].sort());
  const group = sale.find(c => c.body.chat_id === GROUP);
  assert.equal(group.body.text, 'New sale: Asha bought Windows Key (1 Day) for ₹120.00'); assert.equal(group.body.message_thread_id, 77);
  assert.deepEqual(group.body.reply_markup.inline_keyboard, [[{ text: 'Open bot', url: 'https://t.me/my_shop_bot?start=shop' }, { text: 'Support', url: 'https://t.me/raj_help' }]]);
  assert.equal(sale.some(c => JSON.stringify(c.body).includes('KEY-')), false);
  // Stock is empty now: the purchase fails and is refunded, and nothing is announced. Another round sends nothing twice.
  await buy();
  assert.match(said(t).text, /Out of Stock!/);
  await t.app.locals.botRuntime.sweep(); await t.app.locals.botRuntime.notices();
  assert.equal(announced().length, 3);
  // In a group the bot tells only its own admin the Group ID and Topic ID.
  const ask = from => t.update({ message: { message_id: 9, chat: { id: GROUP, type: 'supergroup' }, from, text: '/id', is_topic_message: true, message_thread_id: 77 } }).expect(200);
  await ask(other);
  assert.equal(t.fetcher.of('sendMessage').filter(c => /Group ID/.test(c.body.text)).length, 0);
  await ask({ id: 8200000001, first_name: 'Owner' });
  const told = t.fetcher.of('sendMessage').filter(c => /Group ID/.test(c.body.text));
  assert.equal(told.length, 1); assert.match(told[0].body.text, /-1001234567890/); assert.match(told[0].body.text, /Topic ID: <code>77<\/code>/);
  // Closed again by the admin: the owner's screen is shut.
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: false }).expect(200);
  await t.as.post(`${base}/ctl/notify`, config).expect(403);
});

test('a delivered key is posted in the channel too, with the owner\'s image above the message; without the image it is a plain message', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const planId = t.product.plans[0].id; const CHANNEL = -1009876543210;
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200000, 7)]).toString('base64');   // larger than the 64 KB every other request may be
  const config = { broadcast_on: true, group_on: false, text: 'New sale: {product} for {price} to {user_id}', group_chat: '', group_topic: '', channel_on: true, channel_chat: 'https://t.me/c/9876543210/15', buttons: [{ label: 'Open bot', kind: 'bot', value: '' }] };
  const buy = async () => {
    await t.update(t.press(`payw:${planId}`)).expect(200);
    await t.update(t.press(confirmButton(t.fetcher.of('editMessageText').at(-1).body))).expect(200);
    await t.app.locals.botRuntime.notices();
  };
  const photos = () => t.fetcher.of('sendPhoto').map(c => c.body);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  for (const id of [555000222, 555000333]) await t.update({ message: { message_id: 1, chat: { id, type: 'private' }, from: { id, first_name: 'Ravi' }, text: '/start' } }).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // Closed until the admin opens the feature, like the rest of it.
  await t.as.post(`${base}/ctl/notify/image`, { image: JPG }).expect(403);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/notify`, { ...config, channel_chat: '' }).expect(400);
  await t.as.post(`${base}/ctl/notify`, { ...config, channel_chat: 'https://t.me/+AbCdEf123' }).expect(400);
  await t.as.post(`${base}/ctl/notify`, config).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/notify`).expect(200)).body.channel_chat, String(CHANNEL), 'the link of a post names the channel');
  // A website from before channels saves without them: the channel stays.
  const { channel_on: _on, channel_chat: _chat, ...older } = config;
  await t.as.post(`${base}/ctl/notify`, older).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/notify`).expect(200)).body.channel_on, true);
  // Only a real picture is taken.
  await t.as.post(`${base}/ctl/notify/image`, { image: Buffer.from('<svg onload=alert(1)>').toString('base64') }).expect(400);
  await t.as.post(`${base}/ctl/notify/image`, { image: JPG }).expect(200);
  const shown = (await t.as.get(`${base}/ctl/notify`).expect(200)).body;
  assert.match(shown.image_id, /^[0-9a-f-]{36}$/);
  // The picture is kept in Cloudinary, signed with the owner's key; the database only names where it is.
  const row = async () => (await t.pool.query('SELECT image,image_url,image_public_id FROM bot_notice_images WHERE bot_id=$1', [t.bot.id])).rows[0];
  const first = await row();
  assert.equal(first.image, null);
  assert.equal(first.image_public_id, `purchase-banners/${t.bot.id}-${shown.image_id}`);
  assert.deepEqual([...t.fetcher.cloud.kept.keys()], [first.image_public_id]); assert.ok(t.fetcher.cloud.kept.get(first.image_public_id) > 200000);
  assert.equal(t.fetcher.cloud.calls[0].url, 'https://api.cloudinary.com/v1_1/demo-cloud/image/upload');
  assert.equal(t.fetcher.cloud.calls[0].signed, true); assert.equal(t.fetcher.cloud.calls[0].secret, false);
  assert.equal((await t.as.get(`${base}/ctl/notify/image`).expect(200)).body.image, first.image_url);
  assert.match(first.image_url, /^https:\/\/res\.cloudinary\.com\/demo-cloud\//);
  // The test goes to the channel with the picture, and the picture is uploaded once: after that only its Telegram name is sent.
  t.fetcher.photoId = 'PIC-1';
  assert.equal((await t.as.post(`${base}/ctl/notify/test-channel`).expect(200)).body.warning, '');
  assert.equal(photos().length, 1); assert.equal(photos()[0].chat_id, CHANNEL); assert.equal(photos()[0].photo, first.image_url);
  assert.equal(photos()[0].caption, 'New sale: Sample Product for ₹199.00 to 85****57');
  await buy();
  const sale = photos().slice(1);
  assert.deepEqual(sale.map(p => p.chat_id).sort(), [CHANNEL, 555000222, 555000333].sort());
  for (const p of sale) { assert.equal(p.photo, 'PIC-1'); assert.equal(p.caption, 'New sale: Windows Key for ₹120.00 to 55****11'); assert.equal(p.reply_markup.inline_keyboard[0][0].text, 'Open bot'); }
  assert.equal(JSON.stringify(sale).includes('KEY-'), false);
  // Telegram refuses the picture: the words still go out, to everyone.
  await t.as.post(`${base}/ctl/notify/image`, { image: JPG }).expect(200);
  // A new picture takes the place of the old one, which is erased from Cloudinary.
  assert.deepEqual([...t.fetcher.cloud.kept.keys()], [(await row()).image_public_id]); assert.notEqual((await row()).image_public_id, first.image_public_id);
  // Cloudinary does not take a picture: the owner is told, and the saved one stays.
  t.fetcher.cloud.fail = true; const kept = await row();
  assert.equal((await t.as.post(`${base}/ctl/notify/image`, { image: JPG }).expect(502)).body.error, 'The image could not be saved. Try again.');
  assert.deepEqual(await row(), kept); t.fetcher.cloud.fail = false;
  t.fetcher.refuse = method => (method === 'sendPhoto' ? { error_code: 400, description: 'Bad Request: IMAGE_PROCESS_FAILED' } : null);
  await buy();
  const words = () => t.fetcher.of('sendMessage').filter(c => String(c.body.text).startsWith('New sale:')).map(c => c.body.chat_id);
  assert.deepEqual(words().sort(), [CHANNEL, 555000222, 555000333].sort());
  assert.match((await t.as.post(`${base}/ctl/notify/test-channel`).expect(200)).body.warning, /without the image/);
  // Removed: a plain message again.
  t.fetcher.refuse = null; const before = photos().length;
  await t.as.del(`${base}/ctl/notify/image`).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/notify`).expect(200)).body.image_id, '');
  assert.equal(t.fetcher.cloud.kept.size, 0, 'the removed picture is erased from Cloudinary too');
  await t.as.post(`${base}/ctl/notify/test-channel`).expect(200);
  assert.equal(photos().length, before);
  // The bot is not an admin of the channel: the owner is told what to do.
  t.fetcher.refuse = method => (method === 'sendMessage' ? { error_code: 403, description: 'Forbidden: bot is not a member of the channel chat' } : null);
  assert.match((await t.as.post(`${base}/ctl/notify/test-channel`).expect(400)).body.error, /administrator of the channel/);
});

test('without a Cloudinary account no picture is taken, and none is ever put in the database', async () => {
  const t = await hostedBot('Raj Keys', { CLOUDINARY_URL: '' });
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]).toString('base64');
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  assert.match((await t.as.post(`${base}/ctl/notify/image`, { image: JPG }).expect(503)).body.error, /not set up yet/);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_notice_images')).rows[0].n), 0);
  assert.equal(t.fetcher.cloud.calls.length, 0);
});

test('a picture saved in the database before Cloudinary is moved there when it is next read, and a deleted bot takes its picture along', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  await t.pool.query("INSERT INTO bot_notice_images(bot_id,id,image,image_type) VALUES ($1,gen_random_uuid(),$2,'image/jpeg')", [t.bot.id, bytes]);
  // Cloudinary is down: the old picture is shown from the database as before and stays there.
  t.fetcher.cloud.fail = true;
  assert.equal((await t.as.get(`${base}/ctl/notify/image`).expect(200)).body.image, `data:image/jpeg;base64,${bytes.toString('base64')}`);
  t.fetcher.cloud.fail = false;
  const shown = (await t.as.get(`${base}/ctl/notify/image`).expect(200)).body.image;
  assert.match(shown, /^https:\/\/res\.cloudinary\.com\/demo-cloud\//);
  const row = (await t.pool.query('SELECT image,image_url,image_public_id FROM bot_notice_images WHERE bot_id=$1', [t.bot.id])).rows[0];
  assert.equal(row.image, null); assert.equal(row.image_url, shown); assert.equal(t.fetcher.cloud.kept.get(row.image_public_id), bytes.length);
  await t.as.del(`/api/me/hosting/bots/${t.bot.id}?confirm=yes`).expect(204);
  assert.equal(t.fetcher.cloud.kept.size, 0);
});

test('a trial send reaches the bot admin alone: nothing is queued and no customer gets it', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const ADMIN = 8200000001;
  await t.update(t.text('/start')).expect(200);
  const sends = () => t.fetcher.of('sendMessage').filter(c => /Sale today|Rahul bought/.test(String(c.body.text)));
  // Broadcast: the typed message and its buttons go to the bot admin; no broadcast is started.
  assert.equal((await t.as.get(`${base}/broadcast`).expect(200)).body.can_test, true);
  await t.as.post(`${base}/broadcast/test`, { text: '  ' }).expect(400);
  await t.as.post(`${base}/broadcast/test`, { text: 'Sale today', buttons: [{ label: 'Open bot', kind: 'bot', value: '' }] }).expect(200);
  assert.deepEqual(sends().map(c => c.body.chat_id), [ADMIN]);
  assert.equal(sends()[0].body.text, 'Sale today');
  assert.deepEqual(sends()[0].body.reply_markup.inline_keyboard, [[{ text: 'Open bot', url: 'https://t.me/my_shop_bot?start=shop' }]]);
  assert.equal((await t.as.get(`${base}/broadcast`).expect(200)).body.state, 'idle');
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_broadcasts WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
  // Purchase message: closed until the admin opens notifications, then the saved sample goes to the bot admin, with no group needed.
  await t.as.post(`${base}/ctl/notify/test-me`).expect(403);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/notify`).expect(200)).body.can_test_me, true);
  await t.as.post(`${base}/ctl/notify`, { broadcast_on: true, group_on: false, text: '{name} bought {product}', group_chat: '', group_topic: '', buttons: [] }).expect(200);
  await t.as.post(`${base}/ctl/notify/test-me`).expect(200);
  assert.deepEqual(sends().map(c => c.body.chat_id), [ADMIN, ADMIN]);
  assert.match(sends()[1].body.text, /^Rahul bought Sample Product/);
});

test('a broadcast from the website can carry one or two link buttons, never three, and never an incomplete one', async () => {
  const t = await hostedBot();
  const path = `/api/me/hosting/bots/${t.bot.id}/broadcast`;
  await t.update(t.text('/start')).expect(200);
  const bot = { label: 'Open shop', kind: 'bot', value: '' }; const dm = { label: 'Support', kind: 'dm', value: 'raj_help' }; const link = { label: 'Channel', kind: 'link', value: 'https://t.me/raj_channel' };
  await t.as.post(path, { text: 'Offer', buttons: [bot, dm, link] }).expect(400);
  await t.as.post(path, { text: 'Offer', buttons: [{ label: 'Site', kind: 'link', value: 'http://example.com' }] }).expect(400);
  await t.as.post(path, { text: 'Offer', buttons: [{ label: 'Chat', kind: 'dm', value: '' }] }).expect(400);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_broadcasts WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
  await t.as.post(path, { text: 'Offer', buttons: [bot, dm] }).expect(201);
  await t.app.locals.botRuntime.sweep();
  const offer = t.fetcher.of('sendMessage').filter(c => c.body.text === 'Offer');
  assert.equal(offer.length, 1);
  assert.deepEqual(offer[0].body.reply_markup.inline_keyboard, [[{ text: 'Open shop', url: 'https://t.me/my_shop_bot?start=shop' }, { text: 'Support', url: 'https://t.me/raj_help' }]]);
  await t.as.post(path, { text: 'Link only', buttons: [link] }).expect(201);
  await t.app.locals.botRuntime.sweep();
  assert.deepEqual(t.fetcher.of('sendMessage').find(c => c.body.text === 'Link only').body.reply_markup.inline_keyboard, [[{ text: 'Channel', url: 'https://t.me/raj_channel' }]]);
});

plain('an alert reads like the owner\'s sample: who, what, how it was paid, the reference and the IST time', () => {
  const user = { tg_user_id: 5400113187, username: 'Pinkbitcoins', name: 'Anirudh Bhati' };
  const at = new Date('2026-12-15T11:54:53Z');
  assert.equal(istStamp(at), '15-Dec-2026 05:24:53 PM IST');
  assert.equal(alertText('purchase', user, { item: 'Demon X Kernel Root — 1 day', price_paise: 2300, paid_by: 'wallet', id: '4d5c5a39-1c90-d9d5-aaaa-000000000000', key: '6EFEDC969421BB88A4C3CD35' }, at),
    ['✉️ NEW PURCHASE SUCCESS ALERT', ALERT_LINE, '👤 User Id: 5400113187', '👤 User Name: @Pinkbitcoins', '👤 Name: Anirudh Bhati', '✅ Product: DEMON X KERNEL ROOT', '⏱ Validity: 1 day', '💰 Paid: ₹23.00',
      '🚫 Paid by: Wallet', '🔑 Key Issued: 6EFEDC969421BB88A4C3CD35', '🆔 Order ID: ORD-4D5C5A391C90D9D5', '🕒 15-Dec-2026 05:24:53 PM IST', ALERT_LINE].join('\n'));
  const deposit = alertText('deposit', user, { amount_paise: 9600, reference: 'ord_T1' }, at);
  assert.match(deposit, /^🚨 NEW DEPOSIT ALERT\n/); assert.match(deposit, /💰 Amount: ₹96\.00\n🚫 Paid by: UPI\n🆔 Reference: ord_T1\n📝 For: Wallet top-up\n⏳ Status: Awaiting payment verification/);
  assert.match(alertText('topup', user, { amount_paise: 9600, reference: 'ord_T1' }, at), /NEW WALLET TOP-UP SUCCESS ALERT[\s\S]*🎉 Status: Payment Verified/);
  assert.match(alertText('payment', user, { price_paise: 2300, paid_by: 'upi', id: '4d5c5a39-1c90-d9d5-aaaa-000000000000' }, at), /NEW PAYMENT SUCCESS ALERT[\s\S]*Paid by: UPI\n🆔 Reference: ORD-4D5C5A391C90D9D5/);
  assert.match(alertText('new_user', { tg_user_id: 1, name: 'A' }, { total: 118 }, at), /👤 User Name: -[\s\S]*Total Bot Users: 118/);
});

plain('payment alerts say what the payment was for, and name an expired payment and a gateway problem', () => {
  const user = { tg_user_id: 5400113187, username: 'buyer', name: 'Asha' }; const at = new Date('2026-12-13T11:27:52Z');
  assert.match(alertText('deposit', user, { amount_paise: 4000, reference: 'ord_T1', note: 'WINDOWS KEY (1 Day)' }, at), /NEW DEPOSIT ALERT[\s\S]*📝 For: WINDOWS KEY \(1 Day\)\n⏳ Status: Awaiting payment verification/);
  assert.match(alertText('deposit', user, { amount_paise: 4000, reference: 'ord_T1' }, at), /📝 For: Wallet top-up/);
  assert.match(alertText('deposit_expired', user, { amount_paise: 4000, reference: 'ord_T1' }, at), /PAYMENT EXPIRED ALERT[\s\S]*💰 Amount: ₹40\.00[\s\S]*🆔 Reference: ord_T1[\s\S]*Not paid in time, nothing was charged/);
  const failed = alertText('pay_error', user, { amount_paise: 5000, problem: 'The payment gateway rejected your API key', detail: 'answered 401' }, at);
  assert.match(failed, /PAYMENT PROBLEM ALERT[\s\S]*👤 User Id: 5400113187[\s\S]*❌ Problem: The payment gateway rejected your API key\n🔎 Details: answered 401\n⏳ Status: Payment not started/);
  assert.match(alertText('pay_error', user, { amount_paise: 5000, reference: 'ord_T9', problem: 'x' }, at), /🆔 Reference: ord_T9[\s\S]*Payment still open, could not be checked/);
});

test('every step of a payment reaches the bot admin at once: started, expired unpaid, a gateway error; each kind stops when its switch is off', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const ALERT_TOKEN = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  const alerts = () => t.fetcher.calls.filter(c => c.method === 'sendMessage' && c.token === ALERT_TOKEN).map(c => c.body.text);
  const titled = title => alerts().filter(text => text.includes(title));
  const flush = () => t.app.locals.botRuntime.alerts();
  const config = { on: true, token: ALERT_TOKEN, send_admin: true, extra_ids: [], events: {} };
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: true }).expect(200);
  const saved = (await t.as.post(`${base}/ctl/alerts`, config).expect(200)).body;
  assert.equal(saved.events.deposit_expired, true); assert.equal(saved.events.pay_error, true);   // on until the owner switches them off
  assert.deepEqual(saved.kinds.filter(k => ['deposit_expired', 'pay_error'].includes(k.id)).map(k => k.label), ['Payment expired unpaid (QR ran out)', 'Payment problem (gateway / API error)']);
  await t.update(t.text('/start')).expect(200);
  // No gateway key saved: the customer is told payments are not set up, and the admin is told why.
  await t.update(t.press('amt:50')).expect(200); await flush();
  assert.equal(titled('PAYMENT PROBLEM ALERT').length, 1);
  assert.match(titled('PAYMENT PROBLEM ALERT')[0], /💰 Amount: ₹50\.00[\s\S]*📝 For: Wallet top-up[\s\S]*No payment gateway key is saved[\s\S]*Payment not started/);
  // The same customer tapping again a moment later is the same news, not a second alert.
  await t.update(t.press('amt:50')).expect(200); await flush();
  assert.equal(titled('PAYMENT PROBLEM ALERT').length, 1);
  // With a key, the gateway refuses: the admin gets what it answered.
  await t.as.post(`${base}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  gw.reply = { ok: false, status: 422, json: async () => ({ error: 'Connect your FamPay account first', code: 'fampay_not_connected' }) };
  await t.update(t.press('amt:50')).expect(200); await flush();
  assert.equal(titled('PAYMENT PROBLEM ALERT').length, 2);
  assert.match(titled('PAYMENT PROBLEM ALERT')[1], /🔎 Details: .*fampay_not_connected/);
  gw.reply = null;
  // A payment that starts: the alert comes straight after the button press, without waiting for a sweep.
  await t.update(t.press('amt:50')).expect(200); await flush();
  assert.equal(titled('NEW DEPOSIT ALERT').length, 1);
  // Left unpaid: when the QR runs out, the payment check itself sends the alert.
  const first = (await t.pool.query('SELECT id FROM bot_deposits ORDER BY created_at DESC LIMIT 1')).rows[0];
  await t.pool.query("UPDATE bot_deposits SET checked_at=NULL, expires_at=now()-interval '1 minute' WHERE id=$1", [first.id]);
  await t.app.locals.botRuntime.payments(); await flush();
  assert.equal(titled('PAYMENT EXPIRED ALERT').length, 1); assert.match(titled('PAYMENT EXPIRED ALERT')[0], /💰 Amount: ₹50\.00/);
  // Switched off: these two kinds stop, the others go on.
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: '', events: { deposit_expired: false, pay_error: false } }).expect(200);
  await t.update(t.press('amt:100')).expect(200); await flush();
  assert.equal(titled('NEW DEPOSIT ALERT').length, 2);
  const second = (await t.pool.query('SELECT id FROM bot_deposits ORDER BY created_at DESC LIMIT 1')).rows[0];
  await t.pool.query("UPDATE bot_deposits SET checked_at=NULL, expires_at=now()-interval '1 minute' WHERE id=$1", [second.id]);
  await t.app.locals.botRuntime.payments(); await flush();
  gw.reply = { ok: false, status: 422, json: async () => ({ error: 'nope' }) };
  await t.update(t.press('amt:200')).expect(200); await flush();
  assert.equal(titled('PAYMENT EXPIRED ALERT').length, 1); assert.equal(titled('PAYMENT PROBLEM ALERT').length, 2);
});

test('admin alerts stay closed until the admin opens them; then deposits, top-ups, new users, payments, purchases and refunds reach only the bot admin and the IDs the owner set, through the second bot', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const ALERT_TOKEN = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const ADMIN = 8200000001; const EXTRA = 7300000002;
  const planId = t.product.plans[0].id;
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const alerts = () => t.fetcher.calls.filter(c => c.method === 'sendMessage' && c.token === ALERT_TOKEN);
  const titled = title => alerts().filter(c => c.body.text.startsWith(title, 2) || c.body.text.startsWith(title, 3));
  const flush = () => t.app.locals.botRuntime.alerts();
  const buy = async () => {
    await t.update(t.press(`payw:${planId}`)).expect(200);
    await t.update(t.press(confirmButton(lastEdit()))).expect(200);
    await flush();
  };
  const config = { on: true, token: ALERT_TOKEN, send_admin: true, extra_ids: [String(EXTRA)], events: {} };
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  // Closed: the owner's screen is shut and nothing is sent, even with settings somehow saved.
  assert.equal((await t.as.get(`${base}/info`).expect(200)).body.alerts_allowed, false);
  assert.deepEqual((await t.as.get(`${base}/ctl/alerts`).expect(200)).body, { allowed: false });
  await t.as.post(`${base}/ctl/alerts`, config).expect(403);
  await t.as.post(`${base}/ctl/alerts/test`).expect(403);
  await t.pool.query('UPDATE hosted_bots SET alerts=$2::jsonb WHERE id=$1', [t.bot.id, JSON.stringify({ ...config, bot_username: 'x' })]);
  await buy();
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-1</code>')), 'the key came in its own message');
  assert.equal(alerts().length, 0);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_admin_alerts')).rows[0].n), 0);
  await t.pool.query("UPDATE hosted_bots SET alerts='{}' WHERE id=$1", [t.bot.id]);
  // Only the main admin opens it.
  await t.as.post(`/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: true }).expect(403);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: true }).expect(200);
  assert.equal((await t.as.get(`${base}/info`).expect(200)).body.alerts_allowed, true);
  // The owner's form: a second bot's token, and at least one receiver.
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: '' }).expect(400);
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: TOKEN }).expect(400);
  await t.as.post(`${base}/ctl/alerts`, { ...config, extra_ids: ['abc'] }).expect(400);
  await t.as.post(`${base}/ctl/alerts`, { ...config, extra_ids: ['71000001', '71000002', '71000003', '71000004', '71000005', '71000006'] }).expect(400);
  await t.as.post(`${base}/ctl/alerts`, { ...config, send_admin: false, extra_ids: [] }).expect(400);
  const saved = (await t.as.post(`${base}/ctl/alerts`, config).expect(200)).body;
  assert.equal(saved.bot_username, 'my_shop_bot'); assert.equal(saved.token_hint, '••••••••Dsaw');
  const shown = (await t.as.get(`${base}/ctl/alerts`).expect(200)).body;
  assert.ok(!JSON.stringify(shown).includes(ALERT_TOKEN)); assert.deepEqual(shown.extra_ids, [String(EXTRA)]); assert.equal(shown.events.purchase, true);
  // Saving again with an empty token keeps the saved one.
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: '' }).expect(200);
  // The test button reaches both receivers through the alert bot.
  const tested = (await t.as.post(`${base}/ctl/alerts/test`).expect(200)).body;
  assert.equal(tested.sent, 2);
  // It also says which alert emojis have a premium one saved: none here, so every one is listed as missing.
  assert.deepEqual(tested.premium.used, []); assert.ok(tested.premium.missing.includes('🚨') && tested.premium.missing.includes('🧪'));
  assert.deepEqual(alerts().map(c => c.body.chat_id).sort(), [EXTRA, ADMIN].sort());
  const before = alerts().length;
  // A new customer.
  const other = { id: 555000222, first_name: 'Ravi' };
  await t.update({ message: { message_id: 1, chat: { id: other.id, type: 'private' }, from: other, text: '/start' } }).expect(200);
  await t.update({ message: { message_id: 2, chat: { id: other.id, type: 'private' }, from: other, text: '/start' } }).expect(200);
  await flush();
  assert.equal(titled('NEW USER ALERT').length, 2); assert.match(titled('NEW USER ALERT')[0].body.text, /User Id: 555000222[\s\S]*Name: Ravi[\s\S]*Total Bot Users: 2/);
  // A delivered key: the payment, then the purchase with its key.
  await buy();
  assert.ok(t.fetcher.of('sendMessage').some(c => c.body.text?.includes('🔑 Key: <code>KEY-2</code>')), 'the key came in its own message');
  assert.equal(titled('NEW PAYMENT SUCCESS ALERT').length, 2);
  const sale = titled('NEW PURCHASE SUCCESS ALERT');
  assert.equal(sale.length, 2);
  assert.match(sale[0].body.text, /User Id: 555000111\n👤 User Name: @asha_k\n👤 Name: Asha\n✅ Product: WINDOWS KEY\n⏱ Validity: 1 Day\n💰 Paid: ₹120\.00\n🚫 Paid by: Wallet\n🔑 Key Issued: KEY-2\n🔢 Order No: #2\n🆔 Order ID: ORD-[0-9A-F]{16}\n/);
  // Stock is empty: the order is refunded and the admin is told.
  await buy();
  assert.match(said(t).text, /Out of Stock!/);
  assert.equal(titled('ORDER REFUNDED ALERT').length, 2);
  // A deposit, and the top-up when the gateway has the money.
  const gw = t.fetcher.gateway; gw.key = 'owner-panelpay-key';
  await t.as.post(`${base}/ctl/settings`, { values: { fampay_api_key: 'owner-panelpay-key', payment_provider: 'fampay' } }).expect(200);
  await t.update(t.press('amt:50')).expect(200);
  await flush();
  assert.match(titled('NEW DEPOSIT ALERT')[0].body.text, /Amount: ₹50\.00[\s\S]*Reference: ord_T1\n📝 For: Wallet top-up\n⏳ Status: Awaiting payment verification/);
  gw.orders.get('ord_T1').status = 'captured';
  await t.app.locals.botRuntime.sweep(); await flush();
  assert.equal(titled('NEW WALLET TOP-UP SUCCESS ALERT').length, 2);
  // Nobody but the two receivers ever got one, never through the shop bot, and another round sends nothing twice.
  await t.app.locals.botRuntime.sweep(); await flush();
  assert.equal(alerts().length, before + 14);
  assert.ok(alerts().every(c => c.body.chat_id === ADMIN || c.body.chat_id === EXTRA));
  assert.equal(t.fetcher.calls.filter(c => c.token === TOKEN && /ALERT/.test(String(c.body?.text ?? c.body?.caption ?? ''))).length, 0);
  // The sent text (it held a key) is not kept.
  assert.equal(Number((await t.pool.query("SELECT count(*) AS n FROM bot_admin_alerts WHERE body<>''")).rows[0].n), 0);
  // A kind the owner switched off is not sent.
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: '', events: { refund: false, payment: false } }).expect(200);
  await buy();
  assert.equal(alerts().length, before + 14);
  // Closed again by the admin: nothing more is sent and the owner's screen is shut.
  await t.as.post(`${base}/ctl/alerts`, { ...config, token: '' }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: false }).expect(200);
  await buy();
  assert.equal(alerts().length, before + 14);
  await t.as.post(`${base}/ctl/alerts`, config).expect(403);
});

// Polls instead of asking the runtime to send: this is what a real server does after a customer's button press.
const until = async (seen, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (seen()) return true; await new Promise(r => setTimeout(r, 20)); } return seen(); };

test('a real purchase sends the group message, the broadcast and the admin alerts by itself, with nothing but the customer\'s button press', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  const ALERT_TOKEN = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const GROUP = -1001234567890;
  const planId = t.product.plans[0].id;
  const other = { id: 555000222, first_name: 'Ravi' };
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update({ message: { message_id: 1, chat: { id: other.id, type: 'private' }, from: other, text: '/start' } }).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/alerts`, { on: true }).expect(200);
  // Exactly what the website's forms send.
  await t.as.post(`${base}/ctl/notify`, { broadcast_on: true, group_on: true, text: 'New sale: {name} bought {product}', group_chat: String(GROUP), group_topic: '77', buttons: [] }).expect(200);
  await t.as.post(`${base}/ctl/alerts`, { on: true, token: ALERT_TOKEN, send_admin: true, extra_ids: [], events: { deposit: true, topup: true, new_user: true, payment: true, purchase: true, refund: true } }).expect(200);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(t.fetcher.of('editMessageText').at(-1).body))).expect(200);
  const sale = () => t.fetcher.of('sendMessage').filter(c => String(c.body.text).startsWith('New sale: Asha'));
  const alerts = () => t.fetcher.calls.filter(c => c.method === 'sendMessage' && c.token === ALERT_TOKEN).map(c => c.body.text);
  assert.ok(await until(() => sale().length === 2 && alerts().length === 2), `sent by itself: ${sale().length} purchase messages, ${alerts().length} alerts`);
  assert.deepEqual(sale().map(c => c.body.chat_id).sort(), [GROUP, other.id].sort());
  assert.equal(sale().find(c => c.body.chat_id === GROUP).body.message_thread_id, 77);
  assert.ok(alerts().some(x => x.includes('NEW PAYMENT SUCCESS ALERT')) && alerts().some(x => x.includes('NEW PURCHASE SUCCESS ALERT')));
  // The owner's screen lists them as sent.
  assert.deepEqual((await t.as.get(`${base}/ctl/notify`).expect(200)).body.recent.map(r => r.state), ['done', 'done']);
  assert.deepEqual((await t.as.get(`${base}/ctl/alerts`).expect(200)).body.recent.map(r => r.state), ['done', 'done']);
  // The newest sale is shown as handled by this server and announced.
  const sold = async path => (await t.as.get(`${base}${path}`).expect(200)).body.last_sale;
  assert.deepEqual([(await sold('/ctl/notify')).sent, (await sold('/ctl/notify')).old_server, (await sold('/ctl/alerts')).sent], [true, false, true]);
  // A sale with both destinations off says why it was not announced.
  await t.as.post(`${base}/ctl/notify`, { broadcast_on: false, group_on: false, text: 'New sale: {name} bought {product}', group_chat: String(GROUP), group_topic: '77', buttons: [] }).expect(200);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(t.fetcher.of('editMessageText').at(-1).body))).expect(200);
  assert.ok(await until(() => alerts().length === 4), `${alerts().length} alerts after the second sale`);
  const quiet = await sold('/ctl/notify');
  assert.equal(quiet.sent, false); assert.equal(quiet.old_server, false); assert.match(quiet.note, /all switched off/);
  assert.equal(sale().length, 2);
  // A sale delivered by a copy of the server that stamps no version (an older deployment on the same database) is named as such.
  await t.pool.query("UPDATE bot_purchases SET served_by='' WHERE bot_id=$1", [t.bot.id]);
  assert.equal((await sold('/ctl/notify')).old_server, true);
  assert.equal((await sold('/ctl/alerts')).old_server, true);
  // Unlocking reseller is a payment too: the bot admin is told what it was for. It delivers no key, so it is not announced to customers.
  await t.as.post(`${base}/ctl/settings`, { values: { reseller_enabled: '1', reseller_upgrade_price: '250' } }).expect(200);
  await t.update(t.press('rslb')).expect(200);
  assert.ok(await until(() => alerts().length === 5), `${alerts().length} alerts after the reseller upgrade`);
  assert.match(alerts()[4], /NEW PAYMENT SUCCESS ALERT[\s\S]*Amount: ₹250\.00\n🚫 Paid by: Wallet\n🆔 Reference: ORD-[0-9A-F]{16}\n📝 For: Reseller upgrade\n/);
  assert.equal(sale().length, 2);
  await t.update(t.press('rslb')).expect(200);   // already a reseller: no second payment, no second alert
  await t.app.locals.botRuntime.alerts();
  assert.equal(alerts().length, 5);
});

test('a second copy of the server on the same database that keeps taking a bot over is named in that bot\'s log, once per copy', async () => {
  const t = await hostedBot();
  const mine = t.app.locals.botRuntime;
  const old = createBotRuntime({ pool: t.pool, fetcher: t.fetcher, env: { PUBLIC_URL: 'https://old-server.example.test' } });
  const warned = async () => (await t.pool.query("SELECT count(*) AS n FROM bot_events WHERE bot_id=$1 AND line LIKE 'Another copy of the shop server%'", [t.bot.id])).rows[0].n;
  // The server moving to a new address once is normal and is not reported.
  await old.sweep(); await mine.sweep();
  assert.equal(Number(await warned()), 0);
  for (let i = 0; i < 4; i++) { await old.sweep(); await mine.sweep(); }
  assert.equal(Number(await warned()), 2);   // each copy says it once (the stand-in for the old server runs today's code too)
  assert.equal((await t.pool.query('SELECT webhook_url FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0].webhook_url, `${BASE}/api/telegram/${t.bot.id}`);
  // A copy that has no address of its own switches the bot off again and again: reported the same way, still once.
  const blind = createBotRuntime({ pool: t.pool, fetcher: t.fetcher, env: {} });
  for (let i = 0; i < 4; i++) { await blind.sweep(); await mine.sweep(); }
  assert.equal(Number(await warned()), 2);
});

test('a button under a broadcast or a purchase message is sent in the colour its owner chose', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  await t.update(t.text('/start')).expect(200);
  const status = (await t.as.get(`${base}/broadcast`).expect(200)).body;
  assert.deepEqual(status.button_colors, ['red', 'green', 'blue', 'yellow']);
  const open = color => ({ label: 'Open shop', kind: 'bot', value: '', ...(color ? { color } : {}) });
  const link = color => ({ label: 'Channel', kind: 'link', value: 'https://t.me/raj_channel', color });
  await t.as.post(`${base}/broadcast`, { text: 'Offer', buttons: [open('pink')] }).expect(400);   // not a colour that can be chosen
  // Broadcast: red, green and blue are Telegram's own button colours; yellow has none, so it gets a yellow mark before its name.
  const keys = async (text, buttons) => {
    await t.as.post(`${base}/broadcast`, { text, buttons }).expect(201);
    await t.app.locals.botRuntime.sweep();
    return t.fetcher.of('sendMessage').find(c => c.body.text === text).body.reply_markup.inline_keyboard;
  };
  const shop = 'https://t.me/my_shop_bot?start=shop';
  assert.deepEqual(await keys('Red and green', [open('red'), link('green')]), [[{ text: 'Open shop', url: shop, style: 'danger' }, { text: 'Channel', url: 'https://t.me/raj_channel', style: 'success' }]]);
  assert.deepEqual(await keys('Blue and yellow', [open('blue'), link('yellow')]), [[{ text: 'Open shop', url: shop, style: 'primary' }, { text: '🟡 Channel', url: 'https://t.me/raj_channel' }]]);
  assert.deepEqual(await keys('No colour', [open()]), [[{ text: 'Open shop', url: shop }]]);
  // Purchase message: the colour is saved with the button and used for the message to all users and to a group or topic alike.
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  const config = { broadcast_on: true, group_on: true, text: '{name} bought {product}', group_chat: '-1001234567890', group_topic: '77', buttons: [open('green'), { label: 'Support', kind: 'dm', value: 'raj_help', color: 'yellow' }] };
  await t.as.post(`${base}/ctl/notify`, { ...config, buttons: [open('orange')] }).expect(400);
  await t.as.post(`${base}/ctl/notify`, config).expect(200);
  const saved = (await t.as.get(`${base}/ctl/notify`).expect(200)).body;
  assert.deepEqual(saved.button_colors, ['red', 'green', 'blue', 'yellow']);
  assert.deepEqual(saved.buttons, [open('green'), { label: 'Support', kind: 'dm', value: '@raj_help', color: 'yellow' }]);
  const coloured = [[{ text: 'Open shop', url: shop, style: 'success' }, { text: '🟡 Support', url: 'https://t.me/raj_help' }]];
  await t.as.post(`${base}/ctl/notify/test-me`).expect(200);
  await t.as.post(`${base}/ctl/notify/test`).expect(200);
  const samples = t.fetcher.of('sendMessage').filter(c => /^Rahul bought/.test(String(c.body.text)));
  assert.equal(samples.length, 2);
  assert.equal(samples[1].body.message_thread_id, 77);   // the topic
  for (const s of samples) assert.deepEqual(s.body.reply_markup.inline_keyboard, coloured);
});

test('an extra owner added on the website gets the Admin Panel, support tickets and maintenance access; a removed one loses them', async () => {
  const t = await hostedBot();
  const CO = { id: 6100224455, first_name: 'Partner' };
  const co = person(CO); const admin = person(ADMIN);
  const sentTo = id => t.fetcher.of('sendMessage').filter(c => c.body.chat_id === id);
  const lastRow = id => sentTo(id).at(-1).body.reply_markup.inline_keyboard.at(-1).map(b => b.callback_data);
  const owners = `/api/me/hosting/bots/${t.bot.id}/ctl/owners`;
  // Before being added this account is a customer like any other.
  await t.update(co.text('/start')).expect(200);
  assert.notDeepEqual(lastRow(CO.id), ['adm']);
  // The list refuses the bot admin itself, something that is not an ID, and more than the limit.
  await t.as.post(owners, { ids: ['8200000001'] }).expect(400);
  await t.as.post(owners, { ids: ['@partner'] }).expect(400);
  await t.as.post(owners, { ids: ['71000001', '71000002', '71000003', '71000004', '71000005', '71000006'] }).expect(400);
  const saved = (await t.as.post(owners, { ids: [String(CO.id), String(CO.id)] }).expect(200)).body;
  assert.deepEqual([saved.admin_tg_id, saved.ids, saved.max], ['8200000001', [String(CO.id)], 5]);
  assert.deepEqual((await t.as.get(owners).expect(200)).body.ids, [String(CO.id)]);
  // Now the extra owner has the Admin Panel, and the bot admin still has it.
  await t.update(co.text('/start')).expect(200);
  assert.deepEqual(lastRow(CO.id), ['adm']);
  await t.update(admin.text('/start')).expect(200);
  assert.deepEqual(lastRow(ADMIN.id), ['adm']);
  await t.update(co.press('adm')).expect(200);
  assert.doesNotMatch(t.fetcher.of('editMessageText').at(-1).body.text, /Hello, Partner!/);
  // A customer's ticket reaches both owners.
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press('tkt')).expect(200);
  await t.update(t.text('Need help')).expect(200);
  assert.match(sentTo(CO.id).at(-1).body.text, /Need help/); assert.match(sentTo(ADMIN.id).at(-1).body.text, /Need help/);
  // Maintenance does not lock an owner out.
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/settings`, { values: { bot_maintenance: '1' } }).expect(200);
  await t.update(co.text('/start')).expect(200);
  assert.match(sentTo(CO.id).at(-1).body.text, /Hello, Partner!/);
  // Removed: a customer again, and the shop in maintenance is closed to them.
  await t.as.post(owners, { ids: [] }).expect(200);
  await t.update(co.text('/start')).expect(200);
  assert.match(sentTo(CO.id).at(-1).body.text, /UNDER MAINTENANCE/);
});

test('details brought from an old bot show up: the admin sees phone, orders and wallet lines; the customer sees admin credits and refunds in History', async () => {
  const t = await hostedBot();
  const admin = person(ADMIN);
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  await t.update(t.text('/start')).expect(200);
  await t.update(admin.text('/start')).expect(200);
  const me = [t.bot.id, t.from.id];
  await t.pool.query("UPDATE bot_users SET phone='9876543210' WHERE bot_id=$1 AND tg_user_id=$2", me);
  await t.pool.query(`INSERT INTO bot_purchases(id,bot_id,tg_user_id,plan_id,item,price_paise,status,key_text,paid_by,old_ref,old_note,created_at) VALUES
    (gen_random_uuid(),$1,$2,gen_random_uuid(),'Hiji Root - 1 Days',5000,'completed','DTVN-KEY-1','wallet','PA-7DA4','', now() - interval '2 hours'),
    (gen_random_uuid(),$1,$2,gen_random_uuid(),'Hiji Root - 1 Days',5000,'refunded','','upi','PA-0B31','Refunded by admin 1', now() - interval '1 hour')`, me);
  await t.pool.query(`INSERT INTO bot_wallet_lines(id,bot_id,tg_user_id,delta_paise,note,ref,in_history,created_at) VALUES
    (gen_random_uuid(),$1,$2,30000,'Admin credit','',true,now() - interval '3 hours'),
    (gen_random_uuid(),$1,$2,-5000,'Purchase PA-7DA4','ORDER_DEBIT:PA-7DA4',false,now() - interval '2 hours')`, me);
  await t.update(admin.press(`adu:${t.from.id}`)).expect(200);
  assert.match(lastEdit().text, /Phone: <code>9876543210<\/code>/);
  assert.ok(lastEdit().reply_markup.inline_keyboard.flat().some(b => b.callback_data === `auh:${t.from.id}`));
  await t.update(admin.press(`auh:${t.from.id}`)).expect(200);
  const seen = lastEdit().text;
  for (const part of [/Orders<\/b> \(2/, /PA-7DA4/, /DTVN-KEY-1/, /Refunded · UPI · <code>PA-0B31/, /Refunded by admin 1/, /Wallet lines<\/b> \(2/, /\+₹300\.00 · Admin credit/, /−₹50\.00 · Purchase PA-7DA4/]) assert.match(seen, part);
  // A customer pressing the admin's button gets nothing of it.
  await t.update(t.press(`auh:${t.from.id}`)).expect(200);
  assert.doesNotMatch(lastEdit().text, /ORDERS & WALLET/);
  // The customer's own History shows the admin credit, not the line that only repeats a purchase.
  await t.update(t.press('orders')).expect(200);
  assert.match(lastEdit().text, /Admin credit · \+₹300\.00/); assert.doesNotMatch(lastEdit().text, /Purchase PA-7DA4/);
  // Owner's rule (2026-12-29): every order in the customer's History shows one ID, the bot's own number, unless the owner's design asks for the long one.
  await t.pool.query(`INSERT INTO bot_orders(id,bot_id,tg_user_id,plan_id,item,price_paise) SELECT id,bot_id,tg_user_id,plan_id,item,price_paise FROM bot_purchases WHERE old_ref='PA-7DA4'`);
  await t.pool.query(`INSERT INTO bot_orders(id,bot_id,tg_user_id,plan_id,item,price_paise) VALUES ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',$1,$2,gen_random_uuid(),'Hiji Root - 7 Days',9000)`, me);
  await t.update(t.press('profile')).expect(200);
  await t.update(t.press('orders')).expect(200);
  assert.match(lastEdit().text, /HIJI ROOT - 1 DAYS · −₹50\.00\n   🆔 <code>#1<\/code>/);
  assert.match(lastEdit().text, /HIJI ROOT - 7 DAYS · −₹90\.00\n   🆔 <code>#2<\/code>/);
  assert.doesNotMatch(lastEdit().text, /PA-7DA4|ORD-/);
  // With {order_ref} in the owner's line, the long ID shows instead: the old bot's own for an order brought from it.
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/design`, { screens: { orderline: { text: '{item} = {order_ref}', rows: [] } } }).expect(200);
  await t.update(t.press('orders')).expect(200);
  assert.match(lastEdit().text, /HIJI ROOT - 1 DAYS = PA-7DA4/);
  assert.match(lastEdit().text, /HIJI ROOT - 7 DAYS = ORD-1A2B3C4D5E6F4A7B/);
});

// Owner's rule (2026-12-20): the customer's money comes back by itself only when the API answers out of stock or insufficient balance.
test('an API that answers out of stock or insufficient balance gives the customer the money back at once; any other answer keeps the order waiting', async () => {
  const t = await hostedBot();
  const lastEdit = () => t.fetcher.of('editMessageText').at(-1).body;
  const planId = t.product.plans[0].id;
  await mapUpstream(t.pool, t.product);
  let answer = { status: 409, body: { ok: false, error: { message: 'Out of stock' } } };
  t.fetcher.provider = async () => ({ ok: answer.status < 400, status: answer.status, json: async () => answer.body });
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  const owner = async () => Number((await t.pool.query("SELECT balance_cents FROM users WHERE username='bot_owner'")).rows[0].balance_cents);
  const before = await owner();
  const buy = async () => { await t.update(t.press(`payw:${planId}`)).expect(200); await t.update(t.press(confirmButton(lastEdit()))).expect(200); };
  await buy();
  assert.match(said(t).text, /Out of Stock!/); assert.match(said(t).text, /Your ₹120 has been returned to your wallet/);
  assert.equal(await walletOf(t, t.from.id), 50000); assert.equal(await owner(), before);
  answer = { status: 402, body: { ok: false, error: { code: 'INSUFFICIENT_BALANCE', message: 'Top up' } } };
  await buy();
  assert.equal(await walletOf(t, t.from.id), 50000); assert.equal(await owner(), before);
  assert.deepEqual((await t.pool.query('SELECT status FROM bot_purchases WHERE bot_id=$1', [t.bot.id])).rows.map(r => r.status), ['refunded', 'refunded']);
  await t.app.locals.botRuntime.sweep();   // nothing more moves afterwards
  assert.equal(await walletOf(t, t.from.id), 50000);
  // Any other answer: the payment is held and the order waits.
  answer = { status: 400, body: { ok: false, error: { message: 'Something else' } } };
  await buy();
  assert.match(said(t).text, /ORDER PROCESSING/);
  assert.equal(await walletOf(t, t.from.id), 38000);
  assert.equal(Number((await t.pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [t.bot.id])).rows[0].n), 0);
});

test('the reseller banner is sent only when the bot owner switched it on: upgraded, deactivated, then reactivated', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`;
  await t.update(t.text('/start')).expect(200);
  const photos = () => t.fetcher.of('sendPhoto').filter(c => String(c.body.chat_id) === String(t.from.id));
  const flags = on => t.as.post(`${base}/ctl/users/${t.from.id}/flags`, { is_reseller: on }).expect(200);
  assert.equal((await t.as.get(`${base}/ctl/settings`).expect(200)).body.settings.reseller_banner, '0');
  // Off: the role changes, nothing is sent.
  assert.equal((await flags(true)).body.banner, false); await flags(false);
  assert.equal(photos().length, 0);
  await t.as.post(`${base}/ctl/settings`, { values: { reseller_banner: '1' } }).expect(200);
  // The customer had the role before, so this is a reactivation.
  assert.equal((await flags(true)).body.banner, true);
  assert.match(photos().at(-1).body.caption, /ROLE REACTIVATED/);
  await flags(true);   // unchanged: no second banner
  assert.equal(photos().length, 1);
  await flags(false);
  assert.match(photos().at(-1).body.caption, /ROLE DEACTIVATED/); assert.equal(photos().length, 2);
  // A ban switch alone never sends a banner.
  await t.as.post(`${base}/ctl/users/${t.from.id}/flags`, { is_banned: false }).expect(200);
  assert.equal(photos().length, 2);
  // A customer who buys the upgrade in the bot for the first time gets "upgraded".
  const other = { id: 555000222, first_name: 'Ravi', username: 'ravi_k' };
  await t.update(person(other).text('/start')).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { reseller_enabled: '1', reseller_upgrade_price: '250' } }).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=60000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, other.id]);
  await t.update(person(other).press('rslb')).expect(200);
  const sent = t.fetcher.of('sendPhoto').filter(c => String(c.body.chat_id) === String(other.id));
  assert.equal(sent.length, 1); assert.match(sent[0].body.caption, /ROLE UPGRADED/);
  assert.equal(sent[0].body.photo.type, 'image/jpeg'); assert.ok(sent[0].body.photo.size > 50000);
});

test('the gateway\'s own call delivers the key at once without waiting for the next round; the call itself is never trusted', async () => {
  const t = await hostedBot();
  const fam = t.fetcher.fam; fam.key = 'owner-famgateway-key';
  const planId = t.product.plans[0].id; const base = `/api/me/hosting/bots/${t.bot.id}`;
  await write(t.agent, 'put', '/api/admin/settings', { inr_per_usd: 15 }).expect(200);
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 40, reseller_price: 35 }).expect(200);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/famgateway`, { on: true }).expect(200);
  await t.as.post(`${base}/ctl/settings`, { values: { famgateway_api_key: 'owner-famgateway-key' } }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.update(t.press(`payu:${planId}`)).expect(200);
  const deposit = (await t.pool.query('SELECT * FROM bot_deposits')).rows[0];
  // The gateway was given this payment's own address on this server.
  assert.deepEqual(fam.hooks, [`${BASE}/api/webhooks/bot-pay/${deposit.id}`]);
  const keys = async () => Number((await t.pool.query("SELECT count(*) AS n FROM bot_purchases WHERE status='completed'")).rows[0].n);
  const hook = body => t.api.post(`/api/webhooks/bot-pay/${deposit.id}`).send(body).expect(200);
  // A call that claims "paid" while the gateway itself says unpaid gives nothing.
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await hook({ status: 'success', order_id: deposit.gateway_order_id, amount: '40.00', utr: 'FAKE' });
  assert.equal(await keys(), 0); assert.equal(await walletOf(t, t.from.id), 0);
  // Really paid: the call alone (no timer round) credits and delivers, once.
  Object.assign(fam.orders.get(deposit.gateway_order_id), { status: 'success', utr: 'UTR9', amount: '40.00', payable_amount: '40.00' });
  await t.pool.query('UPDATE bot_deposits SET checked_at=NULL');
  await hook('not even json');
  await t.app.locals.botRuntime.payments();   // waits for the key that the call started
  assert.equal(await keys(), 1); assert.match(said(t).text, /KEY-1/);
  await hook({}); await t.app.locals.botRuntime.payments();
  assert.equal(await keys(), 1);
  await t.api.post('/api/webhooks/bot-pay/not-an-id').send({}).expect(200);
  await t.api.post('/api/webhooks/bot-pay/00000000-0000-4000-8000-000000000000').send({}).expect(200);
});

// Owner's rule (2026-12-30): there is no automatic layout. On Half line a long name and a product under maintenance share a line
// like every other product; only the bot owner's Full line gives each product a line of its own.
test('on Half line every product shares a line, long names and maintenance ones too, until the owner picks Full line', async () => {
  const t = await hostedBot();
  const rows = async () => {
    await t.update(t.press('shop')).expect(200);
    return t.fetcher.of('editMessageText').at(-1).body.reply_markup.inline_keyboard.slice(0, -1).map(row => row.map(b => b.text));
  };
  for (const name of ['Vintage Ios', 'Migul Basic Ios (India)', 'Xll Team Ios', 'Ios Pro', 'Third Key']) {
    const made = await createProduct(t.agent, { price: '2.00', name });
    await t.pool.query('INSERT INTO bot_plan_prices(bot_id,plan_id,price_paise) VALUES ($1,$2,12000)', [t.bot.id, made.plans[0].id]);
    if (name === 'Third Key') await t.pool.query('UPDATE products SET disabled=true WHERE id=$1', [made.id]);
  }
  await t.update(t.text('/start')).expect(200);
  const shown = await rows(); const count = shown.flat().length;
  assert.ok(shown.flat().includes('MIGUL BASIC IOS (INDIA)')); assert.ok(shown.flat().includes('🛠️ THIRD KEY'));
  assert.deepEqual(shown.map(row => row.length), count % 2 ? [...Array((count - 1) / 2).fill(2), 1] : Array(count / 2).fill(2));
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/ctl/design/products-line`, { layout: 'full' }).expect(200);
  assert.deepEqual((await rows()).map(row => row.length), Array(count).fill(1));
});

// Owner's rule (2026-12-30): a message is as wide as its own text, with no empty space beside it, unless the bot owner asks for the widening.
test('a message is sent as written, and is widened to its buttons only when the owner switches that on', async () => {
  const t = await hostedBot();
  const route = `/api/me/hosting/bots/${t.bot.id}/ctl/design/wide-messages`;
  const start = async () => { await t.update(t.text('/start')).expect(200); return t.fetcher.of('sendMessage').at(-1).body.text; };
  assert.ok(!(await start()).includes('\u2800'));   // a new bot adds no blank line
  assert.equal((await t.as.get(`/api/me/hosting/bots/${t.bot.id}/ctl/design`).expect(200)).body.wide_messages, false);
  await t.as.post(route, { on: true }).expect(200);
  assert.ok((await start()).endsWith(`\n${WIDE_LINE}`));
  await t.as.post(route, { on: false }).expect(200);
  assert.ok(!(await start()).includes('\u2800'));
});

// Owner's rule (2026-12-29): every bot counts its own successful orders #1, #2 ...; a reseller upgrade is not one.
test('each bot numbers its own orders in turn, and a reseller upgrade takes no number', async () => {
  const t = await hostedBot();
  const order = async (id, item = 'Windows Key — 1 Day') => (await t.pool.query(`INSERT INTO bot_orders(id,bot_id,tg_user_id,item,price_paise) VALUES ($1,$2,555000111,$3,100) ON CONFLICT (id) DO NOTHING`, [id, t.bot.id, item]));
  const id = n => `00000000-0000-4000-8000-00000000000${n}`;
  await order(id(1)); await order(id(2), 'Reseller upgrade'); await order(id(1)); await order(id(3));
  const got = (await t.pool.query('SELECT order_no FROM bot_orders WHERE bot_id=$1 ORDER BY id', [t.bot.id])).rows.map(r => r.order_no);
  assert.deepEqual(got, [1, null, 2]);
});

test("a bot owner's own product name and button colour show in their bot only; the shop's product, its prices and a new Load stay as they were", async () => {
  const t = await hostedBot();
  const ctl = `/api/me/hosting/bots/${t.bot.id}/ctl`;
  const listed = async () => (await t.as.get(`${ctl}/products`).expect(200)).body;
  const mine = async () => (await listed()).products.find(p => p.pid === t.product.id);
  const shopRow = async () => (await t.pool.query('SELECT name,sku,source,source_ref FROM products WHERE id=$1', [t.product.id])).rows[0];
  const button = async () => { await t.update(t.press('shop')).expect(200); return t.fetcher.of('editMessageText').at(-1).body.reply_markup.inline_keyboard[0][0]; };
  await t.update(t.text('/start')).expect(200);
  assert.deepEqual((await listed()).product_look, { max_name: 40, colors: ['none', 'red', 'green', 'blue', 'yellow'], all_colors: ['none', 'blue', 'green'], all_color: '' });
  const before = await mine(); const shopBefore = await shopRow();
  assert.deepEqual([before.name, before.shop_name, before.color], ['Windows Key', 'Windows Key', 'blue']);
  assert.deepEqual(await button(), { text: 'WINDOWS KEY', callback_data: `prod:${t.product.id}`, style: 'primary' });

  // Renamed and recoloured: the bot shows the owner's name on the button and on the product's own screen.
  assert.deepEqual((await t.as.post(`${ctl}/products/${t.product.id}/look`, { name: '  Drip Nonroot ', color: 'green' }).expect(200)).body, { ok: true, name: 'Drip Nonroot', shop_name: 'Windows Key' });
  const after = await mine();
  assert.deepEqual([after.name, after.shop_name, after.color], ['Drip Nonroot', 'Windows Key', 'green']);
  assert.deepEqual(after.plans, before.plans);   // the same plans, ids, prices and margins
  assert.deepEqual(await shopRow(), shopBefore);   // nothing of the shop's product was written
  assert.deepEqual(await button(), { text: 'DRIP NONROOT', callback_data: `prod:${t.product.id}`, style: 'success' });
  await t.update(t.press(`prod:${t.product.id}`)).expect(200);
  const screen = t.fetcher.of('editMessageText').at(-1).body.text;
  assert.match(screen, /DRIP NONROOT/i); assert.doesNotMatch(screen, /WINDOWS KEY/i);
  assert.equal((await t.as.get(`${ctl}/categories`).expect(200)).body.products.find(p => p.pid === t.product.id).name, 'Drip Nonroot');

  // A Load from the shop finds the product by its id: the owner's name, colour and prices are all still there.
  await t.as.post(`${ctl}/products/load`).expect(200);
  const loaded = await mine();
  assert.deepEqual([loaded.name, loaded.shop_name, loaded.color], ['Drip Nonroot', 'Windows Key', 'green']);
  assert.deepEqual(loaded.plans.map(pl => [pl.id, pl.price]), before.plans.map(pl => [pl.id, pl.price]));

  // Only the colour: the name stays. Yellow is a dot before the name, "none" is a button with no colour.
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { color: 'yellow' }).expect(200);
  assert.deepEqual(await button(), { text: '🟡 DRIP NONROOT', callback_data: `prod:${t.product.id}` });
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { color: 'none' }).expect(200);
  assert.deepEqual(await button(), { text: 'DRIP NONROOT', callback_data: `prod:${t.product.id}` });
  // Under maintenance the button is red whatever colour was chosen, with the owner's name.
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { color: 'green' }).expect(200);
  await t.as.post(`${ctl}/products/${t.product.id}/flags`, { maintenance: true }).expect(200);
  assert.deepEqual(await button(), { text: '🛠️ DRIP NONROOT', callback_data: `pm:${t.product.id}`, style: 'danger' });
  await t.as.post(`${ctl}/products/${t.product.id}/flags`, { maintenance: false }).expect(200);

  // What cannot be a name or a colour is refused and changes nothing.
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { name: 'x'.repeat(41) }).expect(400);
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { name: 'two\nlines' }).expect(400);
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { color: 'pink' }).expect(400);
  await t.as.post(`${ctl}/products/00000000-0000-4000-8000-000000000009/look`, { name: 'Other' }).expect(404);
  assert.equal((await mine()).name, 'Drip Nonroot');
  // An empty name puts the shop's name back; the colour stays.
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { name: '' }).expect(200);
  assert.deepEqual(await button(), { text: 'WINDOWS KEY', callback_data: `prod:${t.product.id}`, style: 'success' });
  assert.deepEqual(await shopRow(), shopBefore);
});

test('a broadcast goes out in groups sent together; a message Telegram puts off is sent again and a customer who blocked the bot is counted', async () => {
  const t = await hostedBot();
  await t.update(t.text('/start')).expect(200);
  // 30 customers in all: more than one group of 25.
  for (let i = 1; i < 30; i++) await t.pool.query('INSERT INTO bot_users(bot_id,tg_user_id,name,username) VALUES ($1,$2,$3,$4)', [t.bot.id, 700000000 + i, `User ${i}`, '']);
  const late = 700000003, gone = 700000005; let putOff = 0;
  t.fetcher.refuse = (method, body) => {
    if (method !== 'sendMessage' || body.text !== 'Big sale') return null;
    if (body.chat_id === gone) return { error_code: 403, description: 'Forbidden: bot was blocked by the user' };
    if (body.chat_id === late && putOff++ < 2) return { error_code: 429, description: 'Too Many Requests: retry after 0' };
    return null;
  };
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/broadcast`, { text: 'Big sale' }).expect(201);
  const runtime = t.app.locals.botRuntime;
  const started = Date.now();
  // Asked for twice at the same moment (the timer and the check): the broadcast still goes out once.
  await Promise.all([runtime.broadcasts(), runtime.broadcasts()]);
  const took = Date.now() - started;
  const sale = t.fetcher.of('sendMessage').filter(c => c.body.text === 'Big sale');
  const perChat = id => sale.filter(c => c.body.chat_id === id).length;
  assert.equal(perChat(late), 3);   // put off twice, then delivered
  assert.equal(perChat(gone), 1);
  assert.equal(new Set(sale.map(c => c.body.chat_id)).size, 30);
  assert.equal(sale.length, 32);   // everyone else exactly once
  const state = (await t.as.get(`/api/me/hosting/bots/${t.bot.id}/broadcast`).expect(200)).body;
  assert.deepEqual([state.state, state.total, state.sent, state.failed, state.blocked], ['done', 30, 29, 0, 1]);
  assert.ok(took >= 900 && took < 4000, `two groups, one second apart (took ${took} ms)`);
  await runtime.broadcasts();   // finished: nothing is sent again
  assert.equal(t.fetcher.of('sendMessage').filter(c => c.body.text === 'Big sale').length, 32);
});

// Owner's rule (2026-12-31): one button colour that every product follows: default, blue or green; red is kept for maintenance.
test('the colour chosen for all products beats each product\'s own, red is refused, and maintenance stays red', async () => {
  const t = await hostedBot();
  const ctl = `/api/me/hosting/bots/${t.bot.id}/ctl`;
  const button = async () => { await t.update(t.press('shop')).expect(200); return t.fetcher.of('editMessageText').at(-1).body.reply_markup.inline_keyboard[0][0]; };
  await t.update(t.text('/start')).expect(200);
  await t.as.post(`${ctl}/products/${t.product.id}/look`, { color: 'yellow' }).expect(200);
  await t.as.post(`${ctl}/products/color`, { color: 'red' }).expect(400);
  await t.as.post(`${ctl}/products/color`, { color: 'green' }).expect(200);
  assert.equal((await button()).style, 'success');
  assert.equal((await t.as.get(`${ctl}/products`).expect(200)).body.products[0].color, 'green');
  await t.as.post(`${ctl}/products/color`, { color: 'none' }).expect(200);
  assert.deepEqual(await button(), { text: 'WINDOWS KEY', callback_data: `prod:${t.product.id}` });
  await t.as.post(`${ctl}/products/${t.product.id}/flags`, { maintenance: true }).expect(200);
  assert.equal((await button()).style, 'danger');
});

test("a banned owner's bot goes offline at once and answers nobody; an unban brings it back", async () => {
  const t = await hostedBot();
  const owner = (await t.pool.query("SELECT id FROM users WHERE username='bot_owner'")).rows[0].id;
  const running = async () => (await t.pool.query('SELECT running FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0].running;
  await write(t.agent, 'patch', `/api/admin/users/${owner}`, { status: 'banned', banReason: 'Spam' }).expect(200);
  assert.equal(await running(), false);
  assert.equal(t.fetcher.of('deleteWebhook').length, 1);
  const quiet = t.fetcher.of('sendMessage').length;
  await t.update(t.text('/start')).expect(200);
  assert.equal(t.fetcher.of('sendMessage').length, quiet);
  await t.app.locals.botRuntime.sweep();   // the periodic check does not restart it
  assert.equal(t.fetcher.of('setWebhook').length, 1);
  assert.equal((await t.pool.query("SELECT count(*) AS n FROM bot_events WHERE bot_id=$1 AND line LIKE '%account is banned%'", [t.bot.id])).rows[0].n, '1');
  await write(t.agent, 'patch', `/api/admin/users/${owner}`, { status: 'active' }).expect(200);
  assert.equal(await running(), true);
  assert.equal(t.fetcher.of('setWebhook').length, 2);
  await t.update(t.text('/start')).expect(200);
  assert.ok(t.fetcher.of('sendMessage').length > quiet);
});

test('the main admin switches any bot off and on; while it is off its owner cannot start it', async () => {
  const t = await hostedBot();
  const listed = async () => (await t.agent.get('/api/admin/hosted-bots').expect(200)).body.data.find(b => b.id === t.bot.id);
  assert.equal((await listed()).admin_off, false);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/active`, { on: false }).expect(200);
  const off = await listed();
  assert.equal(off.admin_off, true); assert.equal(off.running, false); assert.equal(off.owner_banned, false);
  assert.equal(t.fetcher.of('deleteWebhook').length, 1);
  const quiet = t.fetcher.of('sendMessage').length;
  await t.update(t.text('/start')).expect(200);
  assert.equal(t.fetcher.of('sendMessage').length, quiet);
  // The owner sees why, and neither Start nor Restart nor the periodic check brings it back.
  assert.equal((await t.as.get('/api/me/hosting').expect(200)).body.bots[0].admin_off, true);
  assert.equal((await t.as.post(`/api/me/hosting/bots/${t.bot.id}/running`, { running: true }).expect(409)).body.error, 'The admin switched this bot off. Only the admin can switch it on again.');
  await t.as.post(`/api/me/hosting/bots/${t.bot.id}/restart`).expect(200);
  await t.app.locals.botRuntime.sweep();
  assert.equal(t.fetcher.of('setWebhook').length, 1);
  // The bot's owner cannot use the admin's switch.
  await t.as.post(`/api/admin/hosted-bots/${t.bot.id}/active`, { on: true }).expect(r => assert.ok(r.status === 401 || r.status === 403));
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/active`, { on: true }).expect(200);
  assert.equal((await listed()).running, true);
  assert.equal(t.fetcher.of('setWebhook').length, 2);
});

// Owner's report (2027-01-02): the same purchase message arrived twice. Two copies of the server run on one database while Railway redeploys.
test('two copies of the server on one database send a waiting purchase message, admin alert and broadcast only once', async () => {
  const t = await hostedBot();
  const first = t.app.locals.botRuntime;
  const second = createBotRuntime({ pool: t.pool, fetcher: t.fetcher, env: { PUBLIC_URL: BASE }, pause: 0 });
  const GROUP = -1001234567890, ADMIN = 8200000001, ALERT_TOKEN = '987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const texts = text => t.fetcher.of('sendMessage').filter(c => c.body.text === text).map(c => c.body.chat_id).sort();
  await t.update(t.text('/start')).expect(200);
  for (const id of [555000222, 555000333]) await t.update({ message: { message_id: 1, chat: { id, type: 'private' }, from: { id, first_name: 'Ravi' }, text: '/start' } }).expect(200);
  const everyone = [555000111, 555000222, 555000333];
  await t.pool.query('UPDATE hosted_bots SET notify_allowed=true,alerts_allowed=true,alerts=$2::jsonb WHERE id=$1', [t.bot.id, JSON.stringify({ on: true, token: ALERT_TOKEN, send_admin: true, extra_ids: [], events: {} })]);
  const notice = (kind, body, chat = '') => t.pool.query(`INSERT INTO bot_purchase_notices(id,bot_id,purchase_id,kind,body,chat,buyer) VALUES (gen_random_uuid(),$1,gen_random_uuid(),$2,$3,$4,1) RETURNING id`, [t.bot.id, kind, body, chat]);
  // Purchase messages: one to the group, one to every customer.
  await notice('group', 'Once: group', String(GROUP)); await notice('broadcast', 'Once: everyone');
  await Promise.all([first.notices(), second.notices(), first.notices(), second.notices()]);
  assert.deepEqual(texts('Once: group'), [GROUP]);
  assert.deepEqual(texts('Once: everyone'), everyone);
  assert.deepEqual((await t.pool.query('SELECT state,claimed_by FROM bot_purchase_notices')).rows.map(r => [r.state, r.claimed_by]), [['done', null], ['done', null]]);
  // An admin alert.
  await t.pool.query("INSERT INTO bot_admin_alerts(id,bot_id,kind,ref,body) VALUES (gen_random_uuid(),$1,'purchase','once-1','Once: alert')", [t.bot.id]);
  await Promise.all([first.alerts(), second.alerts(), first.alerts(), second.alerts()]);
  assert.deepEqual(texts('Once: alert'), [ADMIN]);
  // A broadcast.
  await t.pool.query("INSERT INTO bot_broadcasts(id,bot_id,body,state,total) VALUES (gen_random_uuid(),$1,'Once: broadcast','running',3)", [t.bot.id]);
  await Promise.all([first.broadcasts(), second.broadcasts(), first.broadcasts(), second.broadcasts()]);
  assert.deepEqual(texts('Once: broadcast'), everyone);
  assert.deepEqual((await t.pool.query("SELECT state,sent FROM bot_broadcasts WHERE body='Once: broadcast'")).rows[0], { state: 'done', sent: 3 });
  // A message another copy is working on is left alone; once that copy has been silent for minutes (stopped mid-way), it is taken over.
  const held = (await notice('group', 'Once: held', String(GROUP))).rows[0].id;
  await t.pool.query('UPDATE bot_purchase_notices SET claimed_by=gen_random_uuid(),claimed_at=now() WHERE id=$1', [held]);
  await Promise.all([first.notices(), second.notices()]);
  assert.deepEqual(texts('Once: held'), []);
  await t.pool.query("UPDATE bot_purchase_notices SET claimed_at=now()-interval '10 minutes' WHERE id=$1", [held]);
  await Promise.all([first.notices(), second.notices()]);
  assert.deepEqual(texts('Once: held'), [GROUP]);
  // Telegram could not be reached: the message is let go and goes out, once, on a later round.
  await notice('group', 'Once: later', String(GROUP));
  t.fetcher.refuse = (method, body) => (body?.text === 'Once: later' ? { error_code: 429, description: 'Too Many Requests: retry after 1' } : null);
  await Promise.all([first.notices(), second.notices()]);
  t.fetcher.refuse = null;
  const before = texts('Once: later').length;
  await Promise.all([first.notices(), second.notices()]);
  assert.equal(texts('Once: later').length, before + 1);
});

test('a group and a channel that are the same chat get a purchase message once', async () => {
  const t = await hostedBot();
  const base = `/api/me/hosting/bots/${t.bot.id}`, planId = t.product.plans[0].id, CHAT = -1001234567890;
  const config = { broadcast_on: false, group_on: true, text: 'New sale: {product}', group_chat: '1001234567890', group_topic: '', channel_on: true, channel_chat: String(CHAT), buttons: [] };
  await t.as.post(`${base}/ctl/plans/${planId}`, { price: 120, reseller_price: 100 }).expect(200);
  await t.update(t.text('/start')).expect(200);
  await t.pool.query('UPDATE bot_users SET wallet_paise=50000 WHERE bot_id=$1 AND tg_user_id=$2', [t.bot.id, t.from.id]);
  await write(t.agent, 'post', `/api/admin/hosted-bots/${t.bot.id}/notify`, { on: true }).expect(200);
  // Saving it is refused with words that say why; with one of the two switched off it is fine.
  assert.match((await t.as.post(`${base}/ctl/notify`, config).expect(400)).body.error, /same chat/);
  await t.as.post(`${base}/ctl/notify`, { ...config, channel_on: false }).expect(200);
  // Saved like that before this rule existed: the purchase is still posted there only once.
  await t.pool.query('UPDATE hosted_bots SET notify=$2::jsonb WHERE id=$1', [t.bot.id, JSON.stringify(config)]);
  await t.update(t.press(`payw:${planId}`)).expect(200);
  await t.update(t.press(confirmButton(t.fetcher.of('editMessageText').at(-1).body))).expect(200);
  await t.app.locals.botRuntime.notices(); await t.app.locals.botRuntime.notices();
  assert.deepEqual(t.fetcher.of('sendMessage').filter(c => String(c.body.text).startsWith('New sale:')).map(c => c.body.chat_id), [CHAT]);
  assert.deepEqual((await t.pool.query('SELECT kind FROM bot_purchase_notices')).rows.map(r => r.kind), ['group']);
});
