// A group ID typed without its minus or "-100" must still reach the group instead of ending in "chat not found".
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanNotify, groupChatTries, sameChat, sendToGroup } from '../src/bot/notify.js';

const notFound = () => Object.assign(new Error('x'), { status: 400, description: 'Bad Request: chat not found' });

test('a group ID is tried in its other spellings', () => {
  assert.deepEqual(groupChatTries('-1001234567890'), ['-1001234567890']);
  assert.deepEqual(groupChatTries('-1234567890'), ['-1234567890', '-1001234567890']);
  assert.deepEqual(groupChatTries('1234567890'), ['-1234567890', '-1001234567890']);
  assert.deepEqual(groupChatTries('1001234567890'), ['-1001234567890']);
  assert.deepEqual(groupChatTries('@mygroup'), ['@mygroup']);
});

test('"chat not found" moves on to the next spelling; any other refusal stops at once', async () => {
  const asked = [];
  const worked = await sendToGroup(async id => { asked.push(id); if (id !== -1001234567890) throw notFound(); }, '1234567890');
  assert.equal(worked, '-1001234567890'); assert.deepEqual(asked, [-1234567890, -1001234567890]);
  await assert.rejects(sendToGroup(async () => { throw notFound(); }, '-1234567890'), /x/);
  let calls = 0;
  await assert.rejects(sendToGroup(async () => { calls += 1; throw Object.assign(new Error('y'), { status: 403, description: 'Forbidden: bot was kicked' }); }, '-1234567890'), /y/);
  assert.equal(calls, 1);
});

test('a Group ID without the minus sign can be saved', () => {
  const base = { broadcast_on: false, group_on: true, text: 'hi', group_topic: '', buttons: [] };
  assert.equal(cleanNotify({ ...base, group_chat: '1001234567890' }).group_chat, '1001234567890');
  assert.throws(() => cleanNotify({ ...base, group_chat: 'my group' }), /Group ID must look like/);
});

test('a group and a channel are the same chat however each was typed', () => {
  assert.equal(sameChat('1234567890', '-1001234567890'), true);
  assert.equal(sameChat('-1234567890', '-1001234567890'), true);
  assert.equal(sameChat('@MyShop', '@myshop'), true);
  assert.equal(sameChat('-1001234567890', '-1009876543210'), false);
  assert.equal(sameChat('', ''), false);
  const both = { broadcast_on: false, group_on: true, channel_on: true, text: 'hi', group_topic: '', buttons: [], group_chat: '1234567890', channel_chat: 'https://t.me/c/1234567890/5' };
  assert.throws(() => cleanNotify(both), /same chat/);
  assert.equal(cleanNotify({ ...both, group_on: false }).channel_chat, '-1001234567890');
  assert.equal(cleanNotify({ ...both, channel_chat: '-1009876543210' }).channel_on, true);
});
