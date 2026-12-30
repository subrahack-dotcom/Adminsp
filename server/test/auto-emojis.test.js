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
