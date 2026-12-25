// Loading products from the suppliers and what is kept around it. The margins themselves: margins.test.js.
import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import { neatDuration } from '../src/durations.js';
import { relinkPresetPrices } from '../src/preset-share.js';
import { syncCatalog } from '../src/upstream.js';
import { priceFor } from '../src/validation.js';
import { closeAll, createProduct, harness, margins, REAL, write } from './helper.js';

after(closeAll);
const test = (name, fn) => nodeTest(name, { skip: !REAL && 'set TEST_DATABASE_URL to a disposable PostgreSQL database' }, fn);

test('Products can be listed and bulk-deleted by key source', async () => {
  const { agent, pool } = await harness();
  await createProduct(agent, { name: 'Own One', keys: [] });
  const parent = await createProduct(agent, { name: 'Parent One', keys: [] });
  const banti = await createProduct(agent, { name: 'Banti One', keys: [] });
  await pool.query("UPDATE products SET source='upstream' WHERE id=$1", [parent.id]);
  await pool.query("UPDATE products SET source='bantibhaiya' WHERE id=$1", [banti.id]);
  const names = async source => (await agent.get('/api/admin/products').query(source ? { source } : {}).expect(200)).body.data.map(p => p.name).sort();
  assert.deepEqual(await names('upstream'), ['Parent One']);
  assert.deepEqual(await names('bantibhaiya'), ['Banti One']);
  assert.deepEqual(await names('stock'), ['Own One']);
  assert.equal((await names()).length, 3);
  await agent.get('/api/admin/products').query({ source: 'nowhere' }).expect(400);
  // "Select all" with a filter deletes only that source.
  assert.equal((await write(agent, 'post', '/api/admin/products/bulk-delete', { all: true, source: 'bantibhaiya' }).expect(200)).body.deleted, 1);
  assert.deepEqual(await names(), ['Own One', 'Parent One']);
});

test('a seller preset keeps a price whose plan was deleted and finds the plan again by name', async () => {
  const { agent, pool } = await harness();
  const product = await createProduct(agent, { name: 'Delta', price: '5.00', keys: [] });
  const presetId = '11111111-1111-4111-8111-111111111111';
  const user = (await write(agent, 'post', '/api/admin/users', { username: 'seller_one', password: 'seller-pass' }).expect(201)).body;
  await pool.query('INSERT INTO sub_price_presets(id,user_id,name) VALUES ($1,$2,$3)', [presetId, user.id, 'Sub VIP']);
  await pool.query('INSERT INTO sub_price_preset_prices(preset_id,plan_id,price_cents,product_name,plan_label) VALUES ($1,$2,700,$3,$4)', [presetId, product.plans[0].id, 'Delta', '1 Day']);
  await agent.delete(`/api/admin/products/${product.id}`).set('Origin', 'https://admin.example.test').expect(204);
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM sub_price_preset_prices WHERE preset_id=$1', [presetId])).rows[0].n), 1);
  const again = await createProduct(agent, { name: 'Delta', price: '6.00', keys: [] });
  await relinkPresetPrices(pool, 'sub_price_preset_prices');
  assert.equal((await pool.query('SELECT plan_id FROM sub_price_preset_prices WHERE preset_id=$1', [presetId])).rows[0].plan_id, again.plans[0].id);
});

test('the Load pop-up list carries each plan\'s original cost', async () => {
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [{ product_id: '7', product_name: 'Omega', duration: '7 days', price_usd: 2.5 }] } }) });
  const { agent } = await harness({ fetcher });
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.example/api/v1', token: 'test-provider-key' }).expect(200);
  const body = (await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body;
  assert.equal(body.prices.Omega[0].cost, 250);
});

test('the admin loads only the chosen parent products; the rest stay as they are', async()=>{
  let price=2;
  const item=(id,name,duration)=>({product_id:id,product_name:name,duration,price_usd:price});
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products:[item(1,'Alpha','1 Day'),item(2,'Alpha','7 Days'),item(3,'Beta','1 Day'),item(4,'Gamma','1 Day')]}})});
  const {agent,pool}=await harness({fetcher});
  await write(agent,'put','/api/admin/sources/upstream',{url:'https://provider.test',token:'test'}).expect(200);
  await margins(agent);
  const names=async()=>(await pool.query("SELECT name FROM products WHERE source='upstream' ORDER BY name")).rows.map(r=>r.name);
  const cost=async name=>Number((await pool.query("SELECT pl.cost_cents FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name=$1 ORDER BY pl.cost_cents LIMIT 1",[name])).rows[0].cost_cents);
  // The pop-up list: one line per product, nothing saved by reading it.
  let list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual(list.map(p=>[p.name,p.plans,p.loaded]),[['Alpha',2,false],['Beta',1,false],['Gamma',1,false]]);
  assert.deepEqual(await names(),[]);
  await write(agent,'post','/api/admin/sources/upstream/sync',{names:[]}).expect(400);
  await write(agent,'post','/api/admin/sources/upstream/sync',{names:['Not there']}).expect(404);
  const out=(await write(agent,'post','/api/admin/sources/upstream/sync',{names:['Alpha']}).expect(200)).body;
  assert.equal(out.created,2);assert.equal(out.total,2);
  assert.deepEqual(await names(),['Alpha']);
  list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual(list.map(p=>p.loaded),[true,false,false]);
  // The parent changes its prices: loading Beta alone must not touch Alpha.
  price=5;
  await write(agent,'post','/api/admin/sources/upstream/sync',{names:['Beta']}).expect(200);
  assert.deepEqual(await names(),['Alpha','Beta']);
  assert.equal(await cost('Alpha'),200);assert.equal(await cost('Beta'),500);
  // The pop-up shows that Alpha costs more at the parent now; Beta was just loaded, so it has no difference.
  list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual(list.map(p=>[p.name,p.up,p.down]),[['Alpha',2,0],['Beta',0,0],['Gamma',0,0]]);
  assert.deepEqual(list[0].changes,[{label:'1 Day',from:200,to:500,what:'original'},{label:'7 Days',from:200,to:500,what:'original'}]);
  // Owner's rule: only the parent's original is compared. A price the admin typed by hand, above or below, shows no change.
  const beta=(await pool.query("SELECT pl.id FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.name='Beta'")).rows[0].id;
  await pool.query('UPDATE product_plans SET price_cents=900 WHERE id=$1',[beta]);
  list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual([list[1].up,list[1].down,list[1].changes],[0,0,[]]);
  await pool.query('UPDATE product_plans SET price_cents=300 WHERE id=$1',[beta]);
  list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual([list[1].up,list[1].down,list[1].changes],[0,0,[]]);
  // With that hand-typed price still on, the parent lowers its original: that is what gets reported.
  price=4;
  list=(await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products;
  assert.deepEqual([list[1].up,list[1].down,list[1].changes[0].from,list[1].changes[0].to,list[1].changes[0].what],[0,1,500,400,'original']);
  price=5;
  await pool.query('UPDATE product_plans SET price_cents=500 WHERE id=$1',[beta]);
  // An automatic refresh updates what is loaded and never adds Gamma.
  await syncCatalog(pool,{url:'https://provider.test',token:'test'},fetcher,{mode:'known'});
  assert.deepEqual(await names(),['Alpha','Beta']);assert.equal(await cost('Alpha'),500);
  // No names = load everything, as before.
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  assert.deepEqual(await names(),['Alpha','Beta','Gamma']);
});

test('a pro reseller buys at the pro price, a reseller at the reseller price, a user at the normal price', () => {
  const plan = { price_cents: '1000', reseller_price_cents: '800', pro_price_cents: '700' };
  assert.deepEqual(['user', 'reseller', 'pro'].map(tier => priceFor({ tier }, plan, null)), [1000, 800, 700]);
  assert.equal(priceFor({ tier: 'pro' }, { ...plan, pro_price_cents: null }, null), 800);
  assert.equal(priceFor({ tier: 'pro' }, { price_cents: 1000, reseller_price_cents: null, pro_price_cents: null }, null), 1000);
  assert.equal(priceFor({ tier: 'pro' }, plan, 650), 650);
});

test('a supplier duration is shown in a tidy spelling',()=>{
  for(const [raw,neat] of [['1 DaYs','1 Day'],['7 DaYs','7 Days'],['30days','30 Days'],['1 HOURS','1 Hour'],['2 hrs','2 Hours'],['LiFeTime','Lifetime'],['1 MoNth','1 Month'],['VIP','VIP'],['7 Days','7 Days']]) assert.equal(neatDuration(raw),neat);
});

test('a Load from the parent shop saves "DaYs" as "Days" by itself', async()=>{
  const products=[{product_id:1,product_name:'Parent Key',duration:'1 DaYs',price_usd:2},{product_id:2,product_name:'Parent Key',duration:'30 DaYs',price_usd:9}];
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products}})});
  const {agent,pool}=await harness({fetcher});
  await write(agent,'put','/api/admin/sources/upstream',{url:'https://provider.test',token:'test'}).expect(200);
  assert.ok(!JSON.stringify((await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body).includes('DaYs'));
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  const labels=(await pool.query("SELECT pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source='upstream' ORDER BY pl.cost_cents")).rows.map(r=>r.label);
  assert.deepEqual(labels,['1 Day','30 Days']);
});
