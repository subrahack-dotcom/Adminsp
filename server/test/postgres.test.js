import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { ORIGIN, PASSWORD, write, createUser, createProduct, apiToken, mapUpstream, providerKeys } from './helper.js';

test('real PostgreSQL migrations, concurrent wallet updates, approvals and rollback', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  // Always use an isolated temporary schema; never touch the public business tables.
  const schema = `adminshops_test_${randomUUID().replaceAll('-','')}`;
  const config = loadConfig({ NODE_ENV:'test', DATABASE_URL:process.env.TEST_DATABASE_URL,
    DATABASE_SSL:process.env.TEST_DATABASE_SSL ?? 'disable', ADMIN_LOGIN_PASSWORD:PASSWORD, ALLOWED_ORIGINS:ORIGIN });
  const bootstrap = createPool(config);
  let pool;
  try {
    await bootstrap.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString:config.databaseUrl, ssl:config.ssl, max:5,
      options:`-c search_path=${schema}`, statement_timeout:10000 });
    await migrate(pool); await migrate(pool); // Re-running applies nothing twice.
    const agent = request.agent(createApp({ pool,config }));
    await write(agent,'post','/api/auth/login',{ username:'admin',password:PASSWORD }).expect(200);
    const user = await createUser(agent);
    const credits = Array.from({ length:5 },(_,i) => ({ amount:'1.25',direction:'credit',note:'Concurrent credit',idempotencyKey:`concurrent_${i}` }));
    await Promise.all(credits.map(c => write(agent,'post',`/api/admin/users/${user.id}/balance`,c).expect(200)));
    await Promise.all(Array.from({ length:3 },() => write(agent,'post',`/api/admin/users/${user.id}/balance`,credits[0]).expect(200)));
    assert.equal(Number((await agent.get(`/api/admin/users/${user.id}`).expect(200)).body.balance_cents),625);
    const deposit = (await write(agent,'post','/api/admin/deposits',{ userId:user.id,amount:'3',reference:'concurrent_deposit' }).expect(201)).body;
    await Promise.all(Array.from({ length:5 },() => write(agent,'post',`/api/admin/deposits/${deposit.id}/review`,{ status:'approved' }).expect(200)));
    assert.equal(Number((await agent.get(`/api/admin/users/${user.id}`).expect(200)).body.balance_cents),925);
    // A forced audit failure must roll back the preceding balance write.
    await pool.query(`ALTER TABLE admin_logs ADD CONSTRAINT test_audit_failure CHECK (action <> 'balance_adjust') NOT VALID`);
    await write(agent,'post',`/api/admin/users/${user.id}/balance`,{ amount:'1',direction:'credit',note:'Must roll back',idempotencyKey:'rollback_0001' }).expect(500);
    assert.equal(Number((await agent.get(`/api/admin/users/${user.id}`).expect(200)).body.balance_cents),925);
    const stats = await agent.get('/api/admin/dashboard').expect(200);
    assert.equal(stats.body.totalUsers,1); assert.equal(stats.body.depositedTodayCents,'300');
    await pool.query('ALTER TABLE admin_logs DROP CONSTRAINT test_audit_failure');
    // Two real-API purchases: one key delivered, one uncertain. Both reservations stay charged.
    const other = await createUser(agent,'seller_two');
    for (const u of [user,other]) await write(agent,'post',`/api/admin/users/${u.id}/balance`,{ amount:'5',direction:'credit',note:'race',idempotencyKey:`race_${u.username}` }).expect(200);
    const product = await createProduct(agent,{ price:'5.00',keys:['ONLY-KEY'] });
    await mapUpstream(pool,product);
    const fetcher=providerKeys(['ONLY-KEY']);
    const tokens = [await apiToken(agent,user.id),await apiToken(agent,other.id)];
    const results = await Promise.all(tokens.map(t => request(createApp({ pool,config,fetcher })).post('/api/v1/purchase').set('Authorization',`Bearer ${t}`).send({ planId:product.plans[0].id })));
    assert.deepEqual(results.map(r => r.status).sort(),[201,202]);
    assert.equal((await agent.get('/api/admin/sales').expect(200)).body.total,1);
    const balances = await Promise.all([user,other].map(async u => Number((await agent.get(`/api/admin/users/${u.id}`).expect(200)).body.balance_cents)));
    assert.equal(balances[0]+balances[1],925+500+500-1000);
  } finally {
    await pool?.end();
    await bootstrap.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await bootstrap.end();
  }
});