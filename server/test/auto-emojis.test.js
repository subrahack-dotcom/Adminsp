import test from 'node:test';
import assert from 'node:assert/strict';
import { premiumCheck, premiumEverywhere, premiumHtml } from '../src/bot/auto-emojis.js';
import { stripIcons, tg } from '../src/bot/telegram.js';
import { designNumbers } from '../src/bot/emojis.js';

// Owner's rule (2026-12-30): every emoji that has a premium one shows as premium everywhere; one that has none stays normal.
const book = new Map([['🔥', '111'], ['❤', '222'], ['👍🏽', '333'], ['🇮🇳', '444'], ['1⃣', '555']]);
const P = (id, e) => `<tg-emoji emoji-id="${id}">${e}</tg-emoji>`;

test('in a text every emoji with a premium one becomes it, and one without stays normal', () => {
  assert.equal(premiumHtml('🔥 <b>Hot</b> 🎁 deal 🔥', book), `${P('111', '🔥')} <b>Hot</b> 🎁 deal ${P('111', '🔥')}`);
  // The same emoji written with or without its invisible "picture" mark is one emoji; a skin tone, a flag and a keycap are whole emojis.
  assert.equal(premiumHtml('❤️ ❤ 👍🏽 👍 🇮🇳 1️⃣', book), `${P('222', '❤️')} ${P('222', '❤')} ${P('333', '👍🏽')} 👍 ${P('444', '🇮🇳')} ${P('555', '1️⃣')}`);
  assert.equal(premiumHtml('No emoji here &amp; <i>there</i>', book), 'No emoji here &amp; <i>there</i>');
  assert.equal(premiumHtml('🔥', new Map()), '🔥');
});
test('an emoji that is already premium, or sits inside a key shown as code, is left alone', () => {
  const owners = '<tg-emoji emoji-id="999">🔥</tg-emoji> Key: <code>AB🔥CD</code> <pre>🔥</pre> 🔥';
  assert.equal(premiumHtml(owners, book), `<tg-emoji emoji-id="999">🔥</tg-emoji> Key: <code>AB🔥CD</code> <pre>🔥</pre> ${P('111', '🔥')}`);
});
test('a message never carries more premium emojis than Telegram allows (100)', () => {
  const out = premiumHtml('🔥'.repeat(130), book);
  assert.equal(out.match(/<tg-emoji/g).length, 100);
  assert.ok(out.endsWith('🔥'.repeat(30)));
});
test('the emoji a button name starts with becomes the premium icon before the name; other buttons stay as they are', () => {
  const body = { chat_id: 1, parse_mode: 'HTML', text: 'Menu', reply_markup: { inline_keyboard: [[
    { text: '🔥 Shop Now', callback_data: 'a', style: 'success' }, { text: '🎁 Gift', callback_data: 'b' }], [
    { text: 'Deals 🔥', callback_data: 'c' }, { text: '🔥', callback_data: 'd' }, { text: '🔥 Mine', callback_data: 'e', icon_custom_emoji_id: '999' }]] } };
  const out = premiumEverywhere(body, book);
  assert.deepEqual(out.reply_markup.inline_keyboard, [[
    { text: 'Shop Now', callback_data: 'a', style: 'success', icon_custom_emoji_id: '111' }, { text: '🎁 Gift', callback_data: 'b' }], [
    { text: 'Deals 🔥', callback_data: 'c' }, { text: '🔥', callback_data: 'd' }, { text: '🔥 Mine', callback_data: 'e', icon_custom_emoji_id: '999' }]]);
  assert.equal(out.text, 'Menu');
  // Nothing to change: the very same request comes back. Buttons can be left out. A text that is not HTML is never touched.
  assert.equal(premiumEverywhere({ parse_mode: 'HTML', text: 'plain' }, book).text, 'plain');
  assert.deepEqual(premiumEverywhere(body, book, { icons: false }), body);
  assert.equal(premiumEverywhere({ text: '🔥' }, book).text, '🔥');
  assert.equal(premiumEverywhere({ parse_mode: 'HTML', caption: '🔥 Paid' }, book).caption, `${P('111', '🔥')} Paid`);
});
test('when Telegram refuses the premium icons, the message goes out as it was before, with the normal emoji back in the button name', async () => {
  const sent = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body); sent.push(body);
    const bad = body.reply_markup.inline_keyboard.some(row => row.some(b => b.icon_custom_emoji_id));
    return { status: bad ? 400 : 200, json: async () => (bad ? { ok: false, error_code: 400, description: 'Bad Request: custom emoji not allowed' } : { ok: true, result: { message_id: 1 } }) };
  };
  const plain = { chat_id: 1, parse_mode: 'HTML', text: '🔥 Menu', reply_markup: { inline_keyboard: [[{ text: '🔥 Shop Now', callback_data: 'a' }]] } };
  const rich = premiumEverywhere(plain, book);
  let heard = 0;
  await tg(fetcher, '1:x', 'sendMessage', rich, { fallback: plain, onFallback: () => { heard += 1; } });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], plain);
  assert.equal(heard, 1);
  assert.equal(stripIcons(rich).reply_markup.inline_keyboard[0][0].text, 'Shop Now');   // what the customer would have got without the fallback
});
test('a plain-text message (an admin alert, a purchase notification) gets premium emojis too, and reads exactly the same', async () => {
  const { alertMessage, alertText } = await import('../src/bot/alerts.js');
  const out = premiumEverywhere({ chat_id: 1, text: '🔥 Name: <Tom & Co> 🎁' }, book, { method: 'sendMessage' });
  assert.equal(out.parse_mode, 'HTML');
  assert.equal(out.text, `${P('111', '🔥')} Name: &lt;Tom &amp; Co&gt; 🎁`);
  // A real alert: the key and the customer's name stay as typed, the emojis with a premium one become it.
  const alerts = new Map([['🔑', '7'], ['💰', '8']]);
  const alert = alertMessage(5, alertText('purchase', { tg_user_id: 9, username: 'a', name: '<b>x</b>' }, { item: 'Drip — 1 Day', price_paise: 2300, id: 'abc', key: 'K-1' }));
  const rich = premiumEverywhere(alert, alerts, { method: 'sendMessage' });
  assert.ok(rich.text.includes(`${P('7', '🔑')} Key Issued: K-1`) && rich.text.includes(P('8', '💰')) && rich.text.includes('&lt;b&gt;x&lt;/b&gt;'));
  // Nothing premium in it: the very same plain request. A pop-up and a text with its own formatting are never touched.
  const plain = { chat_id: 1, text: 'No emoji <here>' };
  assert.equal(premiumEverywhere(plain, book, { method: 'sendMessage' }), plain);
  assert.equal(premiumEverywhere({ text: '🔥' }, book, { method: 'answerCallbackQuery' }).text, '🔥');
  assert.equal(premiumEverywhere({ text: '🔥', parse_mode: 'MarkdownV2' }, book, { method: 'sendMessage' }).text, '🔥');
  assert.equal(premiumEverywhere({ text: '🔥', entities: [] }, book, { method: 'sendMessage' }).text, '🔥');
});

test('the check names the emojis that have a premium one and the ones that have none, each once', () => {
  assert.deepEqual(premiumCheck('🔥 Hot 🎁 deal 🔥 ❤️ 🎁', book), { used: ['🔥', '❤️'], missing: ['🎁'] });
  assert.deepEqual(premiumCheck('🔥', null), { used: [], missing: ['🔥'] });
});

// Owner's rule (2026-12-30): an emoji a bot's design uses is named as in use, so the admin can remove only the others.
test("a design's premium emojis are the ones its texts and its buttons name", () => {
  const design = { screens: { menu: { text: '{e100001} Hi {shop} {e7}{e100001}', rows: [[{ id: 'shop', label: 'Shop "icon":9', color: 'green', icon: 100002 }, { id: 'x', label: 'No icon', color: 'blue' }]] },
    keys: { text: 'Plain {name}', rows: [] } } };
  assert.deepEqual([...designNumbers(design)].sort((a, b) => a - b), [7, 100001, 100002]);
  assert.deepEqual([...designNumbers({})], []);
  assert.deepEqual([...designNumbers(null)], []);
});

// Owner's rule (2026-12-30): the main admin designs each alert's message; an alert he did not design goes out exactly as before.
test('the standard text of every alert, as the admin edits it, makes the very message the alert had before', async () => {
  const { ALERT_KINDS, alertText, alertValues, renderAlert, standardAlertText } = await import('../src/bot/alerts.js');
  const user = { tg_user_id: 5400113187, username: 'buyer', name: 'Asha' }; const at = new Date('2026-12-15T11:54:53Z');
  const order = { item: 'Drip — 1 Day', price_paise: 2300, paid_by: 'upi', id: '4d5c5a39-1c90-d9d5-aaaa-000000000000' };
  const events = { deposit: [{ amount_paise: 9600, reference: 'ord_T1' }, { amount_paise: 9600, note: 'WINDOWS KEY (1 Day)' }], topup: [{ amount_paise: 9600, reference: 'ord_T1' }], deposit_expired: [{ amount_paise: 9600, reference: 'ord_T1' }],
    pay_error: [{ amount_paise: 5000, problem: 'Rejected', detail: 'answered 401' }, { amount_paise: 5000, reference: 'ord_T1', stopped: true }, { amount_paise: 5000, reference: 'ord_T1' }], new_user: [{ total: 118 }],
    payment: [order, { ...order, note: 'Wallet' }], purchase: [{ ...order, key: 'K-1', order_no: 7 }, { ...order, guild_id: '99' }, { ...order, item: 'No plan', key: 'K-2' }],
    refund: [{ ...order, reason: 'No key' }, order], pending: [order, { ...order, guild_id: '99', reason: 'Waiting' }] };
  for (const { id } of ALERT_KINDS) for (const d of events[id]) for (const who of [user, { tg_user_id: 1 }])
    assert.equal(renderAlert(standardAlertText(id), alertValues(id, who, d, at)), alertText(id, who, d, at), `${id} ${JSON.stringify(d)}`);
});
test("an alert the admin designed carries his words, emojis and saved premium emojis; a line whose value this event does not have is left out", async () => {
  const { alertDesignView, alertText, withAlertDesign } = await import('../src/bot/alerts.js');
  const user = { tg_user_id: 9, username: 'a', name: 'Tom' }; const at = new Date('2026-12-15T11:54:53Z');
  const mine = '{e100002} SOLD\n💎 {name} bought {product}\n🛡 Guild: {guild_id}\n🔑 {key}\n{shop} {e7}';
  const { design } = withAlertDesign({}, { kind: 'purchase', text: `  ${mine}\r\n` });
  assert.deepEqual(design, { purchase: mine });
  assert.equal(alertText('purchase', user, { item: 'Drip — 1 Day', price_paise: 2300, id: 'abc', key: 'K-1' }, at, design), '{e100002} SOLD\n💎 Tom bought DRIP\n🔑 K-1\n{shop} {e7}');
  assert.equal(alertText('purchase', user, { item: 'Drip — 1 Day', price_paise: 2300, id: 'abc', guild_id: '55' }, at, design), '{e100002} SOLD\n💎 Tom bought DRIP\n🛡 Guild: 55\n{shop} {e7}');
  // Another alert keeps its standard message, and the page shows which one is the admin's own.
  assert.match(alertText('new_user', user, { total: 3 }, at, design), /^🚨 NEW USER ALERT\n/);
  const view = alertDesignView(design);
  assert.deepEqual(view.kinds.map(k => k.custom), view.kinds.map(k => k.id === 'purchase'));
  assert.equal(view.kinds.find(k => k.id === 'purchase').text, mine);
  // The standard text typed back, or null, puts the standard alert back; an empty or overlong text is refused.
  const standard = view.kinds.find(k => k.id === 'purchase').default_text;
  assert.deepEqual(withAlertDesign(design, { kind: 'purchase', text: standard }).design, {});
  assert.deepEqual(withAlertDesign(design, { kind: 'purchase', text: null }).design, {});
  assert.throws(() => withAlertDesign({}, { kind: 'purchase', text: '   ' }), /Write the alert message first/);
  assert.throws(() => withAlertDesign({}, { kind: 'purchase', text: 'x'.repeat(1501) }), /at most 1500/);
  assert.throws(() => withAlertDesign({}, { kind: 'nope', text: 'x' }));
});
test('a saved premium emoji written as {e<n>} in a plain message shows as that emoji, and as its normal emoji for a bot Telegram refuses', async () => {
  const { tokenBodies, tokenNumbers } = await import('../src/bot/auto-emojis.js');
  const saved = new Map([[100002, { id: '777', fallback: '💎' }]]);
  const body = { chat_id: 1, text: '{e100002} Sale <today> & {e5} more {e100002}' };
  assert.deepEqual(tokenNumbers(body, 'sendMessage'), [5, 100002]);
  const { rich, plain } = tokenBodies(body, saved);
  assert.deepEqual(rich, { chat_id: 1, parse_mode: 'HTML', text: `${P('777', '💎')} Sale &lt;today&gt; &amp;  more ${P('777', '💎')}` });
  assert.deepEqual(plain, { chat_id: 1, text: '💎 Sale <today> &  more 💎' });
  // The admin's own choice for a normal emoji is still put in afterwards, and never inside the emoji just placed.
  assert.equal(premiumEverywhere(rich, new Map([['💎', '111']]), { method: 'sendMessage' }), rich);
  // A message that is formatted already, or of a method that shows no formatting, is left as it is.
  assert.deepEqual(tokenNumbers({ text: '{e1}', parse_mode: 'HTML' }, 'sendMessage'), []);
  assert.deepEqual(tokenNumbers({ text: '{e1}', entities: [] }, 'sendMessage'), []);
  assert.deepEqual(tokenNumbers({ text: '{e1}' }, 'answerCallbackQuery'), []);
  assert.deepEqual(tokenNumbers({ caption: 'Photo {e3}' }, 'sendPhoto'), [3]);
});
