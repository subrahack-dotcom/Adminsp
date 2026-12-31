import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { placeOrder, settleOrder } from '../src/orders.js';
import { saveUpstream } from '../src/upstream.js';
import { harness, closeAll, createProduct, createUser, REAL, write, apiToken } from './helper.js';

after(closeAll);
async function setup(glory=false,options={}) {
  const h=await harness(options);
  const user=await createUser(h.agent,`order_user`,{startingBalance:'10'});
  const product=await createProduct(h.agent,{price:'2.50'});
  await h.pool.query("UPDATE products SET source='upstream' WHERE id=$1",[product.id]);
  await h.pool.query('UPDATE product_plans SET source_plan_id=$2,needs_guild_id=$3 WHERE id=$1',[product.plans[0].id,'62',glory]);
  await saveUpstream(h.pool,{url:'https://provider.example/api/v1',token:'test-provider-key'});
  const req={user:{id:user.id},portal:true};
  const body={planId:product.plans[0].id,idempotency_key:'order-1001',...(glory?{guild_id:'123456789'}:{})};
  const balance=async()=>Number((await h.pool.query('SELECT balance_cents FROM users WHERE id=$1',[user.id])).rows[0].balance_cents);
  return {...h,user,product,req,body,balance};
}
const response=data=>({ok:true,status:200,json:async()=>({ok:true,data})});

test('all key products reserve/debit before real API fulfillment and retries never buy or charge twice',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;
  const fetcher=async(url,options)=>{
    calls++;assert.equal(await h.balance(),750);
    const orders=(await h.pool.query('SELECT * FROM purchase_orders')).rows;
    assert.equal(orders.length,1);assert.equal(orders[0].status,'pending');
    const body=JSON.parse(options.body);assert.equal(body.product_id,62);assert.equal(body.idempotency_key,orders[0].id);
    return response({keys:['DELIVERED-KEY']});
  };
  const result=await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(result.status,'completed');assert.equal(result.key,'DELIVERED-KEY');
  const retry=await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(retry.order_id,result.order_id);assert.equal(calls,1);assert.equal(await h.balance(),750);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM key_sales')).rows[0].count),1);
});
test('timeout after upstream charge stays pending and never automatically refunds or retries',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;
  const fetcher=async()=>{calls++;throw new Error('Simulated connection lost after provider charged');};
  const result=await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(result.status,'pending');assert.equal(await h.balance(),750);
  await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(calls,1);assert.equal(await h.balance(),750);
  assert.equal((await h.pool.query('SELECT upstream_state FROM purchase_orders')).rows[0].upstream_state,'uncertain');
});
test('upstream failure, unreadable reply and missing key all preserve pending debit for owner review',{skip:!REAL},async()=>{
  const h=await setup();
  for(const [i,fetcher] of [async()=>({ok:false,status:500,json:async()=>({ok:false,error:{message:'Failed'}})}),async()=>({ok:true,status:200,json:async()=>{throw new Error('Bad JSON');}}),async()=>response({keys:[]})].entries()) {
    const result=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:`failure-${i}`},fetcher);
    assert.equal(result.status,'pending');
  }
  assert.equal(await h.balance(),250);
});
test('Glory requires guild_id, sends it, and upstream failed/refunded never refunds the local wallet',{skip:!REAL},async()=>{
  const h=await setup(true);
  await assert.rejects(placeOrder(h.pool,h.req,{...h.body,guild_id:undefined}),/Guild ID is required/);
  assert.equal(await h.balance(),1000);
  const result=await placeOrder(h.pool,h.req,h.body,async(url,options)=>{
    assert.equal(JSON.parse(options.body).guild_id,'123456789');
    return response({launch:{id:12,state:'failed',refunded:true}});
  });
  assert.equal(result.status,'pending');assert.equal(await h.balance(),750);
  const row=(await h.pool.query('SELECT * FROM purchase_orders')).rows[0];
  assert.equal(row.upstream_state,'failed');assert.equal(row.upstream_launch_id,'12');
});
test('owner manual refund is exactly once; settled orders cannot be changed',{skip:!REAL},async()=>{
  const h=await setup();const result=await placeOrder(h.pool,h.req,h.body,async()=>{throw new Error('Timeout');});
  const path=`/api/admin/orders/${result.order_id}/review`;
  await write(h.agent,'post',path,{action:'pending',note:'Still checking real API account'}).expect(200);
  assert.equal(await h.balance(),750);
  assert.equal((await h.pool.query('SELECT status,review_note FROM purchase_orders')).rows[0].review_note,'Still checking real API account');
  await write(h.agent,'post',path,{action:'refund',note:'Verified in provider account'}).expect(200);
  await write(h.agent,'post',path,{action:'refund',note:'Duplicate click'}).expect(409);
  await write(h.agent,'post',path,{action:'complete',key:'LATE-KEY',note:'Late update'}).expect(409);
  assert.equal(await h.balance(),1000);
});
test('Glory validation and owner evidence are read-only and never change a pending order or refund',{skip:!REAL},async()=>{
  const fetcher=async(url)=>url.includes('guild_id=')?response({guild_id:'123456789',valid:true,message:''}):response({launch:{id:12,state:'failed',refunded:true,token:'must-not-return'}});
  const h=await setup(true,{fetcher});
  const token=await apiToken(h.agent,h.user.id);
  await h.api.get('/api/v1/glory?guild_id=123456789').set('Authorization',`Bearer ${token}`).expect(200).then(r=>assert.equal(r.body.data.valid,true));
  assert.equal(await h.balance(),1000);
  const result=await placeOrder(h.pool,h.req,h.body,async()=>response({launch:{id:12,state:'pending'}}));
  await h.agent.get(`/api/admin/orders/${result.order_id}/evidence`).expect(200).then(r=>{
    assert.equal(r.body.refunded,true);assert.equal(r.body.token,undefined);assert.equal(r.body.state,'failed');
  });
  assert.equal(await h.balance(),750);
  assert.equal((await h.pool.query('SELECT status FROM purchase_orders')).rows[0].status,'pending');
});
test('manual key completion delivers the key without a second charge; missing key cannot settle',{skip:!REAL},async()=>{
  const h=await setup();const result=await placeOrder(h.pool,h.req,h.body,async()=>{throw new Error('Timeout');});
  await assert.rejects(settleOrder(h.pool,result.order_id,{action:'complete',note:'Checked'},null),/Delivered key/);
  await settleOrder(h.pool,result.order_id,{action:'complete',key:'MANUAL-DELIVERY'},null);
  assert.equal(await h.balance(),750);
  assert.equal((await h.pool.query('SELECT key_text FROM key_sales')).rows[0].key_text,'MANUAL-DELIVERY');
});
test('concurrent duplicate requests share one reservation, charge and fulfillment',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;let entered;let release;
  const started=new Promise(r=>{entered=r;});const ready=new Promise(r=>{release=r;});
  const first=placeOrder(h.pool,h.req,h.body,async()=>{calls++;entered();await ready;return response({keys:['ONLY-ONCE']});});
  await started;
  const duplicate=await placeOrder(h.pool,h.req,h.body,async()=>{calls++;return response({keys:['DUPLICATE']});});
  assert.equal(duplicate.status,'pending');release();await first;
  assert.equal(calls,1);assert.equal(await h.balance(),750);
});
test('seller token cannot review orders or read another seller order and conflicting retry IDs are rejected',{skip:!REAL},async()=>{
  const h=await setup(true);const result=await placeOrder(h.pool,h.req,h.body,async()=>response({launch:{id:12,state:'pending'}}));
  const other=await createUser(h.agent,'other_seller');const token=await apiToken(h.agent,other.id);
  await h.api.get('/api/v1/orders').set('Authorization',`Bearer ${token}`).expect(200).then(r=>assert.equal(r.body.total,0));
  await h.api.get(`/api/v1/glory?id=${result.order_id}`).set('Authorization',`Bearer ${token}`).expect(404);
  await h.api.post(`/api/admin/orders/${result.order_id}/review`).set('Authorization',`Bearer ${token}`).send({action:'refund',note:'Wrong actor'}).expect(401);
  await assert.rejects(placeOrder(h.pool,h.req,{...h.body,guild_id:'999'}),/different order/);
});
test('unmapped providers and insufficient balances never send to upstream or reserve orders',{skip:!REAL},async()=>{
  const h=await setup();await h.pool.query("UPDATE products SET source='haxxcker' WHERE id=$1",[h.product.id]);
  let calls=0;const fetcher=async()=>{calls++;return response({keys:['X']});};
  await assert.rejects(placeOrder(h.pool,h.req,h.body,fetcher),/temporarily unavailable/);
  await h.pool.query("UPDATE products SET source='upstream' WHERE id=$1",[h.product.id]);
  await h.pool.query('UPDATE users SET balance_cents=0 WHERE id=$1',[h.user.id]);
  await assert.rejects(placeOrder(h.pool,h.req,h.body,fetcher),/Insufficient balance/);
  assert.equal(calls,0);assert.equal(Number((await h.pool.query('SELECT count(*) FROM purchase_orders')).rows[0].count),0);
});
test('a price that fell below the supplier cost is charged at that cost, never less',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;const fetcher=async()=>{calls++;return response({keys:['X']});};
  await h.pool.query('UPDATE product_plans SET cost_cents=300 WHERE id=$1',[h.product.plans[0].id]);   // costs $3.00, sells at $2.50
  assert.equal((await placeOrder(h.pool,h.req,h.body,fetcher)).status,'completed');assert.equal(calls,1);assert.equal(await h.balance(),700);
});
test('a key the supplier generated is saved even when finishing the order fails, and can then only be delivered, never refunded',{skip:!REAL},async()=>{
  const h=await setup();
  // Finishing fails: the buyer's key sale cannot be written.
  await h.pool.query('ALTER TABLE key_sales ADD CONSTRAINT block_for_test CHECK (false) NOT VALID');
  const result=await placeOrder(h.pool,h.req,h.body,async()=>response({keys:['PAID-KEY']}));
  await h.pool.query('ALTER TABLE key_sales DROP CONSTRAINT block_for_test');
  assert.equal(result.status,'pending');assert.equal(await h.balance(),750);
  const row=(await h.pool.query('SELECT upstream_state,delivery FROM purchase_orders')).rows[0];
  assert.deepEqual([row.upstream_state,row.delivery.key],['delivered','PAID-KEY']);
  await assert.rejects(settleOrder(h.pool,result.order_id,{action:'refund'},null),/already generated/);
  const done=await settleOrder(h.pool,result.order_id,{action:'complete'},null);   // no key typed: the saved one is used
  assert.equal(done.status,'completed');assert.equal((await h.pool.query('SELECT key_text FROM key_sales')).rows[0].key_text,'PAID-KEY');
  assert.equal(await h.balance(),750);
});
async function stockSetup(keys=['STOCK-FIRST','STOCK-SECOND']) {
  const h=await harness();
  const user=await createUser(h.agent,'stock_user',{startingBalance:'10'});
  const product=await createProduct(h.agent,{price:'2.50',keys});
  const req={user:{id:user.id},portal:true};
  const body={planId:product.plans[0].id,idempotency_key:'stock-1001'};
  const balance=async()=>Number((await h.pool.query('SELECT balance_cents FROM users WHERE id=$1',[user.id])).rows[0].balance_cents);
  return {...h,user,product,req,body,balance};
}
test('uploaded stock delivers in upload order without real API configuration or calls; retry consumes and charges once',{skip:!REAL},async()=>{
  const h=await stockSetup();let calls=0;
  const fetcher=async()=>{calls++;throw new Error('Stock must not call upstream');};
  const result=await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(result.status,'completed');assert.equal(result.key,'STOCK-FIRST');
  const retry=await placeOrder(h.pool,h.req,h.body,fetcher);
  assert.equal(retry.order_id,result.order_id);assert.equal(retry.key,result.key);assert.equal(await h.balance(),750);
  const next=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'stock-1002'},fetcher);
  assert.equal(next.key,'STOCK-SECOND');assert.equal(await h.balance(),500);assert.equal(calls,0);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM stock_keys WHERE sale_id IS NOT NULL')).rows[0].count),2);
});
test('empty stock rejects before debit or order creation and never falls back to upstream',{skip:!REAL},async()=>{
  const h=await stockSetup([]);let calls=0;
  await assert.rejects(placeOrder(h.pool,h.req,h.body,async()=>{calls++;}),/Out of stock/);
  assert.equal(await h.balance(),1000);assert.equal(calls,0);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM purchase_orders')).rows[0].count),0);
});
test('stock delivery rollback keeps the wallet and uploaded key available',{skip:!REAL},async()=>{
  const h=await stockSetup();
  await h.pool.query("CREATE FUNCTION fail_stock_sale() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced stock settlement failure'; END $$");
  await h.pool.query('CREATE TRIGGER fail_stock BEFORE UPDATE ON stock_keys FOR EACH ROW EXECUTE FUNCTION fail_stock_sale()');
  await assert.rejects(placeOrder(h.pool,h.req,h.body),/forced stock settlement failure/);
  assert.equal(await h.balance(),1000);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM stock_keys WHERE sale_id IS NULL')).rows[0].count),2);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM key_sales')).rows[0].count),0);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM purchase_orders')).rows[0].count),0);
});
test('concurrent buyers cannot receive the same uploaded stock key',{skip:!REAL},async()=>{
  const h=await stockSetup(['ONLY-STOCK']);
  const other=await createUser(h.agent,'stock_other',{startingBalance:'10'});
  const results=await Promise.allSettled([placeOrder(h.pool,h.req,h.body),placeOrder(h.pool,{user:{id:other.id},portal:true},h.body)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(results.find(r=>r.status==='rejected').reason.message,/Out of stock/);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM key_sales')).rows[0].count),1);
  const balances=(await h.pool.query('SELECT balance_cents FROM users ORDER BY balance_cents')).rows.map(r=>Number(r.balance_cents));
  assert.deepEqual(balances,[750,1000]);
});
test('seller catalog and generate include both uploaded stock and real API plans',{skip:!REAL},async()=>{
  const h=await stockSetup();
  const upstream=await createProduct(h.agent,{name:'API product',keys:[]});
  await h.pool.query("UPDATE products SET source='upstream' WHERE id=$1",[upstream.id]);
  await h.pool.query('UPDATE product_plans SET needs_guild_id=true WHERE product_id=$1',[h.product.id]);
  const token=await apiToken(h.agent,h.user.id);
  await h.api.get('/api/v1/catalog').set('Authorization',`Bearer ${token}`).expect(200).then(r=>{
    assert.equal(r.body.data.length,2);
    assert.equal(r.body.data.find(p=>p.id===h.product.id).plans[0].stock,2);
    assert.equal(r.body.data.find(p=>p.id===h.product.id).plans[0].needs_guild_id,false);
    assert.equal(r.body.data.find(p=>p.id===upstream.id).plans[0].stock,null);
  });
  await h.api.post('/api/v1/generate').set('Authorization',`Bearer ${token}`).send({product_id:h.product.plans[0].number,quantity:1,idempotency_key:'api-stock'}).expect(201).then(r=>assert.equal(r.body.key,'STOCK-FIRST'));
  assert.equal(await h.balance(),750);
});

test('insufficient stock buyer balance leaves inventory available and no order',{skip:!REAL},async()=>{
  const h=await stockSetup();
  await h.pool.query('UPDATE users SET balance_cents=0 WHERE id=$1',[h.user.id]);
  await assert.rejects(placeOrder(h.pool,h.req,h.body),/Insufficient balance/);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM stock_keys WHERE sale_id IS NULL')).rows[0].count),2);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM purchase_orders')).rows[0].count),0);
});
// Owner's rule (2026-12-20): only the supplier's own "out of stock" or "insufficient balance" refunds by itself; anything else waits.
test('the supplier answering out of stock or insufficient balance refunds the buyer at once, exactly once; any other answer and no answer stay pending',{skip:!REAL},async()=>{
  const h=await setup();
  const refuse=(message,status=409)=>async()=>({ok:false,status,json:async()=>({ok:false,error:{message}})});
  const stock=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'auto-stock'},refuse('Out of stock'));
  assert.equal(stock.status,'refunded');assert.equal(stock.key,'');assert.match(stock.message,/Out of stock\. The amount was returned/);
  assert.equal(await h.balance(),1000);
  // The same order asked again: no second refund, no new supplier call.
  let again=0;
  const repeat=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'auto-stock'},async()=>{again++;return response({keys:['NEVER']});});
  assert.equal(repeat.status,'refunded');assert.equal(again,0);assert.equal(await h.balance(),1000);
  const low=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'auto-funds'},refuse('Insufficient balance',402));
  assert.equal(low.status,'refunded');assert.equal(await h.balance(),1000);
  const rows=(await h.pool.query('SELECT upstream_state,review_note FROM purchase_orders ORDER BY created_at')).rows;
  assert.deepEqual(rows.map(r=>r.upstream_state),['no_stock','no_funds']);
  // What a seller may read never names the supplier.
  for(const r of rows) assert.doesNotMatch(r.review_note,/supplier|parent|banti/i);
  assert.deepEqual((await h.pool.query("SELECT delta_cents,note FROM balance_transactions WHERE note LIKE 'Automatic order refund%'")).rows.map(r=>Number(r.delta_cents)),[250,250]);
  assert.equal(Number((await h.pool.query('SELECT count(*) AS n FROM key_sales')).rows[0].n),0);
  // Every other answer keeps the money held for a person: another refusal, a server error that says out of stock, an unreadable reply, no answer.
  for(const [i,fetcher] of [refuse('Invalid product'),refuse('Out of stock',500),async()=>({ok:true,status:200,json:async()=>{throw new Error('Bad JSON');}}),async()=>{throw new Error('timeout');}].entries()) {
    const result=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:`held-${i}`},fetcher);
    assert.equal(result.status,'pending',`case ${i}`);
  }
  assert.equal(await h.balance(),0);
});

test('the supplier answering "Key service is temporarily unavailable" refunds the buyer at once, whatever its HTTP status; the exact answer is kept for the admin only',{skip:!REAL},async()=>{
  const {pendingReason}=await import('../src/orders.js');
  const h=await setup();
  const DOWN='Key service is temporarily unavailable. Please try again in a few minutes.';
  const refuse=(message,status)=>async()=>({ok:false,status,json:async()=>({ok:false,error:{message}})});
  for(const [i,status] of [503,400].entries()) {
    const done=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:`down-${i}`},refuse(DOWN,status));
    assert.equal(done.status,'refunded',`HTTP ${status}`);assert.equal(done.key,'');
    // The buyer's own message stays the usual one.
    assert.equal(done.message,'This order was not delivered. The amount was returned to your balance.');assert.ok(!JSON.stringify(done).includes('Key service'));
  }
  assert.equal(await h.balance(),1000);
  let rows=(await h.pool.query('SELECT upstream_state,supplier_message FROM purchase_orders ORDER BY created_at')).rows;
  assert.deepEqual(rows,[{upstream_state:'unavailable',supplier_message:DOWN},{upstream_state:'unavailable',supplier_message:DOWN}]);
  assert.equal(Number((await h.pool.query("SELECT count(*) AS n FROM balance_transactions WHERE note LIKE 'Automatic order refund%'")).rows[0].n),2);
  // Another refusal still waits for a person; the admin reads the supplier's exact words in the waiting reason, the buyer does not.
  const held=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'held-token'},refuse('Invalid token',401));
  assert.equal(held.status,'pending');assert.equal(held.message,'Order pending admin review. Do not place a new order or expect an automatic refund.');
  const row=(await h.pool.query("SELECT * FROM purchase_orders WHERE idempotency_key='held-token'")).rows[0];
  assert.equal(row.supplier_message,'Invalid token');assert.match(pendingReason(row),/What came back: HTTP 401 after \d+\.\ds: \{"ok":false,"error":\{"message":"Invalid token"\}\} · Check the supplier account/);
  // Insufficient balance is refunded as before and its words are never kept.
  await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'low'},refuse('Insufficient balance',402));
  assert.equal((await h.pool.query("SELECT supplier_message FROM purchase_orders WHERE idempotency_key='low'")).rows[0].supplier_message,'');
  assert.equal(await h.balance(),750);
});

test('the main admin is shown what really came back from the supplier for an order that got no key',{skip:!REAL},async()=>{
  const {pendingReason}=await import('../src/orders.js');
  const h=await setup();
  const text=(status,body)=>async()=>({ok:status<400,status,text:async()=>body});
  await h.pool.query('UPDATE users SET balance_cents=5000 WHERE id=$1',[h.req.user.id]);
  const cases=[
    ['json',text(400,'{"ok":false,"error":"Product 62 is disabled"}'),/^HTTP 400 after \d+\.\ds: \{"ok":false,"error":"Product 62 is disabled"\}$/],
    ['html',text(502,'<html>\n  <body>Bad Gateway</body></html>'),/^HTTP 502 after \d+\.\ds, not JSON: <html> <body>Bad Gateway<\/body><\/html>$/],
    ['nokey',text(200,'{"ok":true,"data":{"licenses":["K"]}}'),/^Answered OK, but no key was in it: \{"licenses":\["K"\]\}$/],
    ['slow',async()=>{throw Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});},/^No reply: timed out after \d+\.\ds$/],
    ['down',async()=>{throw Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});},/^No reply: connection failed after \d+\.\ds \(ECONNRESET\)$/],
  ];
  for(const [key,fetcher,want] of cases) {
    const result=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:key},fetcher);
    assert.equal(result.status,'pending',key);
    // The buyer never reads it.
    assert.ok(!/HTTP|Bad Gateway|ECONNRESET|licenses|disabled/.test(JSON.stringify(result)),key);
    const row=(await h.pool.query('SELECT * FROM purchase_orders WHERE idempotency_key=$1',[key])).rows[0];
    assert.match(row.supplier_reply,want,key);
    assert.ok(pendingReason(row).includes(row.supplier_reply),key);assert.doesNotMatch(pendingReason(row),/no clear reply within 60s/,key);
  }
  // This shop's own supplier token never lands in the kept answer, even when the supplier echoes it.
  const {tidyReply}=await import('../src/supplier-reply.js');
  assert.equal(tidyReply('HTTP 401: {"error":"Bad token  sk-live-123456"}',['sk-live-123456']),'HTTP 401: {"error":"Bad token ***"}');
});

// Owner's rule (2026-12-29): "Your stock" on a supplier product. The admin's own keys are sold first, oldest first, with no call to the
// supplier; only when none is left is the key ordered from the supplier's API.
test('a supplier product with keys in Your stock sells those first without asking the supplier, then orders from the API when none is left',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;
  const plan=h.product.plans[0].id;
  await h.pool.query('UPDATE product_plans SET cost_cents=100 WHERE id=$1',[plan]);
  // The product still holds two older keys (KEY-1, KEY-2) from before it was linked to the supplier: they are not Your stock and are never sold.
  const listed=async()=>(await h.agent.get(`/api/admin/stock?planId=${plan}`).expect(200)).body;
  assert.equal((await listed()).total,0);
  await write(h.agent,'post','/api/admin/stock',{planId:plan,keys:['LOCAL-FIRST','LOCAL-SECOND']}).expect(201);
  assert.deepEqual((await listed()).data.map(k=>k.key_text),['LOCAL-FIRST','LOCAL-SECOND']);
  assert.equal(Number((await h.agent.get(`/api/admin/products/${h.product.id}`).expect(200)).body.plans[0].stock),2);
  const fetcher=async()=>{calls++;return response({keys:['API-KEY']});};
  const first=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'local-1'},fetcher);
  assert.equal(first.status,'completed');assert.equal(first.key,'LOCAL-FIRST');
  // The same order asked again gives the same key and takes neither a second key nor a second payment.
  const again=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'local-1'},fetcher);
  assert.equal(again.order_id,first.order_id);assert.equal(again.key,'LOCAL-FIRST');assert.equal(await h.balance(),750);
  const second=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'local-2'},fetcher);
  assert.equal(second.key,'LOCAL-SECOND');assert.equal(calls,0);assert.equal(await h.balance(),500);
  assert.equal((await listed()).total,0);
  assert.equal((await h.pool.query('SELECT upstream_product_id FROM purchase_orders WHERE id=$1',[first.order_id])).rows[0].upstream_product_id,'');
  // Your stock is empty: the next order goes to the supplier's API.
  const third=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'local-3'},fetcher);
  assert.equal(third.status,'completed');assert.equal(third.key,'API-KEY');assert.equal(calls,1);assert.equal(await h.balance(),250);
  assert.equal(Number((await h.pool.query('SELECT count(*) FROM key_sales')).rows[0].count),3);
  // The profit figure: the admin's own keys cost nothing at the supplier, the ordered one costs what the supplier charged.
  assert.deepEqual((await h.pool.query('SELECT cost_cents FROM key_sales ORDER BY created_at')).rows.map(r=>Number(r.cost_cents)),[0,0,100]);
  // The two older keys were never given to anyone.
  assert.equal(Number((await h.pool.query("SELECT count(*) FROM stock_keys WHERE key_text IN ('KEY-1','KEY-2') AND sale_id IS NULL")).rows[0].count),2);
  // Typed again by the admin, an older key becomes Your stock and is sold next.
  assert.equal((await write(h.agent,'post','/api/admin/stock',{planId:plan,keys:['KEY-2']}).expect(201)).body.added,1);
  const fourth=await placeOrder(h.pool,{user:{id:(await createUser(h.agent,'local_buyer_two',{startingBalance:'10'})).id},portal:true},{...h.body,idempotency_key:'local-4'},fetcher);
  assert.equal(fourth.key,'KEY-2');assert.equal(calls,1);
});
test('Your stock on a supplier product: two buyers never get the same key, a key is sold while the supplier is not connected, and a Guild ID plan never uses it',{skip:!REAL},async()=>{
  const h=await setup();let calls=0;
  const plan=h.product.plans[0].id;
  await write(h.agent,'post','/api/admin/stock',{planId:plan,keys:['ONLY-LOCAL']}).expect(201);
  const other=await createUser(h.agent,'local_other',{startingBalance:'10'});
  const fetcher=async()=>{calls++;return response({keys:['API-KEY']});};
  const results=await Promise.all([placeOrder(h.pool,h.req,{...h.body,idempotency_key:'race-1'},fetcher),placeOrder(h.pool,{user:{id:other.id},portal:true},{...h.body,idempotency_key:'race-2'},fetcher)]);
  assert.deepEqual(results.map(r=>r.key).sort(),['API-KEY','ONLY-LOCAL']);assert.equal(calls,1);
  // The supplier is not connected: a key in Your stock is still sold; with none left the order is refused before any charge.
  await write(h.agent,'post','/api/admin/stock',{planId:plan,keys:['OFFLINE-KEY']}).expect(201);
  await h.pool.query("UPDATE product_plans SET source_plan_id='' WHERE id=$1",[plan]);
  const offline=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'offline-1'},fetcher);
  assert.equal(offline.key,'OFFLINE-KEY');assert.equal(calls,1);
  const before=await h.balance();
  await assert.rejects(placeOrder(h.pool,h.req,{...h.body,idempotency_key:'offline-2'},fetcher),/temporarily unavailable/);
  assert.equal(await h.balance(),before);
  // A plan that takes a Guild ID delivers no key: keys saved on it are left alone and the launch goes to the supplier.
  await h.pool.query("UPDATE product_plans SET source_plan_id='62',needs_guild_id=true WHERE id=$1",[plan]);
  await write(h.agent,'post','/api/admin/stock',{planId:plan,keys:['NEVER-USED']}).expect(400);
  await h.pool.query("INSERT INTO stock_keys(id,plan_id,key_text,your_stock) VALUES (gen_random_uuid(),$1,'NEVER-USED',true)",[plan]);
  const launch=await placeOrder(h.pool,h.req,{...h.body,idempotency_key:'guild-1',guild_id:'123456789'},async()=>{calls++;return response({launch:{id:5,state:'queued'}});});
  assert.equal(launch.status,'pending');assert.equal(calls,2);
  assert.equal(Number((await h.pool.query("SELECT count(*) FROM stock_keys WHERE key_text='NEVER-USED' AND sale_id IS NULL")).rows[0].count),1);
});
