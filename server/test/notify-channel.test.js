// Where a purchase message goes and what it carries: the channel as people paste it, and the picture shared by a long list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TEXT, channelChat, maskId, noticeMessage, sampleNotice } from '../src/bot/notify.js';
import { MAX_CAPTION, captionLength, sendNoticeMessage } from '../src/bot/notice-image.js';
import { TelegramError } from '../src/bot/telegram.js';

const pool = { query: async () => ({ rows: [] }) };
const picture = (more = {}) => ({ botId: 'b', id: 'p', bytes: new Uint8Array([1]), fileId: '', busy: null, refused: false, ...more });

test('a channel is taken as its name, its ID, its link or the link of a post; an invite link is not', () => {
  for (const typed of ['@my_sales', 'https://t.me/my_sales', 't.me/my_sales/12', 'https://t.me/s/my_sales']) assert.equal(channelChat(typed), '@my_sales', typed);
  for (const typed of ['-1001234567890', 'https://t.me/c/1234567890', 't.me/c/1234567890/77?single']) assert.equal(channelChat(typed), '-1001234567890', typed);
  for (const typed of ['https://t.me/+AbCdEfGh', 'https://t.me/joinchat/AbCdEf', 'my sales', 'https://example.com/my_sales']) assert.equal(channelChat(typed), '', typed);
});
test('the card message hides the name, the ID and the key, and fits under an image', () => {
  const text = sampleNotice({ text: CARD_TEXT }, { name: 'Raj Keys' });
  assert.match(text, /User Name: Ra\*\*\*l/); assert.match(text, /User ID: 85\*\*\*\*57/); assert.ok(!text.includes('SAMPLE-KEY'));
  assert.ok(captionLength(text) <= MAX_CAPTION);
  assert.equal(maskId(123), '****');
});
test('a long list uploads the picture once, also when many messages start together', async () => {
  const sent = [];
  const send = async (method, body) => { sent.push(body.photo); await new Promise(r => setTimeout(r, 5)); return { photo: [{ file_id: 'PIC' }] }; };
  const shared = picture();
  await Promise.all([1, 2, 3, 4].map(id => sendNoticeMessage(pool, send, noticeMessage(id, 'hi', []), shared)));
  assert.deepEqual(sent.map(p => (typeof p === 'string' ? p : 'bytes')), ['bytes', 'PIC', 'PIC', 'PIC']);
});
test('a saved picture name Telegram no longer knows is uploaded again; a blocked customer is no problem of the picture', async () => {
  const sent = [];
  const stale = async (method, body) => { sent.push(body.photo); if (body.photo === 'OLD') throw new TelegramError(method, 400, 'Bad Request: wrong file identifier/HTTP URL specified'); return { photo: [{ file_id: 'NEW' }] }; };
  const shared = picture({ fileId: 'OLD' });
  assert.equal(await sendNoticeMessage(pool, stale, noticeMessage(1, 'hi', []), shared), 'sent');
  assert.equal(sent.length, 2); assert.equal(shared.fileId, 'NEW');
  const blocked = picture();
  await assert.rejects(sendNoticeMessage(pool, async m => { throw new TelegramError(m, 403, 'Forbidden: bot was blocked by the user'); }, noticeMessage(1, 'hi', []), blocked), { status: 403 });
  assert.equal(blocked.refused, false); assert.equal(blocked.busy, null);
});
test('a message too long for a picture goes out whole, without it; a premium emoji code counts as one emoji', async () => {
  const methods = [];
  const send = async method => { methods.push(method); return true; };
  assert.equal(await sendNoticeMessage(pool, send, noticeMessage(1, 'x'.repeat(MAX_CAPTION + 1), []), picture()), 'long');
  assert.deepEqual(methods, ['sendMessage']);
  assert.equal(await sendNoticeMessage(pool, send, noticeMessage(1, '{e100001}'.repeat(120), []), picture()), 'sent');
});
