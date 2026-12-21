import nodeTest, { after } from 'node:test';
import plain from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOldFile } from '../src/bot/import-file.js';
import { mapOldAdminLog, mapOldOrder, mapOldPayment, mapOldUser, mapOldWalletLine, oldDetails } from '../src/bot/import-users.js';
import { createUser, closeAll, harness, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);
const old = extra => ({ telegram_id: '5218837228', user_id: '5218837228', username: 'Subro98', full_name: 'Subrajit', wallet_paise: '0', wallet_balance: '0.00',
  is_reseller: false, is_banned: false, created_at: '2026-12-03T11:38:41Z', referred_by: null, ...extra });

plain('the old bot balance is its rupee wallet, turned into paise; the leftover paise column is ignored', () => {
  assert.equal(mapOldUser(old({ wallet_balance: '50.00', wallet_paise: '0' })).wallet_paise, 5000);
  assert.equal(mapOldUser(old({ wallet_balance: '12.35', wallet_paise: '999999' })).wallet_paise, 1235);
  const only = old({ wallet_paise: '700' }); delete only.wallet_balance;
  assert.equal(mapOldUser(only).wallet_paise, 700);
});
plain('a balance that cannot be trusted comes in as zero and is flagged', () => {
  for (const bad of ['-5', 'abc', '99999999999999']) {
    const user = mapOldUser(old({ wallet_balance: bad }));
    assert.equal(user.wallet_paise, 0); assert.equal(user.balance_unclear, true);
  }
});
plain('name, username, flags and referrer are carried over; a row without a Telegram ID is dropped', () => {
  const user = mapOldUser(old({ username: '@Subro98', is_reseller: true, is_banned: true, referred_by: '777' }));
  assert.deepEqual([user.tg_user_id, user.name, user.username, user.is_reseller, user.is_banned, user.referred_by], [5218837228, 'Subrajit', 'Subro98', true, true, 777]);
  assert.equal(mapOldUser(old({ referred_by: '5218837228' })).referred_by, null);
  assert.equal(mapOldUser({ telegram_id: null, user_id: null }), null);
});
plain('only a delivered old order comes over, with its key, price in paise and date', () => {
  const order = mapOldOrder({ id: 7, user_id: '42', product_name: 'Drip wire', duration: '1 day', price_paid: 16, delivered_key: ' KEY-ABC ', status: 'delivered', created_at: '2026-12-05T10:00:00Z' });
  assert.deepEqual([order.ref, order.tg_user_id, order.item, order.price_paise, order.key_text, order.created_at.toISOString()], ['7', 42, 'Drip wire - 1 day', 1600, 'KEY-ABC', '2026-12-05T10:00:00.000Z']);
  assert.equal(mapOldOrder({ id: 1, user_id: '42', product_name: 'X', key_text: 'K', amount_inr: '25.50', price_paid: 1 }).price_paise, 2550);
  for (const status of ['failed', 'pending', 'cancelled', 'EXPIRED']) assert.equal(mapOldOrder({ id: 2, user_id: '42', delivered_key: 'K', status }), null);
  const back = mapOldOrder({ order_id: 'PA-0B31', user_id: '42', product_name: 'X', amount_inr: 50, status: 'REFUNDED', payment_method: 'FAM', key_text: 'K', adminshops_note: 'Refunded by admin 1' });
  assert.deepEqual([back.status, back.key_text, back.paid_by, back.note, back.price_paise], ['refunded', '', 'upi', 'Refunded by admin 1', 5000]);
  assert.equal(mapOldOrder({ id: 3, user_id: '42', product_name: 'X', status: '' }), null);
  assert.equal(mapOldOrder({ id: 4, user_id: null, delivered_key: 'K' }), null);
  const real = mapOldOrder({ order_id: 'PA-7DA4', user_id: '42', product_name: 'HIJI DIDI ROOT', duration: '1 Days', quantity: 2, amount_inr: '100.00', status: 'PAID', payment_method: 'WALLET', key_text: 'K1\nK2' });
  assert.deepEqual([real.ref, real.item, real.price_paise, real.key_text, real.status, real.paid_by], ['PA-7DA4', 'HIJI DIDI ROOT - 1 Days x2', 10000, 'K1\nK2', 'completed', 'wallet']);
  assert.equal(mapOldOrder({ order_id: 'PA-TOPUP-1', user_id: '42', duration: 'Wallet Balance', amount_inr: '100.00', status: 'PAID', payment_method: 'FAM_TOPUP' }), null);
});
plain('an old payment is history only: paid stays paid, everything else is closed, tiny or huge amounts are dropped', () => {
  const paid = mapOldPayment({ order_id: 'P1', user_id: '42', amount_inr: 50, status: 'PAID', timestamp: 1796570929 });
  assert.deepEqual([paid.ref, paid.amount_paise, paid.paid, paid.created_at.toISOString()], ['old-P1', 5000, true, '2026-12-06T15:28:49.000Z']);
  assert.equal(mapOldPayment({ order_id: 'P2', user_id: '42', amount_inr: 50, status: 'pending' }).paid, false);
  assert.equal(mapOldPayment({ order_id: 'P3', user_id: '42', amount_inr: 0.5, status: 'paid' }), null);
  assert.equal(mapOldPayment({ order_id: 'P4', user_id: '42', amount_inr: 999999, status: 'paid' }), null);
});
plain('an old wallet line keeps its sign, note and admin; lines that repeat an order or a top-up are kept out of the customer history', () => {
  const credit = mapOldWalletLine({ id: 71, user_id: '42', amount: '300.00', kind: 'CREDIT', note: 'Admin credit', admin_id: '7', reference_id: null, created_at: '2026-12-14T06:35:28Z' });
  assert.deepEqual([credit.key, credit.delta_paise, credit.note, credit.by_admin, credit.in_history], ['71', 30000, 'Admin credit', 7, true]);
  const debit = mapOldWalletLine({ id: 167, user_id: '42', amount: '50.00', kind: 'DEBIT', note: 'Purchase PA-1', reference_id: 'ORDER_DEBIT:PA-1' });
  assert.deepEqual([debit.delta_paise, debit.in_history], [-5000, false]);
  assert.equal(mapOldWalletLine({ id: 165, user_id: '42', amount: '100', kind: 'CREDIT', reference_id: 'TOPUP:PA-TOPUP-1' }).in_history, false);
  assert.equal(mapOldWalletLine({ id: 168, user_id: '42', amount: '50', kind: 'CREDIT', reference_id: 'ORDER_REFUND:PA-1' }).in_history, true);
  assert.equal(mapOldWalletLine({ id: 1, user_id: '42', amount: '0', kind: 'CREDIT' }), null);
});
plain('the phone number comes over with only its digits', () => {
  assert.equal(mapOldUser(old({ phone: '+91 98765-43210' })).phone, '+919876543210');
  assert.equal(mapOldUser(old({})).phone, '');
});

plain('everything else on an old order is kept (gateway reference, request numbers, dates), but never its product or plan number', () => {
  const kept = oldDetails({ order_id: 'PA-1', product_id: 16, plan_id: 52, famgateway_order_id: 'FG-778', request_token: 'tok-1', adminshops_request_key: 'AS-9', status: 'PAID',
    payment_method: 'FAM', duration: '1 Day', quantity: 2, created_at: '2026-12-10T09:32:00Z', paid_at: '2026-12-10T09:33:00Z', expires_at: null });
  assert.deepEqual(kept, { gateway_ref: 'FG-778', request_token: 'tok-1', adminshops_ref: 'AS-9', status: 'PAID', payment_method: 'FAM', duration: '1 Day', quantity: 2, created_at: '2026-12-10T09:32:00.000Z', paid_at: '2026-12-10T09:33:00.000Z' });
  assert.deepEqual(mapOldOrder({ order_id: 'PA-1', user_id: '42', amount_inr: 16, key_text: 'K', status: 'PAID', famgateway_order_id: 'FG-778' }).details, { gateway_ref: 'FG-778', status: 'PAID' });
});
plain('only the old admin lines about a customer come over, each with its customer; product and broadcast lines never do', () => {
  const owners = new Map([['PA-FD1', 42]]);
  assert.deepEqual([mapOldAdminLog({ id: 1, admin_id: '9', action: 'WALLET_CREDIT', details: 'user=5218837228, amount=160.00' }).tg_user_id,
    mapOldAdminLog({ id: 2, action: 'RESELLER_TOGGLE', details: '5218837228=0' }).tg_user_id,
    mapOldAdminLog({ id: 3, action: 'ADMINSHOPS_REFUND', details: 'PA-FD1' }, owners).tg_user_id,
    mapOldAdminLog({ id: 4, action: 'ADMINSHOPS_REFUND', details: 'PA-UNKNOWN' }, owners).tg_user_id], [5218837228, 5218837228, 42, null]);
  for (const action of ['PRODUCT_CREATE', 'BULK_ADMINSHOPS_PID', 'CUSTOMER_PLAN_BULK', 'KEY_BULK_UPLOAD', 'BROADCAST', 'CATEGORY_CREATE'])
    assert.equal(mapOldAdminLog({ id: 5, action, details: 'user=5218837228' }), null);
});

test('the main admin brings old users into a bot once; a second run and existing users change nothing', async () => {
  const rows = [old({ wallet_balance: '50.00', phone: '9876543210' }), old({ telegram_id: '42', user_id: '42', username: null, full_name: null, wallet_balance: '7.50', phone: '9000000001', is_reseller: true }), { telegram_id: null }];
  const wallet = [{ id: 1, user_id: '5218837228', amount: '50.00', kind: 'CREDIT', note: 'Admin credit', admin_id: '1' }, { id: 2, user_id: '999', amount: '5', kind: 'CREDIT' }];
  const orders = [{ id: 7, user_id: '5218837228', product_name: 'Drip wire', duration: '1 day', price_paid: 16, delivered_key: 'KEY-ABC', purchase_date: '2026-12-05 10:00:00', status: 'delivered' },
    { id: 8, user_id: '5218837228', product_name: 'Drip wire', price_paid: 16, delivered_key: '', status: 'refunded' },
    { id: 9, user_id: '999', product_name: 'Stranger', price_paid: 5, delivered_key: 'KEY-X' }];
  const payments = [{ order_id: 'P1', user_id: '5218837228', amount_inr: 50, status: 'paid', timestamp: 1796570929 },
    { order_id: 'P2', user_id: '5218837228', amount_inr: 50, status: 'expired', timestamp: 1796571159 }];
  orders.push({ order_id: 'PA-TOPUP-1', user_id: '5218837228', duration: 'Wallet Balance', amount_inr: '100.00', status: 'PAID', payment_method: 'FAM_TOPUP', created_at: '2026-12-19T10:00:00Z' });
  orders[0].famgateway_order_id = 'FG-7';
  const log = [{ id: 1, admin_id: '1', action: 'WALLET_CREDIT', details: 'user=5218837228, amount=50.00', created_at: '2026-12-05T10:00:00Z' }, { id: 2, admin_id: '1', action: 'PRODUCT_CREATE', details: 'Drip wire' }];
  const seen = [];
  const { agent, pool } = await harness({ readOld: async url => { seen.push(url); return { users: rows, orders, payments, wallet, log }; } });
  const seller = await createUser(agent, 'old_bot_owner');
  const bot = (await pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_token,admin_telegram_id,expires_at)
    VALUES (gen_random_uuid(),$1,'Old shop','123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',1,now()+interval '5 days') RETURNING id`, [seller.id])).rows[0];
  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,wallet_paise) VALUES ($1,42,'Already here',100)", [bot.id]);
  const path = `/api/admin/hosted-bots/${bot.id}/import-users`, body = { databaseUrl: 'postgresql://u:p@old.example/db' };
  const first = (await write(agent, 'post', path, body).expect(200)).body;
  assert.deepEqual([first.found, first.added, first.already, first.skipped, first.balance_paise], [3, 1, 1, 1, '5000']);
  const second = (await write(agent, 'post', path, body).expect(200)).body;
  assert.deepEqual([second.added, second.already], [0, 2]);
  const saved = (await pool.query('SELECT tg_user_id,name,wallet_paise FROM bot_users WHERE bot_id=$1 ORDER BY tg_user_id', [bot.id])).rows;
  assert.deepEqual(saved.map(r => [String(r.tg_user_id), r.name, String(r.wallet_paise)]), [['42', 'Already here', '100'], ['5218837228', 'Subrajit', '5000']]);
  assert.deepEqual([first.orders_added, first.payments_added, second.orders_added, second.payments_added], [1, 3, 0, 0]);
  assert.deepEqual([first.refunds_added, first.wallet_lines_added, second.refunds_added, second.wallet_lines_added], [1, 1, 0, 0]);
  assert.deepEqual([first.kept_balance, second.kept_balance_count], [[], 0]);
  const phones = (await pool.query('SELECT phone FROM bot_users WHERE bot_id=$1 ORDER BY tg_user_id', [bot.id])).rows.map(r => r.phone);
  assert.deepEqual(phones, ['9000000001', '9876543210']);
  assert.equal((await pool.query('SELECT is_reseller FROM bot_users WHERE bot_id=$1 AND tg_user_id=42', [bot.id])).rows[0].is_reseller, true);
  assert.equal((await pool.query("SELECT old_ref FROM bot_purchases WHERE bot_id=$1 AND status='refunded'", [bot.id])).rows[0].old_ref, '8');
  const kept = (await pool.query("SELECT item,price_paise,key_text,status FROM bot_purchases WHERE bot_id=$1 AND status='completed'", [bot.id])).rows;
  assert.deepEqual(kept.map(r => [r.item, String(r.price_paise), r.key_text, r.status]), [['Drip wire - 1 day', '1600', 'KEY-ABC', 'completed']]);
  assert.equal((await pool.query('SELECT count(*) AS n FROM bot_orders WHERE bot_id=$1', [bot.id])).rows[0].n, '1');
  const money = (await pool.query('SELECT status FROM bot_deposits WHERE bot_id=$1 ORDER BY created_at', [bot.id])).rows.map(r => r.status);
  assert.deepEqual(money, ['paid', 'expired', 'paid']);
  assert.deepEqual([first.admin_lines_added, second.admin_lines_added], [1, 0]);
  const acts = (await pool.query('SELECT tg_user_id,action,details FROM bot_old_admin_log WHERE bot_id=$1', [bot.id])).rows;
  assert.deepEqual(acts.map(r => [String(r.tg_user_id), r.action, r.details]), [['5218837228', 'WALLET_CREDIT', 'user=5218837228, amount=50.00']]);
  assert.equal((await pool.query("SELECT old_details->>'gateway_ref' AS g FROM bot_purchases WHERE bot_id=$1 AND status='completed'", [bot.id])).rows[0].g, 'FG-7');
  assert.equal(seen[0], body.databaseUrl);
  const logs = await pool.query("SELECT details::text AS d FROM admin_logs WHERE action='hosted_bot_import_users'");
  assert.equal(logs.rows.length, 2); assert.ok(!logs.rows.some(r => r.d.includes('old.example')));
  await write(agent, 'post', path, { databaseUrl: 'https://not-a-database' }).expect(400);
});

// A backup file shaped like a file-based old bot: its own column names, 1/0 flags and dates as UTC text.
async function backupFile() {
  const path = join(tmpdir(), `test-old-${process.pid}-${Date.now()}.db`), db = new DatabaseSync(path);
  db.exec(`CREATE TABLE users (user_id INTEGER PRIMARY KEY, phone TEXT, first_name TEXT, username TEXT, balance REAL, joined_date TEXT, is_reseller INTEGER, is_banned INTEGER, referred_by INTEGER DEFAULT 0);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, product_name TEXT, price_paid REAL, delivered_key TEXT, purchase_date TEXT, source TEXT, api_order_id TEXT);
    CREATE TABLE transactions (order_id TEXT PRIMARY KEY, user_id INTEGER, amount_inr REAL, status TEXT, timestamp INTEGER);
    CREATE TABLE activity_logs (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, details TEXT, timestamp TEXT);
    INSERT INTO users VALUES (5888807628,'919814318536','Karan','Karanahir00',288.0,'2026-11-17 11:42:22',1,0,0),(9159975488,NULL,'Sahil','',26.079999999999984,'2026-11-21 12:01:27',0,1,5888807628);
    INSERT INTO orders VALUES (103,5888807628,'IPHONE PANEL (1 day)',99.0,'VINTAGE-C6EXZE','2026-12-21 10:25:16','API','SUP-9');
    INSERT INTO transactions VALUES ('N1',5888807628,50.0,'paid',1796570929),('N2',5888807628,20.0,'cancelled',1796570930);
    INSERT INTO activity_logs VALUES (1,5888807628,'VIEW_SHOP','','2026-12-21 10:00:00'),(2,9159975488,'PROMO_REDEEMED','Code: BATTH15, Amount: 15.0','2026-11-28 13:08:36'),(3,5888807628,'PERSONAL_DISCOUNT_SET','user 9159975488: 7%','2026-12-17 14:51:02');`);
  db.close();
  const bytes = await readFile(path); await rm(path);
  return bytes;
}
plain('a backup file is read with its own column names: balance in rupees, 1/0 flags, dates as UTC, and only account lines of its activity log', async () => {
  const old = await readOldFile(await backupFile());
  const [karan, sahil] = old.users.map(mapOldUser);
  assert.deepEqual([karan.name, karan.wallet_paise, karan.is_reseller, karan.is_banned, karan.phone, karan.created_at.toISOString()], ['Karan', 28800, true, false, '919814318536', '2026-11-17T11:42:22.000Z']);
  assert.deepEqual([sahil.wallet_paise, sahil.is_reseller, sahil.is_banned, sahil.referred_by], [2608, false, true, 5888807628]);
  const order = mapOldOrder(old.orders[0]);
  assert.deepEqual([order.ref, order.price_paise, order.key_text, order.status, order.created_at.toISOString(), order.details], ['103', 9900, 'VINTAGE-C6EXZE', 'completed', '2026-12-21T10:25:16.000Z', { source: 'API', supplier_ref: 'SUP-9' }]);
  assert.deepEqual(old.payments.map(mapOldPayment).map(p => [p.ref, p.amount_paise, p.paid]), [['old-N1', 5000, true], ['old-N2', 2000, false]]);
  assert.deepEqual(old.log.map(row => mapOldAdminLog(row)).filter(Boolean).map(a => [a.action, a.tg_user_id]), [['PROMO_REDEEMED', 9159975488], ['PERSONAL_DISCOUNT_SET', 9159975488]]);
  await assert.rejects(readOldFile(Buffer.from('x'.repeat(500))), /not a backup file/);
});

test('the main admin brings a backup file into a bot; a second run adds nothing and nothing the bot had is changed', async () => {
  const { agent, pool } = await harness();
  const seller = await createUser(agent, 'file_bot_owner');
  const bot = (await pool.query(`INSERT INTO hosted_bots(id,user_id,name,bot_token,admin_telegram_id,expires_at)
    VALUES (gen_random_uuid(),$1,'File shop','123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaX',1,now()+interval '5 days') RETURNING id`, [seller.id])).rows[0];
  await pool.query("INSERT INTO bot_users(bot_id,tg_user_id,name,wallet_paise) VALUES ($1,9159975488,'Already here',700)", [bot.id]);
  const path = `/api/admin/hosted-bots/${bot.id}/import-file`, body = { file: (await backupFile()).toString('base64') };
  const first = (await write(agent, 'post', path, body).expect(200)).body;
  assert.deepEqual([first.found, first.added, first.already, first.balance_paise, first.orders_added, first.payments_added, first.admin_lines_added], [2, 1, 1, '28800', 1, 2, 2]);
  const second = (await write(agent, 'post', path, body).expect(200)).body;
  assert.deepEqual([second.added, second.orders_added, second.payments_added, second.admin_lines_added], [0, 0, 0, 0]);
  const saved = (await pool.query('SELECT tg_user_id,name,wallet_paise,is_reseller FROM bot_users WHERE bot_id=$1 ORDER BY tg_user_id', [bot.id])).rows;
  assert.deepEqual(saved.map(r => [String(r.tg_user_id), r.name, String(r.wallet_paise), r.is_reseller]), [['5888807628', 'Karan', '28800', true], ['9159975488', 'Already here', '700', false]]);
  await write(agent, 'post', path, { file: Buffer.from('not a database file'.repeat(20)).toString('base64') }).expect(400);
});
