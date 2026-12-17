// A group ID typed without its minus or "-100" must still reach the group instead of ending in "chat not found".
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanNotify, groupChatTries, sendToGroup } from '../src/bot/notify.js';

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
