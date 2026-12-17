import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { cleanDesign, screenKeyboard, screenLook, screenText } from '../src/bot/design.js';
import { emojiHtml, emojisInMessage } from '../src/bot/emojis.js';
import { createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const ADMIN = 8200000001;
const book = new Map([[1, { id: '5368324170671202286', fallback: '👍' }]]);
// A message as Telegram delivers it: every premium emoji is a "custom_emoji" entity over the normal emoji that stands in for it.
const emojiMessage = (...ids) => ({ text: ids.map(() => '🔥').join(' '), entities: ids.map((id, i) => ({ type: 'custom_emoji', offset: i * 3, length: 2, custom_emoji_id: id })) });

plain('the premium emojis of a message are read once each, with the normal emoji that stands in', () => {
  assert.deepEqual(emojisInMessage(emojiMessage('111', '222', '111')), [{ id: '111', fallback: '🔥' }, { id: '222', fallback: '🔥' }]);
  assert.deepEqual(emojisInMessage({ text: 'hello', entities: [{ type: 'bold', offset: 0, length: 5 }] }), []);
  assert.deepEqual(emojisInMessage({ text: 'x', entities: [{ type: 'custom_emoji', offset: 0, length: 1, custom_emoji_id: 'abc' }] }), []);
});
plain("{e1} in an owner's text becomes that premium emoji; an unknown number shows nothing; a customer's name can never add one", () => {
  assert.equal(emojiHtml('Hi {e1}{e9}!', book), 'Hi <tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>!');
  const saved = cleanDesign({ screens: { menu: { text: '{e1} Welcome, {name}', rows: [[{ id: 'shop', label: 'Buy', color: 'green', icon: 1 }], [{ id: 'support', label: 'Help', color: 'none', icon: 7 }]] } } });
  const look = screenLook({ design: saved }, 'menu');
  assert.equal(screenText(look, { name: '{e1}' }, book), '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji> Welcome, {e1}');
  // A button keeps its own action; the emoji is only an icon before its name, and a number the bot does not have adds nothing.
  assert.deepEqual(screenKeyboard(look, {}, book), [[{ text: 'Buy', style: 'success', icon_custom_emoji_id: '5368324170671202286', callback_data: 'shop' }], [{ text: 'Help', callback_data: 'support' }]]);
  assert.throws(() => cleanDesign({ screens: { menu: { text: 'x', rows: [[{ id: 'shop', label: 'Buy', color: 'green', icon: '5368324170671202286' }]] } } }), /could not be read/);
});

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
function telegram() {
  const calls = [];
  const f = async (url, init) => {
    if (String(url).includes('/file/bot')) return { ok: true, status: 200, arrayBuffer: async () => WEBP };
    const method = String(url).split('/').pop(); const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ method, body });
    if (f.refuse?.(body, method)) return { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: custom emoji not allowed' }) };
    const result = method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' }
      : method === 'getCustomEmojiStickers' ? body.custom_emoji_ids.map(id => ({ custom_emoji_id: id, emoji: '🔥', thumbnail: { file_id: `thumb-${id}` } }))
      : method === 'getFile' ? { file_path: `thumbnails/${body.file_id}.webp`, file_size: WEBP.length } : true;
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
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
    return { get: path => auth(h.api.get(path)), post: (path, body = {}) => auth(h.api.post(path)).send(body), del: path => auth(h.api.delete(path)) };
  };
  const as = await signIn('bot_owner');
  const make = async (who, name, key, token = TOKEN) => (await who.post('/api/me/hosting/bots', { planId: plan.id, name, token, adminId: String(ADMIN), idempotencyKey: key }).expect(201)).body.bot;
  const bot = await make(as, 'Raj Keys', 'emj-buy-01');
  const secret = fetcher.of('setWebhook')[0].body.secret_token;
  let n = 0;
  const say = (id, message) => h.api.post(`/api/telegram/${bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', secret)
    .send({ update_id: ++n, message: { message_id: n, chat: { id, type: 'private' }, from: { id, first_name: 'Asha' }, ...message } }).expect(200);
  return { ...h, fetcher, as, signIn, make, bot, base: `/api/me/hosting/bots/${bot.id}`, say };
}

test("premium emojis the bot admin sends to the bot are saved for that bot only, and show in the owner's design", async () => {
  const s = await shop();
  // A customer who sends premium emojis saves nothing.
  await s.say(555000111, emojiMessage('111'));
  assert.equal((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.length, 0);

  await s.say(ADMIN, emojiMessage('111', '222'));
  await s.say(ADMIN, emojiMessage('222', '333'));   // 222 was saved before
  const list = (await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body;
  assert.deepEqual(list.emojis.map(e => [e.n, e.id, e.fallback]), [[1, '111', '🔥'], [2, '222', '🔥'], [3, '333', '🔥']]);
  assert.match(list.emojis[0].image, /^data:image\/webp;base64,/);
  const told = s.fetcher.of('sendMessage').map(c => c.body.text);
  assert.match(told.at(-2), /2 premium emojis saved/);
  assert.match(told.at(-1), /1 premium emoji saved[\s\S]*1 premium emoji was saved before/);

  // Another seller's bot has its own, empty list, and cannot read this one.
  const other = await s.signIn('other_seller');
  const theirs = await s.make(other, 'Other Shop', 'emj-buy-02', TOKEN.replace('123456789', '987654321'));
  assert.deepEqual((await other.get(`/api/me/hosting/bots/${theirs.id}/ctl/emojis`).expect(200)).body.emojis, []);
  await other.get(`${s.base}/ctl/emojis`).expect(404);

  // The owner puts emoji 1 in the Start text and emoji 2 on Shop Now.
  await s.as.post(`${s.base}/ctl/design`, { screens: { menu: { text: '{e1} Welcome to {shop}', rows: [[{ id: 'shop', label: 'Shop Now', color: 'green', icon: 2 }]] } } }).expect(200);
  await s.say(555000111, { text: '/start' });
  const start = s.fetcher.of('sendMessage').at(-1).body;
  assert.equal(start.text, '<tg-emoji emoji-id="111">🔥</tg-emoji> Welcome to Raj Keys');
  assert.deepEqual(start.reply_markup.inline_keyboard[0], [{ text: 'Shop Now', style: 'success', icon_custom_emoji_id: '222', callback_data: 'shop' }]);

  // A bot Telegram does not let use premium emojis on buttons still shows the menu, colours kept.
  s.fetcher.refuse = body => Boolean(body?.reply_markup?.inline_keyboard?.some(row => row.some(b => b.icon_custom_emoji_id)));
  await s.say(555000111, { text: '/start' });
  assert.deepEqual(s.fetcher.of('sendMessage').at(-1).body.reply_markup.inline_keyboard[0], [{ text: 'Shop Now', style: 'success', callback_data: 'shop' }]);
  s.fetcher.refuse = null;

  // A removed emoji stops showing, and its number is never given to another emoji.
  await s.as.del(`${s.base}/ctl/emojis/1`).expect(200);
  await s.as.del(`${s.base}/ctl/emojis/1`).expect(404);
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, ' Welcome to Raj Keys');
  await s.say(ADMIN, emojiMessage('444'));
  assert.deepEqual((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.map(e => e.n), [2, 3, 4]);
});
