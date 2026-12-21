import test from 'node:test';
import assert from 'node:assert/strict';
import { retailCents, upstreamCall, syncCatalog } from '../src/upstream.js';

const cfg = { url: 'https://parent.example', token: 'tok', pct: 0, fixed: 0 };
const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

test('selling price is parent cost plus percent margin plus fixed margin', () => {
  assert.equal(retailCents(2500, 0, 0), 2500); assert.equal(retailCents(2500, 10, 0), 2750); assert.equal(retailCents(2500, 10, 5), 3250);
});
test('upstream generate forwards the durable order id as idempotency key', async () => {
  let sent;
  const data = await upstreamCall(cfg, 'POST', '/generate', {product_id:62,quantity:1,idempotency_key:'sale-1'}, async (url, opts) => { sent = { url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }; return { ok: true, status: 200, json: async () => ({ ok: true, data: { keys: ['AAAA-BBBB'] } }) }; });
  assert.equal(data.keys[0], 'AAAA-BBBB');
  assert.deepEqual(sent, { url: 'https://parent.example/generate', body: { product_id: 62, quantity: 1, idempotency_key: 'sale-1' }, auth: 'Bearer tok' });
});
test('a parent error is rejected for the durable order handler to keep pending', async () => {
  // The real reason is kept for the main admin (detail); everyone else gets a message that does not mention a parent shop.
  const hidden = error => { assert.doesNotMatch(error.message, /parent|Low balance/i); return true; };
  await assert.rejects(upstreamCall(cfg, 'POST', '/generate', {}, reply(200, { ok: false, error: { message: 'Low balance' } })), e => hidden(e) && /Low balance/.test(e.detail));
  await assert.rejects(upstreamCall({ ...cfg, token: '' }, 'GET', '/balance'), e => hidden(e) && /not connected/.test(e.detail));
});
test('catalog sync explicitly includes Glory and stores its guild requirement',async()=>{
  const statements=[];
  const db={query:async(sql,values)=>{statements.push({sql,values});return {rows:[]};}};
  let url;
  await syncCatalog(db,cfg,async(u)=>{url=u;return {ok:true,status:200,json:async()=>({ok:true,data:{products:[{product_id:62,product_name:'Guild Glory',duration:'1 Day',price_usd:0.5,needs_guild_id:true}]}})};});
  assert.equal(url,'https://parent.example/catalog?include=glory');
  const insert=statements.find(s=>s.sql.startsWith('INSERT INTO product_plans'));
  assert.match(insert.sql,/needs_guild_id/);assert.equal(insert.values[7],true);
});

test('parent cost uses only price_usd, in US cents', async () => {
  const { usdCents } = await import('../src/upstream.js');
  assert.equal(usdCents({ price: 15.0, price_usd: 0.3, default_user_price: 19.5 }), 30);
  assert.equal(usdCents({ price: 127.5, price_usd: 2.55 }), 255);
});
test('disable true marks an item disabled', async () => {
  const { isDisabled } = await import('../src/upstream.js');
  assert.equal(isDisabled({ disable: true }), true);
  assert.equal(isDisabled({ disabled: true }), true);
  assert.equal(isDisabled({ disable: false }), false);
  assert.equal(isDisabled({}), false);
});

test('parent cost follows the parent\'s own "₹ for $1" when one is saved', async () => {
  const { parentCostCents } = await import('../src/upstream.js');
  assert.equal(parentCostCents({ price_usd: 1 }, { usdInr: 25, inrPerUsd: 1 }), 2500);
  assert.equal(parentCostCents({ price_usd: 0.3 }, { usdInr: 25, inrPerUsd: 25 }), 30);
  assert.equal(parentCostCents({ price_usd: 0.3 }, { usdInr: 0, inrPerUsd: 80 }), 30);   // no parent rate: its dollar is this shop's dollar
});
