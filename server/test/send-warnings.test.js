// A test message goes out even while the real sending is switched off; the owner is told so instead of wondering why real events stay silent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { alertsOffReason } from '../src/bot/alerts.js';
import { notifyOffReason } from '../src/bot/notify.js';

const token = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const bot = alerts => ({ admin_telegram_id: '8200000001', alerts });

test('a test alert warns when real alerts are off, have no kind on, or have no receiver', () => {
  assert.match(alertsOffReason(bot({ on: false, token })), /"Send admin alerts" is switched off/);
  assert.match(alertsOffReason(bot({ on: true, token, events: { deposit: false, topup: false, new_user: false, payment: false, purchase: false, refund: false } })), /every kind of alert is switched off/);
  assert.match(alertsOffReason(bot({ on: true, token, send_admin: false, extra_ids: [] })), /Nobody is set to receive/);
  assert.equal(alertsOffReason(bot({ on: true, token })), '');
});

test('a test purchase message warns when the switch it stands for is off', () => {
  const cfg = { broadcast_on: false, group_on: false };
  assert.match(notifyOffReason(cfg, 'group'), /"Send to a group or topic" is switched off/);
  assert.match(notifyOffReason(cfg, 'me'), /both switched off/);
  assert.match(notifyOffReason({ broadcast_on: false, group_on: true }, 'me'), /go to your group only/);
  assert.equal(notifyOffReason({ broadcast_on: true, group_on: false }, 'me'), '');
  assert.equal(notifyOffReason({ broadcast_on: false, group_on: true }, 'group'), '');
});
