import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { SCREENS, cleanDesign, designHtml, screenKeyboard, screenLook, screenText } from '../src/bot/design.js';
import { keyLines } from '../src/bot/screens.js';
import { createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const menuOf = bot => screenLook(bot, 'menu');
const withMenu = change => { const m = menuOf({}); return { screens: { menu: change({ text: m.text, rows: structuredClone(m.rows) }) } }; };

plain('a design that equals the standard one saves nothing, so the bot keeps the standard look', () => {
  assert.deepEqual(cleanDesign({ screens: {} }), { screens: {} });
  assert.deepEqual(cleanDesign(withMenu(m => m)), { screens: {} });
  const look = menuOf({ design: {} });
  assert.equal(look.custom, false);
  assert.deepEqual(screenKeyboard(look).map(row => row.map(b => b.text)), [['Shop Now'], ['My Profile', 'Add Balance'], ['All Orders', 'Referral'], ['Lucky Spin', 'How To Buy'], ['Top Buyers'], ['Services'], ['Unlock Reseller', 'Support']]);
});
plain('an owner can rename, recolour, move and hide buttons, but a button always does what it did', () => {
  const saved = cleanDesign({ screens: { menu: { text: 'Welcome to {shop}, {name}!', rows: [
    [{ id: 'addbal', label: ' 💰 Top up ', color: 'yellow' }, { id: 'shop', label: '🛒 Buy keys', color: 'red' }], [{ id: 'support', label: 'Help', color: 'none' }]] } } });
  const look = menuOf({ design: saved });
  assert.equal(look.custom, true);
  // Yellow is a 🟡 before the name (Telegram has no yellow), no colour sends no style, hidden buttons are gone.
  assert.deepEqual(screenKeyboard(look), [[{ text: '🟡 💰 Top up', callback_data: 'addbal' }, { text: '🛒 Buy keys', style: 'danger', callback_data: 'shop' }], [{ text: 'Help', callback_data: 'support' }]]);
  assert.equal(screenText(look, { shop: 'Raj & Sons', name: '<Asha>' }), 'Welcome to Raj &amp; Sons, &lt;Asha&gt;!');
});
plain('no new button, no button twice, no more than two on a line, and never without a name', () => {
  const refused = (design, message) => assert.throws(() => cleanDesign(design), error => error.status === 400 && message.test(error.message));
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'adm', label: 'Admin', color: 'red' }]] })), /New buttons cannot be added/);
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: 'A', color: 'red' }], [{ id: 'shop', label: 'B', color: 'red' }]] })), /twice/);
  refused(withMenu(m => ({ ...m, rows: [m.rows.flat().slice(0, 3)] })), /at most 2 buttons/);
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: '   ', color: 'red' }]] })), /Give every button a name/);
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: 'x'.repeat(41), color: 'red' }]] })), /at most 40 characters/);
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: 'Shop', color: 'pink' }]] })), /could not be read/);
  refused(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: 'Shop', color: 'red', callback_data: 'adm' }]] })), /could not be read/);
  refused(withMenu(m => ({ ...m, rows: [] })), /Keep at least one button/);
  refused(withMenu(m => ({ ...m, text: '  ' })), /Write the message/);
  refused(withMenu(m => ({ ...m, text: 'x'.repeat(1501) })), /at most 1500 characters/);
  refused({ screens: { admin: { text: 'x', rows: [] } } }, /no screen/);
  // Back cannot be removed from a screen behind the menu: the customer would be stuck there.
  refused({ screens: { profile: { text: 'Me', rows: [[{ id: 'keys', label: 'Keys', color: 'green' }]] } } }, /Back button cannot be removed/);
});
plain("an owner can add link buttons of their own: a name, a colour and an https link, at most five on a screen, and they only open that link", () => {
  const refused = (design, message) => assert.throws(() => cleanDesign(design), error => error.status === 400 && message.test(error.message));
  const link = (n, extra = {}) => ({ id: `link${n}`, label: `Channel ${n}`, color: 'blue', url: `https://t.me/mychannel${n}`, ...extra });
  const saved = cleanDesign(withMenu(m => ({ ...m, rows: [...m.rows, [link(1, { label: ' Our channel ' }), link(2, { color: 'none' })]] })));
  const look = menuOf({ design: saved });
  assert.deepEqual(screenKeyboard(look).at(-1), [{ text: 'Our channel', style: 'primary', url: 'https://t.me/mychannel1' }, { text: 'Channel 2', url: 'https://t.me/mychannel2' }]);
  assert.equal(screenKeyboard(look)[0][0].callback_data, 'shop');   // the bot's own buttons still do their job
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [link(1, { url: 'http://example.com' })]] })), /must start with https:\/\//);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [link(1, { url: 'javascript:alert(1)' })]] })), /must start with https:\/\//);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [link(1, { url: 'tg://resolve?domain=x' })]] })), /must start with https:\/\//);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [{ id: 'link1', label: 'No link', color: 'red' }]] })), /must start with https:\/\//);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [link(1, { label: ' ' })]] })), /Give every button a name/);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [link(1)], [link(1)]] })), /twice/);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, ...[1, 2, 3, 4, 5, 6].map(n => [link(n)])] })), /at most 5 link buttons/);
  refused(withMenu(m => ({ ...m, rows: [...m.rows, [{ ...link(1), id: 'mylink' }]] })), /New buttons cannot be added/);
  // A link typed onto one of the bot's own buttons is dropped: that button keeps doing its own job.
  const own = cleanDesign(withMenu(m => ({ ...m, rows: [[{ id: 'shop', label: 'Shop', color: 'red', url: 'https://evil.example' }]] })));
  assert.deepEqual(screenKeyboard(menuOf({ design: own })), [[{ text: 'Shop', style: 'danger', callback_data: 'shop' }]]);
});
plain("nothing an owner types can make Telegram refuse the message: only closed <b> <i> <u> <s> <code> format text", () => {
  assert.equal(designHtml('<b>Sale</b> 5 < 6 & more'), '<b>Sale</b> 5 &lt; 6 &amp; more');
  assert.equal(designHtml('<b>open'), '<b>open</b>');
  assert.equal(designHtml('a</b> <script>x</script>'), 'a&lt;/b&gt; &lt;script&gt;x&lt;/script&gt;');
  assert.equal(designHtml('<b><i>x</b></i>'), '<b><i>x&lt;/b&gt;</i></b>');
  assert.equal(designHtml('<code><b>k</b></code>'), '<code>&lt;b&gt;k&lt;/b&gt;</code>');
});
plain('every button of the start menu, and My Keys on the profile, opens a screen the owner can design', () => {
  const ids = new Set(SCREENS.map(s => s.id));
  const menu = SCREENS.find(s => s.id === 'menu');
  assert.deepEqual(menu.buttons.filter(b => !ids.has(b.opens)).map(b => b.id), []);
  assert.deepEqual(['orders', 'top', 'svcs', 'reseller'].map(id => menu.buttons.find(b => b.id === id).opens), ['orders', 'top', 'svcs', 'reseller']);
  assert.equal(SCREENS.find(s => s.id === 'profile').buttons.find(b => b.id === 'keys').opens, 'keys');
  for (const s of SCREENS) for (const b of s.buttons) assert.ok(!b.opens || ids.has(b.opens), `${s.id}.${b.id}`);
  // Back on My Keys returns to the profile it was opened from.
  assert.deepEqual(screenKeyboard(screenLook({}, 'keys')).at(-1), [{ text: 'Back', style: 'danger', callback_data: 'profile' }]);
});
plain('the Unlock Reseller button shows the real price and a reseller sees only Back', () => {
  const look = screenLook({}, 'reseller');
  const values = { price: '₹250.00', bot: 'my_shop_bot', balance: '₹7.00' };
  assert.deepEqual(screenKeyboard(look, {}, null, values).map(row => row.map(b => [b.text, b.callback_data])), [[['Unlock Reseller (₹250.00)', 'rslc']], [['Add Balance', 'addbal']], [['Back', 'menu']]]);
  assert.deepEqual(screenKeyboard(look, { unlock: null, addbal: null }, null, values).map(row => row.map(b => b.text)), [['Back']]);
  assert.match(screenText(look, values), /Upgrade Price: ₹250\.00/);
});
plain('the Product screen repeats its plan button once for every plan, in the owner\'s own name, colour and width', () => {
  const plans = [['1 Day', '₹35.00', 'p1'], ['7 Days', '₹150.00', 'p2'], ['30 Days', '₹450.00', 'p3']].map(([plan, price, id]) => ({ values: { plan, price }, target: { callback_data: `plan:${id}` } }));
  const draw = look => screenKeyboard(look, {}, null, { product: 'Netflix' }, { plan: plans }).map(row => row.map(b => [b.text, b.style ?? '', b.callback_data]));
  // Never redesigned: exactly the buttons the bot always had.
  const standard = screenLook({}, 'product');
  assert.deepEqual(draw(standard), [[['1 Day — ₹35.00', 'success', 'plan:p1']], [['7 Days — ₹150.00', 'success', 'plan:p2']], [['30 Days — ₹450.00', 'success', 'plan:p3']], [['Back', 'danger', 'shop']]]);
  assert.match(screenText(standard, { PRODUCT: 'NETFLIX' }), /^🔑 <b>NETFLIX<\/b>\n.*\n\n📊 <b>PLANS &amp; PRICING:<\/b>\n.*\n\n\{plans\}\n🎯 <b>SELECT YOUR PLAN:<\/b>\n/);
  // Renamed, recoloured and on a half line: two plans side by side, each still opening its own plan.
  const saved = cleanDesign({ screens: { product: { text: 'Buy {product}\n{plans}', rows: [[{ id: 'plan', label: '🔥 {plan} · {price}', color: 'blue' }, { id: 'back', label: 'Shop', color: 'red' }]] } } });
  assert.deepEqual(draw(screenLook({ design: saved }, 'product')), [[['🔥 1 Day · ₹35.00', 'primary', 'plan:p1'], ['🔥 7 Days · ₹150.00', 'primary', 'plan:p2']], [['🔥 30 Days · ₹450.00', 'primary', 'plan:p3'], ['Shop', 'danger', 'shop']]]);
  // The plan button cannot be removed, and its name keeps {plan} so the plans can be told apart.
  const product = change => () => cleanDesign({ screens: { product: change({ text: standard.text, rows: structuredClone(standard.rows) }) } });
  assert.throws(product(p => ({ ...p, rows: [p.rows[1]] })), /cannot be removed from the Product screen/);
  assert.throws(product(p => { p.rows[0][0].label = 'Buy now'; return p; }), /Keep \{plan\} in the name/);
  // A product is opened from the Shop preview.
  assert.equal(SCREENS.find(s => s.id === 'shop').sample.flat().every(b => b.opens === 'product'), true);
});
plain('damaged saved data falls back to the standard screen', () => {
  for (const design of [{ screens: { menu: { text: '', rows: [] } } }, { screens: { menu: 'x' } }, { screens: null }, null, 'x']) assert.equal(menuOf({ design }).custom, false);
  assert.equal(SCREENS.every(s => cleanDesign({ screens: { [s.id]: { text: screenLook({}, s.id).text, rows: screenLook({}, s.id).rows } } }).screens[s.id] === undefined), true);
});

// A stand-in for Telegram that records every call; `refuse(body)` makes it answer 400 for the bodies it picks.
function telegram() {
  const calls = [];
  const f = async (url, init) => {
    const method = String(url).split('/').pop(); const body = init?.body && !(init.body instanceof FormData) ? JSON.parse(init.body) : null;
    calls.push({ method, body });
    if (f.refuse?.(body, method)) return { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' } : true }) };
  };
  f.of = method => calls.filter(c => c.method === method);
  return f;
}
async function shop() {
  const fetcher = telegram();
  const h = await harness({ fetcher, env: { PUBLIC_URL: 'https://shop-server.example.test', SPIN_DELAY_MS: '0' } });
  await createUser(h.agent, 'bot_owner', { startingBalance: '10' });
  await createUser(h.agent, 'other_seller', { startingBalance: '10' });
  const plan = (await write(h.agent, 'post', '/api/admin/hosting-plans', { label: '1 Day', days: 1, price: '1.00' }).expect(201)).body;
  await write(h.agent, 'put', '/api/admin/settings', { hosting_enabled: true, hosting_max_bots: 2, inr_per_usd: 25 }).expect(200);
  const signIn = async username => {
    const token = (await h.api.post('/api/auth/login').set('X-Session-Mode', 'bearer').send({ username, password: 'seller-pass' }).expect(200)).body.token;
    const auth = r => r.set('Authorization', `Bearer ${token}`);
    return { get: path => auth(h.api.get(path)), post: (path, body = {}) => auth(h.api.post(path)).send(body) };
  };
  const as = await signIn('bot_owner');
  const bot = (await as.post('/api/me/hosting/bots', { planId: plan.id, name: 'Raj Keys', token: TOKEN, adminId: '8200000001', idempotencyKey: 'dsg-buy-01' }).expect(201)).body.bot;
  const secret = fetcher.of('setWebhook')[0].body.secret_token;
  let n = 0;
  const from = { id: 555000111, first_name: 'Asha', username: 'asha_k' };
  const update = payload => h.api.post(`/api/telegram/${bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', secret).send({ update_id: ++n, ...payload }).expect(200);
  const start = () => update({ message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: '/start' } });
  const press = data => update({ callback_query: { id: 'cb1', from, data, message: { message_id: 7, chat: { id: from.id, type: 'private' } } } });
  const base = `/api/me/hosting/bots/${bot.id}`;
  await h.pool.query('UPDATE hosted_bots SET wide_messages=false WHERE id=$1', [bot.id]);   // exact wording below; the width line is tested in bot-runtime
  return { ...h, fetcher, as, signIn, bot, base, start, press };
}
const names = call => call.body.reply_markup.inline_keyboard.map(row => row.map(b => b.text));

test("the Design page starts from the standard design, and a saved design is what the bot's customers see", async () => {
  const t = await shop();
  const view = (await t.as.get(`${t.base}/ctl/design`).expect(200)).body;
  assert.deepEqual(view.screens.map(s => s.id), ['menu', 'shop', 'product', 'profile', 'addbal', 'ref', 'spin', 'howto', 'support', 'keys', 'keyline', 'orders', 'orderline', 'top', 'svcs', 'reseller', 'key']);
  const menu = view.screens[0];
  assert.equal(menu.custom, false); assert.equal(menu.text, menu.default_text); assert.deepEqual(menu.rows, menu.default_rows);
  // Untouched: the standard start menu.
  await t.start();
  const first = t.fetcher.of('sendMessage').at(-1);
  assert.match(first.body.text, /RAJ KEYS/); assert.match(first.body.text, /Hello, Asha!/);
  assert.deepEqual(names(first)[1], ['My Profile', 'Add Balance']);

  const saved = (await t.as.post(`${t.base}/ctl/design`, { screens: {
    menu: { text: '<b>Welcome {name}</b> to {shop}', rows: [[{ id: 'shop', label: '🛒 Buy keys', color: 'blue' }], [{ id: 'profile', label: 'Me', color: 'none' }, { id: 'support', label: 'Help', color: 'red' }]] },
    profile: { text: 'You have {balance}', rows: [[{ id: 'back', label: '⬅️ Home', color: 'none' }], [{ id: 'keys', label: 'Keys', color: 'green' }]] },
    spin: { text: view.screens.find(s => s.id === 'spin').text, rows: view.screens.find(s => s.id === 'spin').rows },
  } }).expect(200)).body;
  // Only what differs from the standard design is the owner's own.
  assert.deepEqual(saved.screens.filter(s => s.custom).map(s => s.id), ['menu', 'profile']);
  assert.deepEqual(Object.keys((await t.pool.query('SELECT design FROM hosted_bots WHERE id=$1', [t.bot.id])).rows[0].design.screens), ['menu', 'profile']);

  await t.start();
  const mine = t.fetcher.of('sendMessage').at(-1);
  assert.equal(mine.body.text, '<b>Welcome Asha</b> to Raj Keys');
  assert.deepEqual(mine.body.reply_markup.inline_keyboard, [[{ text: '🛒 Buy keys', style: 'primary', callback_data: 'shop' }], [{ text: 'Me', callback_data: 'profile' }, { text: 'Help', style: 'danger', callback_data: 'support' }]]);
  // A step further in: the profile in the owner's words, its Add Balance button hidden, Back still leading to the menu.
  await t.press('profile');
  const profile = t.fetcher.of('editMessageText').at(-1);
  assert.equal(profile.body.text, 'You have ₹0.00');
  assert.deepEqual(profile.body.reply_markup.inline_keyboard, [[{ text: '⬅️ Home', callback_data: 'menu' }], [{ text: 'Keys', style: 'success', callback_data: 'keys' }]]);
  // A hidden button's page still works for someone holding an old message, and a screen left alone is still standard.
  await t.press('spin');
  assert.match(t.fetcher.of('editMessageText').at(-1).body.text, /LUCKY SPIN/);

  // The bot's own admin still gets the Admin Panel button, which is not part of any design.
  const admin = { id: 8200000001, first_name: 'Owner' };
  await t.api.post(`/api/telegram/${t.bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', t.fetcher.of('setWebhook')[0].body.secret_token)
    .send({ update_id: 900, message: { message_id: 1, chat: { id: admin.id, type: 'private' }, from: admin, text: '/start' } }).expect(200);
  assert.deepEqual(names(t.fetcher.of('sendMessage').at(-1)).at(-1), ['Admin Panel']);

  // Saving the standard design again puts everything back.
  await t.as.post(`${t.base}/ctl/design`, { screens: {} }).expect(200);
  await t.start();
  assert.deepEqual(names(t.fetcher.of('sendMessage').at(-1))[0], ['Shop Now']);
});

test('a design is refused with the reason, belongs to its own bot only, and can never stop the bot', async () => {
  const t = await shop();
  const bad = await t.as.post(`${t.base}/ctl/design`, { screens: { menu: { text: 'Hi', rows: [[{ id: 'adm', label: 'Admin', color: 'red' }]] } } }).expect(400);
  assert.match(bad.body.error, /New buttons cannot be added/);
  const other = await t.signIn('other_seller');
  await other.get(`${t.base}/ctl/design`).expect(404);
  await other.post(`${t.base}/ctl/design`, { screens: {} }).expect(404);

  await t.as.post(`${t.base}/ctl/design`, { screens: { menu: { text: 'My own start text', rows: [[{ id: 'shop', label: 'Go', color: 'green' }]] } } }).expect(200);
  // Telegram refuses the owner's version: the customer still gets the standard menu, and the owner reads why in the bot's log.
  t.fetcher.refuse = body => String(body?.text ?? '').includes('My own start text');
  await t.start();
  const sent = t.fetcher.of('sendMessage').at(-1);
  assert.match(sent.body.text, /Hello, Asha!/);
  assert.deepEqual(names(sent)[0], ['Shop Now']);
  const log = (await t.pool.query('SELECT line FROM bot_events WHERE bot_id=$1 ORDER BY id DESC LIMIT 1', [t.bot.id])).rows[0].line;
  assert.match(log, /could not be shown, so the standard one was used/);
});

test("the screens behind the menu show in the owner's own design, with the bot's own lists kept under it", async () => {
  const t = await shop();
  await t.as.post(`${t.base}/ctl/settings`, { values: { reseller_enabled: '1', reseller_upgrade_price: '250' } }).expect(200);
  await t.start();
  const last = () => t.fetcher.of('editMessageText').at(-1).body;
  // Untouched: exactly the standard screens.
  await t.press('reseller');
  assert.match(last().text, /BECOME A RESELLER TODAY!/); assert.match(last().text, /Pay just ₹250\.00 once/); assert.match(last().text, /The price is taken from your wallet one time only\./);
  assert.deepEqual(names({ body: last() }), [['Unlock Reseller (₹250.00)'], ['Add Balance'], ['Back']]);
  await t.press('orders');
  assert.equal(last().text, '📜 <b>ALL HISTORY</b>\n━━━━━━━━━━━━━━━\n\n— 💎 Total spent: ₹0.00 (0 orders)\n— 📥 Total deposited: ₹0.00 (0 deposits)\n\nNo orders or deposits yet.');
  await t.press('keys');
  assert.equal(last().text, '🛍️ ━━ MY ORDERS ━━ 🛍️\n\nNo keys yet. Buy your first product from the shop.');
  assert.deepEqual(last().reply_markup.inline_keyboard.map(row => row.map(b => [b.text, b.callback_data])), [[['Glory Status', 'gst']], [['Back', 'profile']]]);
  await t.press('svcs');
  assert.match(last().text, /SERVICES/); assert.match(last().text, /being set up/);
  await t.press('top');
  assert.match(last().text, /^🏆 <b>MONTHLY TOP BUYERS<\/b>\n━+\n📅 <b>.+ \(IST\)<\/b>\n🔄 Rankings reset on the 1st\n\nNo completed purchases this month yet\./);
  assert.deepEqual(names({ body: last() }), [['Refresh'], ['Back']]);

  await t.as.post(`${t.base}/ctl/design`, { screens: {
    reseller: { text: 'Join for {price}', rows: [[{ id: 'unlock', label: 'Pay {price}', color: 'blue' }], [{ id: 'back', label: 'Home', color: 'none' }]] },
    top: { text: '<b>Winners of {month}</b>', rows: [[{ id: 'back', label: 'Home', color: 'none' }]] },
    orders: { text: 'Spent {spent}', rows: [[{ id: 'back', label: 'Home', color: 'none' }]] },
  } }).expect(200);
  await t.press('reseller');
  assert.equal(last().text, 'Join for ₹250.00\n\nThe price is taken from your wallet one time only.');
  assert.deepEqual(last().reply_markup.inline_keyboard, [[{ text: 'Pay ₹250.00', style: 'primary', callback_data: 'rslc' }], [{ text: 'Home', callback_data: 'menu' }]]);
  await t.press('top');
  assert.match(last().text, /^<b>Winners of .+<\/b>\n🔄 Rankings reset/);
  assert.deepEqual(names({ body: last() }), [['Home']]);
  await t.press('orders');
  assert.equal(last().text, 'Spent ₹0.00\n\nNo orders or deposits yet.');
});

test("the admin's default design is copied into every bot created afterwards; older bots and later changes to the default leave a bot alone", async () => {
  const t = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/design';
  // Nothing saved yet: the default is the standard design, without the per-bot product width.
  const first = (await t.agent.get(PATH).expect(200)).body;
  assert.equal(first.screens[0].custom, false); assert.equal('products_full_line' in first, false);
  // Premium emojis belong to one bot each, so the default refuses them; a seller cannot reach the default at all.
  const menu = first.screens[0];
  assert.match((await write(t.agent, 'post', PATH, { screens: { menu: { text: 'Hi {e1}', rows: menu.default_rows } } }).expect(400)).body.error, /Premium emojis belong to one bot each/);
  assert.match((await write(t.agent, 'post', PATH, { screens: { menu: { text: 'Hi', rows: [[{ id: 'shop', label: 'Go', color: 'green', icon: 3 }]] } } }).expect(400)).body.error, /Premium emojis belong to one bot each/);
  assert.ok([401, 403].includes((await t.as.get(PATH)).status));

  const saved = (await write(t.agent, 'post', PATH, { screens: { menu: { text: 'Welcome to {shop}, {name}!', rows: [[{ id: 'shop', label: '🛒 Buy now', color: 'blue' }], [{ id: 'support', label: 'Help', color: 'red' }]] } } }).expect(200)).body;
  assert.equal(saved.screens[0].custom, true);
  assert.equal((await t.agent.get(PATH).expect(200)).body.screens[0].text, 'Welcome to {shop}, {name}!');
  // The bot that already existed keeps the standard design.
  const old = (await t.as.get(`${t.base}/ctl/design`).expect(200)).body.screens[0];
  assert.equal(old.custom, false); assert.equal(old.text, old.default_text);
  // ...but its reset button now puts back the admin's default; a screen the admin left alone resets to the standard one.
  assert.equal(old.reset_text, 'Welcome to {shop}, {name}!'); assert.deepEqual(old.reset_rows.map(row => row.map(b => b.label)), [['🛒 Buy now'], ['Help']]);
  const other = (await t.as.get(`${t.base}/ctl/design`).expect(200)).body.screens[1];
  assert.equal(other.reset_text, other.default_text); assert.deepEqual(other.reset_rows, other.default_rows);
  // The admin's own page resets to the standard design.
  assert.equal(saved.screens[0].reset_text, saved.screens[0].default_text);

  // A bot created now starts with the default, and its owner can still change it.
  const plan = (await t.as.get('/api/me/hosting').expect(200)).body.plans[0];
  const made = (await t.as.post('/api/me/hosting/bots', { planId: plan.id, name: 'New Keys', token: '987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', adminId: '8200000001', idempotencyKey: 'dsg-buy-02' }).expect(201)).body.bot;
  const mine = `/api/me/hosting/bots/${made.id}/ctl/design`;
  const view = (await t.as.get(mine).expect(200)).body.screens[0];
  assert.equal(view.custom, true); assert.equal(view.text, 'Welcome to {shop}, {name}!');
  assert.deepEqual(view.rows.map(row => row.map(b => b.label)), [['🛒 Buy now'], ['Help']]);
  // Changing the default later does not reach the bot that was already created.
  await write(t.agent, 'post', PATH, { screens: {} }).expect(200);
  assert.equal((await t.as.get(mine).expect(200)).body.screens[0].text, 'Welcome to {shop}, {name}!');
  await t.as.post(mine, { screens: {} }).expect(200);
  assert.equal((await t.as.get(mine).expect(200)).body.screens[0].custom, false);
});

// Owner's rule (2026-12-22): the key comes as a message of its own with no button under it, and a bot owner may reword it.
plain('the key message has no buttons, keeps the standard wording until the owner rewrites it, and can never lose the key', async () => {
  const { purchaseMessage } = await import('../src/bot/screens.js');
  const outcome = { state: 'completed', purchase: { item: 'Tom & Jerry — 7 Days', key_text: 'K<1>', price_paise: 15000, guild_id: '', order_no: 7 } };
  const standard = purchaseMessage(outcome, {});
  assert.equal(standard.keyboard, undefined);
  assert.equal(standard.text, '✅ Payment Successful!\n\n🎮 Game: Tom &amp; Jerry\n\n⏳ Duration: 7 Days\n\n📦Quantity :1\n\n🔑 Key: <code>K&lt;1&gt;</code>\n\n🧾 Order: #7\n\n🙏 Thank you for your purchase!');
  // An item without a plan leaves the plan's line out.
  assert.equal(purchaseMessage({ ...outcome, purchase: { ...outcome.purchase, item: 'Solo' } }, {}).text, '✅ Payment Successful!\n\n🎮 Game: Solo\n\n📦Quantity :1\n\n🔑 Key: <code>K&lt;1&gt;</code>\n\n🧾 Order: #7\n\n🙏 Thank you for your purchase!');
  const design = cleanDesign({ screens: { key: { text: '<b>{SHOP}</b>\n{product} / {plan} / {paid}\nYour key: <code>{key}</code>', rows: [] } } });
  const bot = { name: 'Raj Keys', settings: {}, design };
  const own = purchaseMessage(outcome, {}, { bot });
  assert.equal(own.text, '<b>RAJ KEYS</b>\nTom &amp; Jerry / 7 Days / ₹150.00\nYour key: <code>K&lt;1&gt;</code>'); assert.equal(own.keyboard, undefined); assert.equal(own.custom, true);
  // The standard message stays reachable for a design Telegram refuses.
  assert.equal(purchaseMessage(outcome, {}, { bot, standard: true }).text, standard.text);
  const refused = (screen, message) => assert.throws(() => cleanDesign({ screens: { key: screen } }), error => error.status === 400 && message.test(error.message));
  refused({ text: 'Thank you!', rows: [] }, /Keep \{key\} in the Key message/);
  refused({ text: 'Key: {key}', rows: [[{ id: 'link1', label: 'Channel', color: 'blue', url: 'https://t.me/x' }]] }, /has no buttons/);
  refused({ text: 'Key: {key}', rows: [[{ id: 'keys', label: 'My Keys', color: 'green' }]] }, /has no buttons/);
});

plain('My Keys lists every key in the owner\'s MY ORDERS design, and a bot owner can reword each order but never drop the key', () => {
  const keys = [{ item: 'AimHack Non Root Android — 1 Hour', key_text: 'AMHK-403A-A215-D3B0', guild_id: '', price_paise: 900, created_at: '2026-10-18T18:58:47Z' },
    { item: 'Gift <Card>', key_text: '6305626837', guild_id: '', price_paise: 1800, created_at: '2026-10-18T10:12:38Z' }];
  assert.equal(screenLook({}, 'keys').text, '🛍️ ━━ MY ORDERS ━━ 🛍️');
  assert.deepEqual(keyLines(keys, screenLook({}, 'keyline')), [
    '🎮 AimHack Non Root Android\n   ⏳ 1 Hour\n   🔑 <code>AMHK-403A-A215-D3B0</code>\n   💰 ₹9.00 │ 📅 2026-10-19 00:28:47\n━━━━━━━━━━━━━━━━━━━━━━',
    // An item without a plan has no plan line.
    '🎮 Gift &lt;Card&gt;\n   🔑 <code>6305626837</code>\n   💰 ₹18.00 │ 📅 2026-10-18 15:42:38\n━━━━━━━━━━━━━━━━━━━━━━']);
  const saved = cleanDesign({ screens: { keyline: { text: '{PRODUCT} ({plan}) = {key} for {paid}', rows: [] } } });
  assert.deepEqual(keyLines(keys.slice(0, 1), screenLook({ design: saved }, 'keyline')), ['AIMHACK NON ROOT ANDROID (1 Hour) = AMHK-403A-A215-D3B0 for ₹9.00']);
  assert.throws(() => cleanDesign({ screens: { keyline: { text: '{product} {plan}', rows: [] } } }), error => error.status === 400 && /Keep \{key\}/.test(error.message));
  assert.throws(() => cleanDesign({ screens: { keyline: { text: `{key}${'x'.repeat(250)}`, rows: [] } } }), error => error.status === 400 && /at most 250 characters/.test(error.message));
});
