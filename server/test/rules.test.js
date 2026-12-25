import test from 'node:test';
import assert from 'node:assert/strict';
import { toCents, balanceAfter, priceFor, creditedCents } from '../src/validation.js';
import { hashPassword, verifyPassword, totpCode, verifyTotp } from '../src/security.js';
import { loadConfig } from '../src/config.js';
import { transaction } from '../src/db/pool.js';

test('money is exact integer cents, not floating-point arithmetic', () => {
  assert.equal(toCents('0.29'),29); assert.equal(toCents('123.4'),12340); assert.equal(toCents('0'),0);
});
test('money rejects negatives, excessive precision and scientific notation', () => {
  for (const input of ['-1','1.001','1e3','NaN','01.00']) assert.throws(() => toCents(input));
});
test('wallet credit and debit are bounded and never overdraw', () => {
  assert.equal(balanceAfter(1000,250,'credit'),1250); assert.equal(balanceAfter(1000,250,'debit'),750);
  assert.throws(() => balanceAfter(100,101,'debit')); assert.throws(() => balanceAfter(9999999999,1,'credit'));
});
test('passwords are stored salted and verify only the exact password', () => {
  const stored = hashPassword('correct horse');
  assert.notEqual(stored, hashPassword('correct horse')); assert.equal(stored.includes('correct'), false);
  assert.equal(verifyPassword('correct horse', stored), true); assert.equal(verifyPassword('wrong', stored), false); assert.equal(verifyPassword('x', null), false);
});
test('authenticator codes follow RFC 6238 and allow one step of clock drift only', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238 test secret "12345678901234567890"
  assert.equal(totpCode(secret, 59000), '287082'); assert.equal(totpCode(secret, 1111111109000), '081804');
  assert.equal(verifyTotp(secret, '287082', 59000 + 30000), true); assert.equal(verifyTotp(secret, '287082', 59000 + 90000), false);
  assert.equal(verifyTotp(secret, 'abc', 59000), false);
});
test('seller price: special price, then reseller price for reseller tiers, then normal price', () => {
  const plan = { price_cents: '1000', reseller_price_cents: '800' };
  assert.equal(priceFor({ tier: 'user' }, plan, null), 1000); assert.equal(priceFor({ tier: 'pro' }, plan, undefined), 800);
  assert.equal(priceFor({ tier: 'reseller' }, { price_cents: 1000, reseller_price_cents: null }, null), 1000);
  assert.equal(priceFor({ tier: 'pro' }, plan, '0'), 0);
});
test('original price: a seller of any account type pays what the supplier charged, where the plan has such a price; a special price still wins', () => {
  const plan = { price_cents: '1000', reseller_price_cents: '800', pro_price_cents: '700', cost_cents: '600' };
  for (const tier of ['user', 'reseller', 'pro']) assert.equal(priceFor({ tier, at_cost: true }, plan, null), 600);
  // Owner's rule 2026-12-21: a special price is used on every account type, also while Original price is on.
  for (const tier of ['user', 'reseller', 'pro']) { assert.equal(priceFor({ tier, at_cost: true }, plan, 900), 900); assert.equal(priceFor({ tier, at_cost: false }, plan, 450), 600);   // never below cost (owner's rule 2026-12-25)
    }
  assert.equal(priceFor({ tier: 'user', at_cost: false }, plan, null), 1000);
  // Own-stock plans have no supplier price: the normal rules stay.
  assert.equal(priceFor({ tier: 'reseller', at_cost: true }, { ...plan, cost_cents: null }, null), 800);
  assert.equal(priceFor({ tier: 'user', at_cost: true }, { ...plan, cost_cents: 0 }, null), 1000);
});
test('deposit credit uses the seller rate and rounds to the cent', () => {
  assert.equal(creditedCents(425, 10000), 425); assert.equal(creditedCents(425, 15000), 638); assert.equal(creditedCents('100', 3333), 33);
});
test('production configuration fails closed and never echoes credentials', () => {
  const env = { DATABASE_URL:'postgres://secret:private@localhost/db', ADMIN_LOGIN_PASSWORD:'short', ALLOWED_ORIGINS:'https://admin.example.test', NODE_ENV:'production' };
  assert.throws(() => loadConfig(env), error => !error.message.includes('private') && !error.message.includes('short') && error.message.includes('ADMIN_LOGIN_PASSWORD'));
  assert.throws(() => loadConfig({ ...env, ADMIN_LOGIN_PASSWORD:'long-enough-password', ALLOWED_ORIGINS:'http://admin.example.test' }));
});
test('star allows all CORS origins and can accompany exact trusted origins', () => {
  const env = { DATABASE_URL:'postgres://user:password@localhost/db', ADMIN_LOGIN_PASSWORD:'long-enough-password', NODE_ENV:'production' };
  assert.deepEqual(loadConfig({ ...env, ALLOWED_ORIGINS:'*' }).origins, ['*']);
  assert.deepEqual(loadConfig({ ...env, ALLOWED_ORIGINS:' *, https://admin.example.test ' }).origins, ['*','https://admin.example.test']);
  for (const origin of ['https://*.example.test','https://admin.example.test/','null']) {
    assert.throws(() => loadConfig({ ...env, ALLOWED_ORIGINS:origin }));
  }
});
test('connection string cannot override verified TLS configuration', () => {
  const config = loadConfig({ DATABASE_URL:'postgres://user:password@localhost/db?sslmode=no-verify',
    DATABASE_SSL:'verify-full',ADMIN_LOGIN_PASSWORD:'long-enough-password',ALLOWED_ORIGINS:'https://admin.example.test' });
  assert.equal(config.ssl.rejectUnauthorized,true);
  assert.equal(new URL(config.databaseUrl).searchParams.has('sslmode'),false);
});
test('transaction commits successful work and releases connection', async () => {
  const calls = [];
  const pool = { async connect() { return { async query(q) { calls.push(q); }, release() { calls.push('release'); } }; } };
  assert.equal(await transaction(pool,async () => 42),42);
  assert.deepEqual(calls,['BEGIN','COMMIT','release']);
});
test('transaction rolls back failed work and releases connection', async () => {
  const calls = [];
  const pool = { async connect() { return { async query(q) { calls.push(q); }, release() { calls.push('release'); } }; } };
  await assert.rejects(transaction(pool,async () => { throw new Error('failure'); }), /failure/);
  assert.deepEqual(calls,['BEGIN','ROLLBACK','release']);
});
test('database schema name is validated and error logs never include connection details', async () => {
  const { describeDbError } = await import('../src/db/pool.js');
  const env = { DATABASE_URL:'postgres://user:password@localhost/db', ADMIN_LOGIN_PASSWORD:'long-enough-password', ALLOWED_ORIGINS:'https://a.example' };
  assert.equal(loadConfig({ ...env, DATABASE_SCHEMA:'adminshops' }).schema, 'adminshops');
  assert.throws(() => loadConfig({ ...env, DATABASE_SCHEMA:'bad"; DROP' }));
  assert.equal(describeDbError(Object.assign(new Error('relation "users" already exists'), { code:'42P07' })), 'code=42P07 relation "users" already exists');
  assert.equal(describeDbError(Object.assign(new Error('connect ECONNREFUSED postgres://user:password@h'), { code:'ECONNREFUSED' })), 'code=ECONNREFUSED');
});
