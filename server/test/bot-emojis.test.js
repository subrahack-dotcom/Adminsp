import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { cleanDesign, screenKeyboard, screenLook, screenText } from '../src/bot/design.js';
import { emojiHtml, emojisInMessage, packName } from '../src/bot/emojis.js';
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
    if (f.busy?.(body, method)) return { ok: false, status: 429, json: async () => ({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 0' }) };
    if (f.refuse?.(body, method)) return { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: custom emoji not allowed' }) };
    if (method === 'getStickerSet' && !f.packs?.[body.name]) return { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: STICKERSET_INVALID' }) };
    const result = method === 'getStickerSet' ? f.packs[body.name] : method === 'getMe' ? { is_bot: true, username: 'my_shop_bot' }
      : method === 'getCustomEmojiStickers' ? body.custom_emoji_ids.map(id => f.sticker?.(id) ?? { custom_emoji_id: id, emoji: '🔥', thumbnail: { file_id: `thumb-${id}` } }).filter(x => x.custom_emoji_id)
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
  await h.pool.query('UPDATE hosted_bots SET wide_messages=false WHERE id=$1', [bot.id]);   // exact wording below; the width line is tested in bot-runtime
  let n = 0;
  const say = (id, message) => h.api.post(`/api/telegram/${bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', secret)
    .send({ update_id: ++n, message: { message_id: n, chat: { id, type: 'private' }, from: { id, first_name: 'Asha' }, ...message } }).expect(200);
  return { ...h, fetcher, as, signIn, make, bot, secret, base: `/api/me/hosting/bots/${bot.id}`, say };
}

test("premium emojis a bot admin sends to the bot are saved once in a list every shop shares, and show in the owner's design", async () => {
  const s = await shop();
  // A customer who sends premium emojis saves nothing.
  await s.say(555000111, emojiMessage('111'));
  assert.equal((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.length, 0);

  await s.say(ADMIN, emojiMessage('111', '222'));
  await s.say(ADMIN, emojiMessage('222', '333'));   // 222 was saved before
  const list = (await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body;
  assert.deepEqual(list.emojis.map(e => [e.n, e.id, e.fallback]), [[100001, '111', '🔥'], [100002, '222', '🔥'], [100003, '333', '🔥']]);
  assert.match(list.emojis[0].image, /^data:image\/webp;base64,/);
  const told = s.fetcher.of('sendMessage').map(c => c.body.text);
  assert.match(told.at(-2), /2 premium emojis saved/);
  assert.match(told.at(-1), /1 premium emoji saved \(new\)[\s\S]*1 duplicate skipped: 1 premium emoji was saved before[\s\S]*Total saved: <b>3<\/b> of 500/);

  // Another seller's bot sees the same shared list, and cannot open this bot.
  const other = await s.signIn('other_seller');
  const theirs = await s.make(other, 'Other Shop', 'emj-buy-02', TOKEN.replace('123456789', '987654321'));
  const seen = (await other.get(`/api/me/hosting/bots/${theirs.id}/ctl/emojis`).expect(200)).body.emojis;
  assert.deepEqual(seen.map(e => [e.n, e.id, e.mine]), [[100001, '111', false], [100002, '222', false], [100003, '333', false]]);
  // No seller removes an emoji, not even the one whose bot saved it: only the main admin does.
  assert.ok(list.emojis.every(e => e.mine === false));
  await other.del(`/api/me/hosting/bots/${theirs.id}/ctl/emojis/100001`).expect(403);
  await s.as.del(`${s.base}/ctl/emojis/100001`).expect(403);
  const adminList = (await s.agent.get('/api/admin/hosted-bots/default-design/ctl/emojis').expect(200)).body;
  assert.deepEqual(adminList.emojis.map(e => [e.n, e.mine]), [[100001, true], [100002, true], [100003, true]]);
  await other.get(`${s.base}/ctl/emojis`).expect(404);

  // The owner puts emoji 1 in the Start text and emoji 2 on Shop Now.
  await s.as.post(`${s.base}/ctl/design`, { screens: { menu: { text: '{e100001} Welcome to {shop}', rows: [[{ id: 'shop', label: 'Shop Now', color: 'green', icon: 100002 }]] } } }).expect(200);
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
  await write(s.agent, 'delete', '/api/admin/hosted-bots/default-design/ctl/emojis/100001').expect(200);
  await write(s.agent, 'delete', '/api/admin/hosted-bots/default-design/ctl/emojis/100001').expect(404);
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, ' Welcome to Raj Keys');
  await s.say(ADMIN, emojiMessage('444'));
  assert.deepEqual((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.map(e => e.n), [100002, 100003, 100004]);

  // An emoji this bot had under its own older number keeps that number, so a design made before the list was shared still shows it.
  await s.pool.query("INSERT INTO bot_emojis(bot_id,n,emoji_id,fallback) VALUES ($1,7,'222','🔥')", [s.bot.id]);
  assert.deepEqual((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.map(e => e.n), [7, 100003, 100004]);
  await s.as.post(`${s.base}/ctl/design`, { screens: { menu: { text: '{e7}{e100003} Hi', rows: [[{ id: 'shop', label: 'Shop Now', color: 'green' }]] } } }).expect(200);
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, '<tg-emoji emoji-id="222">🔥</tg-emoji><tg-emoji emoji-id="333">🔥</tg-emoji> Hi');
});

test('emojis add up over many messages up to 500, duplicates are counted and not saved again, and the bot lists them page by page', async () => {
  const s = await shop();
  const ids = (from, count) => Array.from({ length: count }, (_, i) => String(from + i));
  const last = () => s.fetcher.of('sendMessage').at(-1).body;
  // Five, then five more: ten in all.
  await s.say(ADMIN, emojiMessage(...ids(1000, 5)));
  assert.match(last().text, /5 premium emojis saved \(new\)[\s\S]*Total saved: <b>5<\/b> of 500/);
  await s.say(ADMIN, emojiMessage(...ids(1005, 5)));
  assert.match(last().text, /5 premium emojis saved \(new\)[\s\S]*Total saved: <b>10<\/b> of 500/);
  // Two saved before, one sent twice in the same message, two new: only the two new ones are saved.
  await s.say(ADMIN, emojiMessage('1000', '1001', '2000', '2000', '2001'));
  assert.match(last().text, /2 premium emojis saved \(new\)[\s\S]*3 duplicates skipped: 2 premium emojis were saved before, 1 repeated in this message[\s\S]*Total saved: <b>12<\/b> of 500/);
  await s.say(ADMIN, emojiMessage('1000', '1001'));
  assert.match(last().text, /Nothing new was saved[\s\S]*2 duplicates skipped[\s\S]*Total saved: <b>12<\/b> of 500/);
  // The list holds 500 and no more.
  for (let i = 0; i < 5; i += 1) await s.say(ADMIN, emojiMessage(...ids(5000 + i * 100, 100)));
  assert.match(last().text, /88 premium emojis saved \(new\)[\s\S]*12 premium emojis not saved: the shared list is full \(500\)[\s\S]*Total saved: <b>500<\/b> of 500/);
  const view = (await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body;
  assert.equal(view.max, 500); assert.equal(view.emojis.length, 500);
  // Inside the bot: 40 on a page, with Next and Previous.
  let up = 900000;
  const press = data => s.api.post(`/api/telegram/${s.bot.id}`).set('X-Telegram-Bot-Api-Secret-Token', s.secret)
    .send({ update_id: ++up, callback_query: { id: 'cb', from: { id: ADMIN, first_name: 'Boss' }, data, message: { message_id: 7, chat: { id: ADMIN, type: 'private' } } } }).expect(200);
  const shown = () => s.fetcher.of('editMessageText').at(-1).body;
  await press('aem');
  assert.match(shown().text, /500 of 500 saved · page 1 of 13/);
  assert.equal(shown().text.match(/<tg-emoji /g).length, 40);
  assert.deepEqual(shown().reply_markup.inline_keyboard[0].map(b => b.callback_data), ['aem:2']);
  await press('aem:13');
  assert.equal(shown().text.match(/<tg-emoji /g).length, 20);
  assert.deepEqual(shown().reply_markup.inline_keyboard[0].map(b => b.callback_data), ['aem:12']);
});

plain('an emoji pack link gives the pack name in every form Telegram shares it; anything else gives nothing', () => {
  for (const link of ['https://t.me/addemoji/NewsEmoji', ' t.me/addemoji/NewsEmoji/ ', 'https://telegram.me/addemoji/NewsEmoji?x=1', 'tg://addemoji?set=NewsEmoji', 'NewsEmoji']) assert.equal(packName(link), 'NewsEmoji');
  for (const link of ['', 'https://t.me/addstickers/NewsEmoji', 'https://evil.example/addemoji/NewsEmoji', 'https://t.me/addemoji/', 'https://t.me/addemoji/a-b', null]) assert.equal(packName(link), '');
});

test('the main admin loads a whole emoji pack by its link: new ones are saved with their pictures, saved ones are skipped, and the list still stops at 500', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  const pack = (title, from, count) => ({ title, sticker_type: 'custom_emoji', stickers: Array.from({ length: count }, (_, i) => ({ custom_emoji_id: String(from + i), emoji: '🚀', is_animated: true, file_id: `f${from + i}`, thumbnail: { file_id: `thumb-${from + i}` } })) });
  s.fetcher.packs = { Rockets: pack('Rockets', 7000, 120), Big1: pack('Big 1', 10000, 200), Big2: pack('Big 2', 20000, 200), Cats: { title: 'Cats', sticker_type: 'regular', stickers: [{ emoji: '🐱', file_id: 'cat' }] } };
  const load = link => write(s.agent, 'post', `${PATH}/pack`, { link });

  // One emoji of the pack was saved before, without its picture.
  await s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) VALUES (nextval('shared_emoji_seq'),'7000','🔥')");
  const first = (await load('https://t.me/addemoji/Rockets').expect(200)).body;
  assert.deepEqual([first.title, first.found, first.added, first.already, first.full, first.total], ['Rockets', 120, 119, 1, 0, 120]);
  const list = (await s.agent.get(PATH).expect(200)).body.emojis;
  assert.equal(list.length, 120);
  assert.ok(list.every(e => e.image.startsWith('data:image/webp;base64,')));
  assert.deepEqual([list[0].fallback, list[1].fallback], ['🔥', '🚀']);
  // Every bot owner can use them.
  assert.equal((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.length, 120);
  // The same pack again adds nothing.
  const again = (await load('Rockets').expect(200)).body;
  assert.deepEqual([again.added, again.already, again.total], [0, 120, 120]);

  assert.match((await load('https://t.me/addemoji/Missing').expect(400)).body.error, /no emoji pack at this link/);
  assert.match((await load('https://t.me/addemoji/Cats').expect(400)).body.error, /sticker pack/);
  await load('https://t.me/addstickers/Cats').expect(400);
  await s.as.post(`${PATH}/pack`, { link: 'Rockets' }).expect(r => assert.ok([401, 403].includes(r.status)));

  assert.equal((await load('Big1').expect(200)).body.total, 320);
  const last = (await load('Big2').expect(200)).body;
  assert.deepEqual([last.added, last.full, last.total], [180, 20, 500]);
});

test('the main admin removes many emojis in one save: they leave every shop, the others stay, and one already gone is no error', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  await s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) SELECT 100000+i,(8000+i)::text,'🔥' FROM generate_series(1,4) i");
  // A bot's own older number for a removed emoji goes with it.
  await s.pool.query("INSERT INTO bot_emojis(bot_id,n,emoji_id,fallback) VALUES ($1,1,'8001','🔥'),($1,2,'8002','🔥')", [s.bot.id]);
  await s.as.post(`${PATH}/remove`, { numbers: [100001] }).expect(r => assert.ok([401, 403].includes(r.status)));
  await write(s.agent, 'post', `${PATH}/remove`, { numbers: [] }).expect(400);
  assert.equal((await write(s.agent, 'post', `${PATH}/remove`, { numbers: [100001, 100003] }).expect(200)).body.removed, 2);
  assert.deepEqual((await s.agent.get(PATH).expect(200)).body.emojis.map(e => e.n), [100002, 100004]);
  assert.deepEqual((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.map(e => e.id), ['8002', '8004']);
  assert.deepEqual((await s.pool.query('SELECT emoji_id FROM bot_emojis')).rows.map(r => r.emoji_id), ['8002']);
  assert.equal((await write(s.agent, 'post', `${PATH}/remove`, { numbers: [100001, 100002] }).expect(200)).body.removed, 1);
});

// Owner's rule (2026-12-30): the admin sees which emojis a bot uses, so the others can be removed without touching them.
test("the main admin's list says which emojis a bot is using: in its design (by shared or own older number), a category or a product", async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  await s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) SELECT 100000+i,(8000+i)::text,'🔥' FROM generate_series(1,6) i");
  await s.pool.query("INSERT INTO bot_emojis(bot_id,n,emoji_id,fallback) VALUES ($1,7,'8003','🔥')", [s.bot.id]);
  await s.as.post(`${s.base}/ctl/design`, { screens: { menu: { text: '{e100001}{e7} Hi', rows: [[{ id: 'shop', label: 'Shop Now', color: 'green', icon: 100002 }]] } } }).expect(200);
  await s.pool.query("INSERT INTO bot_categories(id,bot_id,name,emoji_id) VALUES (gen_random_uuid(),$1,'Games','8004'),(gen_random_uuid(),$1,'Other','unicode:🔥')", [s.bot.id]);
  await s.pool.query("UPDATE hosted_bots SET other_emoji='8005' WHERE id=$1", [s.bot.id]);
  const view = (await s.agent.get(PATH).expect(200)).body;
  assert.equal(view.counts_use, true);
  assert.deepEqual(view.emojis.map(e => [e.id, e.used ?? 0]), [['8001', 1], ['8002', 1], ['8003', 1], ['8004', 1], ['8005', 1], ['8006', 0]]);
  // A bot owner is not told who uses what.
  const mine = (await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body;
  assert.equal(mine.counts_use, undefined); assert.ok(mine.emojis.every(e => e.used === undefined));
});

test('a picture Telegram is too busy to give is asked for again, and saved emojis without a picture get theirs when the main admin fetches missing pictures', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  const pack = { title: 'Carts', sticker_type: 'custom_emoji', stickers: Array.from({ length: 30 }, (_, i) => ({ custom_emoji_id: String(9000 + i), emoji: '🛒', is_animated: true, file_id: `f${9000 + i}`, thumbnail: { file_id: `thumb-${9000 + i}` } })) };
  s.fetcher.packs = { Carts: pack };
  // Telegram answers "too many requests" the first time each picture is asked for.
  const asked = new Set();
  s.fetcher.busy = (body, method) => { if (method !== 'getFile' || asked.has(body.file_id)) return false; asked.add(body.file_id); return true; };
  const loaded = (await write(s.agent, 'post', `${PATH}/pack`, { link: 'Carts' }).expect(200)).body;
  assert.deepEqual([loaded.added, loaded.missing], [30, 0]);
  assert.ok((await s.agent.get(PATH).expect(200)).body.emojis.every(e => e.image.startsWith('data:image/webp;base64,')));
  s.fetcher.busy = null;

  // Three emojis were saved earlier without a picture: two have one in Telegram, one is animated with no still picture, one Telegram no longer knows.
  await s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) SELECT nextval('shared_emoji_seq'),id,'🛒' FROM unnest(ARRAY['501','502','503','504']) AS id");
  s.fetcher.sticker = id => id === '503' ? { custom_emoji_id: id, emoji: '🛒', is_animated: true, file_id: 'tgs' } : id === '504' ? {} : null;
  assert.deepEqual((await s.agent.get(`${PATH}/pictures`).expect(200)).body, { missing: 4, total: 34, max: 500, max_low: 0, max_high: null });
  await s.as.post(`${PATH}/pictures`, { after: 0 }).expect(r => assert.ok([401, 403].includes(r.status)));
  const done = (await write(s.agent, 'post', `${PATH}/pictures`, { after: 0 }).expect(200)).body;
  assert.deepEqual([done.fixed, done.none, done.failed, done.next, done.missing, done.total], [2, 2, 0, null, 2, 34]);
  const list = (await s.agent.get(PATH).expect(200)).body.emojis;
  assert.deepEqual(list.filter(e => !e.image).map(e => e.id), ['503', '504']);

  // The bot admin sends an emoji that was saved without its picture: it is not added twice, and its picture is fetched now.
  s.fetcher.sticker = null;
  await s.say(ADMIN, emojiMessage('503'));
  const after = (await s.agent.get(PATH).expect(200)).body.emojis;
  assert.equal(after.length, 34);
  assert.match(after.find(e => e.id === '503').image, /^data:image\/webp;base64,/);
  assert.equal((await s.agent.get(`${PATH}/pictures`).expect(200)).body.missing, 1);
});

test('an emoji is saved once however it arrives: sent to a bot, sent again, in a pack, the pack again, or from another bot', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  const pack = { title: 'Mix', sticker_type: 'custom_emoji', stickers: ['3001', '3002', '3003', '3002'].map(id => ({ custom_emoji_id: id, emoji: '🛒', file_id: `f${id}`, thumbnail: { file_id: `thumb-${id}` } })) };
  s.fetcher.packs = { Mix: pack };
  const load = () => write(s.agent, 'post', `${PATH}/pack`, { link: 'Mix' }).expect(200);
  await s.say(ADMIN, emojiMessage('3001', '3001'));
  await s.say(ADMIN, { sticker: { custom_emoji_id: '3001', emoji: '🛒' } });   // the same emoji sent on its own
  const first = (await load()).body;
  assert.deepEqual([first.found, first.added, first.already, first.total], [3, 2, 1, 3]);   // the pack names 3002 twice: it counts once
  const again = (await load()).body;
  assert.deepEqual([again.added, again.already, again.total], [0, 3, 3]);
  // A second bot's admin sends the same ones and a new one.
  const other = await s.signIn('other_seller');
  const bot2 = await s.make(other, 'Second Shop', 'emj-buy-02', '987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw');
  const secret2 = s.fetcher.of('setWebhook').at(-1).body.secret_token;
  await s.api.post(`/api/telegram/${bot2.id}`).set('X-Telegram-Bot-Api-Secret-Token', secret2)
    .send({ update_id: 1, message: { message_id: 1, chat: { id: ADMIN, type: 'private' }, from: { id: ADMIN, first_name: 'Asha' }, ...emojiMessage('3002', '3003', '3004') } }).expect(200);
  assert.match(s.fetcher.of('sendMessage').at(-1).body.text, /1 premium emoji saved \(new\)[\s\S]*2 duplicates skipped[\s\S]*Total saved: <b>4<\/b> of 500/);
  const rows = (await s.pool.query('SELECT emoji_id FROM shared_emojis ORDER BY n')).rows.map(r => r.emoji_id);
  assert.deepEqual(rows, ['3001', '3002', '3003', '3004']);
  // The database itself refuses a second copy.
  await assert.rejects(s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) VALUES (nextval('shared_emoji_seq'),'3001','🛒')"), /duplicate key/);
});

test('the main admin makes the emoji list larger or smaller: a larger limit lets more in, a smaller one removes nothing and stops new ones', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  const pack = (from, count) => ({ title: 'P', sticker_type: 'custom_emoji', stickers: Array.from({ length: count }, (_, i) => ({ custom_emoji_id: String(from + i), emoji: '🚀', file_id: `f${from + i}`, thumbnail: { file_id: `thumb-${from + i}` } })) });
  s.fetcher.packs = { A: pack(1000, 300), B: pack(2000, 300), C: pack(3000, 5) };
  const load = async link => (await write(s.agent, 'post', `${PATH}/pack`, { link }).expect(200)).body;
  const limit = max => write(s.agent, 'post', `${PATH}/limit`, { max });
  assert.equal((await s.agent.get(`${PATH}/pictures`).expect(200)).body.max, 500);
  await load('A');
  const cut = await load('B');
  assert.deepEqual([cut.added, cut.full, cut.total, cut.max], [200, 100, 500, 500]);
  // Only the main admin, and only inside the range.
  await s.as.post(`${PATH}/limit`, { max: 600 }).expect(r => assert.ok([401, 403].includes(r.status)));
  await limit(-1).expect(400); await limit(600.5).expect(400); await limit('600').expect(400);
  // Owner's rule (2026-12-30): any whole number from 0 up, with no upper end; lowering it deletes nothing.
  assert.deepEqual((({ max, total }) => [max, total])((await limit(0).expect(200)).body), [0, 500]);
  assert.equal((await limit(1000000).expect(200)).body.max, 1000000);
  // Larger: the rest of the pack now fits, and nothing is saved twice.
  assert.deepEqual((({ max, total }) => [max, total])((await limit(600).expect(200)).body), [600, 500]);
  const rest = await load('B');
  assert.deepEqual([rest.added, rest.already, rest.full, rest.total, rest.max], [100, 200, 0, 600, 600]);
  assert.equal((await s.agent.get(PATH).expect(200)).body.max, 600);
  assert.equal((await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.max, 600);
  // Smaller than what is saved: every emoji stays, and a new one finds no room, from a pack or sent to a bot.
  assert.equal((await limit(100).expect(200)).body.total, 600);
  assert.equal((await s.agent.get(PATH).expect(200)).body.emojis.length, 600);
  const none = await load('C');
  assert.deepEqual([none.added, none.full, none.total, none.max], [0, 5, 600, 100]);
  await s.say(ADMIN, emojiMessage('9991'));
  assert.match(s.fetcher.of('sendMessage').at(-1).body.text, /Nothing new was saved[\s\S]*1 premium emoji not saved: the shared list is full \(100\)[\s\S]*Total saved: <b>600<\/b> of 100/);
  // After removing enough, new ones are saved again.
  await s.pool.query('DELETE FROM shared_emojis WHERE n IN (SELECT n FROM shared_emojis ORDER BY n LIMIT 503)');
  const back = await load('C');
  assert.deepEqual([back.added, back.full, back.total], [3, 2, 100]);
});

test('fetching missing pictures says why each one is still missing, and takes the emoji itself when Telegram refuses its small preview', async () => {
  const s = await shop();
  const PATH = '/api/admin/hosted-bots/default-design/ctl/emojis';
  await s.pool.query("INSERT INTO shared_emojis(n,emoji_id,fallback) SELECT nextval('shared_emoji_seq'),id,'🛒' FROM unnest(ARRAY['601','602','603','604','605']) AS id");
  s.fetcher.sticker = id => id === '601' ? { custom_emoji_id: id, emoji: '🛒', file_id: 'still-601', thumbnail: { file_id: 'thumb-601' } }   // still emoji, preview refused
    : id === '602' ? { custom_emoji_id: id, emoji: '🛒', is_animated: true, file_id: 'tgs-602', thumbnail: { file_id: 'thumb-602' } }       // moving emoji, preview refused
    : id === '603' ? { custom_emoji_id: id, emoji: '🛒', is_video: true, file_id: 'webm-603' }                                              // moving emoji without a preview
    : id === '604' ? {} : null;                                                                                                             // Telegram no longer knows 604; 605 is fine
  s.fetcher.refuse = (body, method) => method === 'getFile' && ['thumb-601', 'thumb-602'].includes(body.file_id);
  const done = (await write(s.agent, 'post', `${PATH}/pictures`, { after: 0 }).expect(200)).body;
  assert.deepEqual([done.fixed, done.none, done.failed, done.missing], [2, 3, 0, 3]);
  assert.deepEqual(done.problems.map(p => [p.n - done.problems[0].n, p.fallback, p.again, p.why]), [
    [0, '🛒', false, 'Telegram said: Bad Request: custom emoji not allowed'],
    [1, '🛒', false, 'Telegram has only a moving picture of it, and no still one'],
    [2, '🛒', false, 'Telegram does not know this emoji any more (its pack was removed)'],
  ]);
  const list = (await s.agent.get(PATH).expect(200)).body.emojis;
  assert.deepEqual(list.filter(e => e.image).map(e => e.id), ['601', '605']);
  assert.ok(s.fetcher.of('getFile').some(c => c.body.file_id === 'still-601'));

  // Telegram is busy every time: the emoji is counted as "try again", with that reason.
  s.fetcher.refuse = null; s.fetcher.sticker = id => id === '602' ? null : {};
  s.fetcher.busy = (body, method) => method === 'getFile';
  const busy = (await write(s.agent, 'post', `${PATH}/pictures`, { after: 0 }).expect(200)).body;
  assert.deepEqual([busy.fixed, busy.failed, busy.none], [0, 1, 2]);
  assert.deepEqual(busy.problems.filter(p => p.again).map(p => p.why), ['Telegram asked to wait (too many requests)']);
});

// Owner's rule (2026-12-30): a normal emoji shows as premium only where the main admin chose its premium one; nothing is picked by itself.
test('a normal emoji shows as the premium one the main admin chose, in every message and before a button name; unchosen ones and a bot Telegram refuses stay normal', async () => {
  const s = await shop();
  await s.say(ADMIN, emojiMessage('111'));   // saved with 🔥 as its normal emoji
  const CHOICES = '/api/admin/hosted-bots/default-design/ctl/emojis/choices';
  const menu = { screens: { menu: { text: '🔥 Hot keys 🎁', rows: [[{ id: 'shop', label: '🔥 Shop Now', color: 'green' }], [{ id: 'support', label: '🎁 Help', color: 'none' }]] } } };
  await s.as.post(`${s.base}/ctl/design`, menu).expect(200);
  // Saved, but not chosen: the emoji stays normal everywhere.
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, '🔥 Hot keys 🎁');
  const n = (await s.agent.get('/api/admin/hosted-bots/default-design/ctl/emojis').expect(200)).body.emojis.find(e => e.id === '111').n;
  const before0 = (await s.agent.get(CHOICES).expect(200)).body;
  assert.deepEqual(before0.choices, []); assert.ok(before0.suggested.includes('✅'));
  await write(s.agent, 'post', CHOICES, { normal: '🔥🔥', n }).expect(400);
  await write(s.agent, 'post', CHOICES, { normal: '🔥', n: 999998 }).expect(404);
  const set = (await write(s.agent, 'post', CHOICES, { normal: '🔥', n }).expect(200)).body;
  assert.deepEqual(set.choices, [{ normal: '🔥', n }]);
  // "Save changes" sends several choices together: one wrong choice saves none of them, a good list saves all.
  assert.equal(set.batch, true);
  await write(s.agent, 'post', CHOICES, { changes: [{ normal: '🎁', n }, { normal: '✅', n: 999998 }] }).expect(404);
  assert.deepEqual((await s.agent.get(CHOICES).expect(200)).body.choices, [{ normal: '🔥', n }]);
  const many = (await write(s.agent, 'post', CHOICES, { changes: [{ normal: '🎁', n }, { normal: '✅', n }, { normal: '🔥', n: null }] }).expect(200)).body;
  assert.deepEqual(many.choices.map(c => c.normal).sort(), ['✅', '🎁'].sort());
  assert.deepEqual((await write(s.agent, 'post', CHOICES, { changes: [{ normal: '🎁', n: null }, { normal: '✅', n: null }, { normal: '🔥', n }] }).expect(200)).body.choices, [{ normal: '🔥', n }]);
  // A chosen emoji counts as in use, so "Unselect used" keeps it.
  assert.equal((await s.agent.get('/api/admin/hosted-bots/default-design/ctl/emojis').expect(200)).body.emojis.find(e => e.id === '111').used, 1);
  await s.say(555000111, { text: '/start' });
  const start = s.fetcher.of('sendMessage').at(-1).body;
  assert.equal(start.text, '<tg-emoji emoji-id="111">🔥</tg-emoji> Hot keys 🎁');
  assert.deepEqual(start.reply_markup.inline_keyboard, [[{ text: 'Shop Now', style: 'success', icon_custom_emoji_id: '111', callback_data: 'shop' }], [{ text: '🎁 Help', callback_data: 'support' }]]);

  // Telegram refuses this bot's premium icons: the same menu goes out with the normal emoji back in the name, and the next one is not sent twice.
  s.fetcher.refuse = body => Boolean(body?.reply_markup?.inline_keyboard?.some(row => row.some(b => b.icon_custom_emoji_id)));
  await s.say(555000111, { text: '/start' });
  assert.deepEqual(s.fetcher.of('sendMessage').at(-1).body.reply_markup.inline_keyboard[0], [{ text: '🔥 Shop Now', style: 'success', callback_data: 'shop' }]);
  const before = s.fetcher.of('sendMessage').length;
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').length, before + 1);
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, '<tg-emoji emoji-id="111">🔥</tg-emoji> Hot keys 🎁');

  // The admin takes the choice back: the normal emoji returns.
  assert.deepEqual((await write(s.agent, 'post', CHOICES, { normal: '🔥', n: null }).expect(200)).body.choices, []);
  await s.say(555000111, { text: '/start' });
  assert.equal(s.fetcher.of('sendMessage').at(-1).body.text, '🔥 Hot keys 🎁');
});

// Owner's rule (2026-12-30): a bot owner uses the saved premium emojis in his own messages, and the main admin designs each alert.
test("a saved premium emoji in the owner's broadcast shows as premium, as the normal emoji for a bot Telegram refuses, and the main admin's alert design is saved for every bot", async () => {
  const s = await shop();
  await s.say(ADMIN, emojiMessage('111'));
  const n = (await s.as.get(`${s.base}/ctl/emojis`).expect(200)).body.emojis.find(e => e.id === '111').n;
  assert.equal((await s.as.get(`${s.base}/broadcast`).expect(200)).body.emoji_tokens, true);
  await s.as.post(`${s.base}/broadcast/test`, { text: `{e${n}} Sale <today>` }).expect(200);
  assert.deepEqual(s.fetcher.of('sendMessage').at(-1).body, { chat_id: ADMIN, parse_mode: 'HTML', text: '<tg-emoji emoji-id="111">🔥</tg-emoji> Sale &lt;today&gt;', link_preview_options: { is_disabled: true } });
  s.fetcher.refuse = body => /tg-emoji/.test(String(body?.text));
  await s.as.post(`${s.base}/broadcast/test`, { text: `{e${n}} Sale <today>` }).expect(200);
  assert.deepEqual(s.fetcher.of('sendMessage').at(-1).body, { chat_id: ADMIN, text: '🔥 Sale <today>', link_preview_options: { is_disabled: true } });
  s.fetcher.refuse = null;

  const DESIGN = '/api/admin/hosted-bots/default-design/ctl/alerts/design';
  const before = (await s.agent.get(DESIGN).expect(200)).body;
  assert.equal(before.kinds.length, 9); assert.ok(before.kinds.every(k => !k.custom && k.text === k.default_text));
  const mine = `{e${n}} NEW USER\n👤 {name} ({user_id})\nTotal: {total}`;
  const saved = (await write(s.agent, 'post', DESIGN, { kind: 'new_user', text: mine }).expect(200)).body;
  assert.equal(saved.kinds.find(k => k.id === 'new_user').text, mine);
  const { alertDesign, alertText } = await import('../src/bot/alerts.js');
  const design = await alertDesign(s.pool);
  assert.deepEqual(design, { new_user: mine });
  assert.equal(alertText('new_user', { tg_user_id: 5, name: 'Tom' }, { total: 3 }, new Date(), design), `{e${n}} NEW USER\n👤 Tom (5)\nTotal: 3`);
  await write(s.agent, 'post', DESIGN, { kind: 'new_user', text: null }).expect(200);
  assert.deepEqual(await alertDesign(s.pool), {});
});
