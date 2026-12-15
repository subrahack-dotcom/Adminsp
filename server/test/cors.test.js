import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const appFor = origins => createApp({
  pool: { async query(sql) { return { rows: sql.includes('INSERT INTO rate_limit_buckets') ? [{ count:1 }] : [] }; } },
  config: loadConfig({ DATABASE_URL:'postgres://test:test@localhost/test',
    ADMIN_LOGIN_PASSWORD:'test-password-long-enough', ALLOWED_ORIGINS:origins, NODE_ENV:'test' }),
});

test('star permits all website origins and bearer preflights without cookie credentials', async () => {
  const api = request(appFor('*'));
  for (const origin of ['https://one.example','https://two.example','http://localhost:4321']) {
    const response = await api.options('/api/v1/balance').set('Origin', origin)
      .set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'authorization').expect(204);
    assert.equal(response.headers['access-control-allow-origin'], '*');
    assert.equal(response.headers['access-control-allow-credentials'], undefined);
    assert.match(response.headers['access-control-allow-headers'], /Authorization/);
    await api.get('/health').set('Origin', origin).expect(200);
  }
});

test('wildcard does not bypass API authentication or cookie-login origin protection', async () => {
  const api = request(appFor('*'));
  await api.get('/api/v1/balance').set('Origin', 'https://other.example').expect(401);
  await api.get('/api/admin/users').set('Origin', 'https://other.example').expect(401);
  await api.post('/api/auth/login').set('Origin', 'https://other.example')
    .send({ username:'admin', password:'test-password-long-enough' }).expect(403);
});

test('explicit origins keep credentialed CORS even alongside star', async () => {
  const api = request(appFor('*,https://trusted.example'));
  const response = await api.options('/api/auth/login').set('Origin', 'https://trusted.example')
    .set('Access-Control-Request-Method', 'POST').expect(204);
  assert.equal(response.headers['access-control-allow-origin'], 'https://trusted.example');
  assert.equal(response.headers['access-control-allow-credentials'], 'true');
});

test('without star only explicitly configured origins pass CORS', async () => {
  const api = request(appFor('https://trusted.example'));
  await api.get('/health').set('Origin', 'https://other.example').expect(403);
  const response = await api.get('/health').set('Origin', 'https://trusted.example').expect(200);
  assert.equal(response.headers['access-control-allow-origin'], 'https://trusted.example');
  await api.get('/health').expect(200);
});