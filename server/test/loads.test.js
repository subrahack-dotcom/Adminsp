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

// Owner's report (2027-01-02): "a product loads, but its plans do not".
const parent = async products => {
  const state = { products };
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: state.products } }) });
  const h = await harness({ fetcher });
  await write(h.agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.test', token: 'test' }).expect(200);
  const shop = async () => (await h.pool.query(`SELECT p.id,p.name,p.active,p.gone_at IS NOT NULL AS gone,p.margins,
    (SELECT coalesce(array_agg(pl.id ORDER BY pl.source_plan_id), '{}') FROM product_plans pl WHERE pl.product_id=p.id) AS plans FROM products p WHERE p.source='upstream' ORDER BY p.name`)).rows;
  const load = async names => (await write(h.agent, 'post', '/api/admin/sources/upstream/sync', names ? { names } : {}).expect(200)).body;
  return { ...h, state, fetcher, shop, load };
};
const line = (id, name, duration, usd = 2) => ({ product_id: id, product_name: name, duration, price_usd: usd });

test('a product the supplier renames keeps its id, plans, margins and bot prices; no empty product is made', async () => {
  const t = await parent([line(1, 'Alpha', '1 Day'), line(2, 'Alpha', '7 Days'), line(3, 'Beta', '1 Day')]);
  await margins(t.agent);
  await t.load();
  const [alpha, beta] = await t.shop();
  await t.pool.query(`UPDATE products SET margins='{"user":{"kind":"pct","value":50}}' WHERE id=$1`, [alpha.id]);
  await t.pool.query(`UPDATE product_plans SET margins='{"user":{"kind":"fixed","value":3}}' WHERE id=$1`, [alpha.plans[0]]);
  const prices = async () => (await t.pool.query('SELECT id,price_cents FROM product_plans WHERE product_id=$1 ORDER BY source_plan_id', [alpha.id])).rows.map(r => [r.id, Number(r.price_cents)]);
  await t.load();
  const before = await prices();
  // The supplier renames Alpha and adds a plan to it at the same time.
  t.state.products = [line(9, 'Alpha Pro', '30 Days', 9), line(1, 'Alpha Pro', '1 Day'), line(2, 'Alpha Pro', '7 Days'), line(3, 'Beta', '1 Day')];
  const out = await t.load();
  assert.deepEqual(out.renamed, [{ from: 'Alpha', to: 'Alpha Pro' }]);
  assert.deepEqual([out.created, out.updated, out.hidden, out.fresh], [1, 3, [], []]);
  const now = await t.shop();
  assert.deepEqual(now.map(p => [p.id, p.name, p.active, p.gone, p.plans.length]), [[alpha.id, 'Alpha Pro', true, false, 3], [beta.id, 'Beta', true, false, 1]]);
  assert.deepEqual(now[0].margins, { user: { kind: 'pct', value: 50 } });
  assert.deepEqual((await prices()).slice(0, 2), before);   // same plan ids (every bot's prices hang on them) and the same selling prices
  assert.deepEqual((await t.pool.query('SELECT margins FROM product_plans WHERE id=$1', [alpha.plans[0]])).rows[0].margins, { user: { kind: 'fixed', value: 3 } });
  // The Load pop-up knows the renamed product as loaded.
  assert.deepEqual((await t.agent.get('/api/admin/sources/upstream/catalog').expect(200)).body.products.map(p => [p.name, p.loaded]), [['Alpha Pro', true], ['Beta', true]]);
  // A name the admin typed over the supplier's stays through a rename.
  await t.pool.query("UPDATE products SET name='My Own Name' WHERE id=$1", [beta.id]);
  t.state.products = t.state.products.map(p => (p.product_name === 'Beta' ? { ...p, product_name: 'Beta Two' } : p));
  await syncCatalog(t.pool, { url: 'https://provider.test', token: 'test' }, t.fetcher, { mode: 'auto' });   // the automatic round does it too
  assert.deepEqual((await t.shop()).map(p => [p.id, p.name, p.plans.length]), [[alpha.id, 'Alpha Pro', 3], [beta.id, 'My Own Name', 1]]);
});

test('an empty product a former Load left behind is filled again: its plans come back to one product on sale', async () => {
  const t = await parent([line(1, 'Alpha', '1 Day'), line(2, 'Alpha', '7 Days')]);
  await margins(t.agent);
  await t.load();
  const [old] = await t.shop();
  // What the old Load did on a rename: a new product without plans, and the product that holds the plans hidden as "gone".
  await t.pool.query("INSERT INTO products(id,name,sku,badge,source,source_ref,active,price_cents) VALUES (gen_random_uuid(),'Alpha Pro','up-empty','','upstream','Alpha Pro',true,0)");
  await t.pool.query('UPDATE products SET active=false,gone_at=now() WHERE id=$1', [old.id]);
  t.state.products = [line(1, 'Alpha Pro', '1 Day'), line(2, 'Alpha Pro', '7 Days')];
  assert.deepEqual((await t.shop()).map(p => [p.name, p.plans.length]), [['Alpha', 2], ['Alpha Pro', 0]]);
  const out = await syncCatalog(t.pool, { url: 'https://provider.test', token: 'test' }, t.fetcher, { mode: 'auto' });
  assert.deepEqual([out.renamed, out.back, out.hidden, out.created, out.updated], [[{ from: 'Alpha', to: 'Alpha Pro' }], ['Alpha Pro'], [], 0, 2]);
  assert.deepEqual((await t.shop()).map(p => [p.id, p.name, p.active, p.gone, p.plans]), [[old.id, 'Alpha Pro', true, false, old.plans]]);
  // The supplier moves one plan to another product it still offers: the plan goes with it, id kept, and neither product is empty.
  t.state.products = [line(1, 'Alpha Pro', '1 Day'), line(2, 'Gamma', '7 Days')];
  await t.load();
  const [pro, gamma] = await t.shop();
  assert.deepEqual([pro.plans, gamma.name, gamma.plans], [[old.plans[0]], 'Gamma', [old.plans[1]]]);
});

test('a Load says how many plans it skipped and why', async () => {
  const t = await parent([line(1, 'Alpha', '1 Day'), line(2, 'Alpha', '7 Days', 0), line(3, 'Free Only', '1 Day', 0), { product_id: 4, product_name: '', duration: '1 Day', price_usd: 1 }]);
  await margins(t.agent);
  let out = await t.load();
  assert.deepEqual([out.created, out.skipped, out.skippedWhy], [1, 3, { no_price: 2, incomplete: 1 }]);
  assert.deepEqual(out.skippedPlans.filter(p => p.reason === 'no_price'), [{ name: 'Alpha', label: '7 Days', reason: 'no_price' }, { name: 'Free Only', label: '1 Day', reason: 'no_price' }]);
  assert.deepEqual((await t.shop()).map(p => [p.name, p.plans.length]), [['Alpha', 1]]);   // a product whose every plan has no price is not made at all
  // The supplier prices the plan: the next Load fills it in.
  t.state.products = [line(1, 'Alpha', '1 Day'), line(2, 'Alpha', '7 Days', 5)];
  out = await t.load(['Alpha']);
  assert.deepEqual([out.created, out.updated, out.skipped, out.skippedWhy, out.skippedPlans], [1, 1, 0, {}, []]);
  // No default margin: a new plan of a product on sale cannot be priced, and the Load says so.
  await t.pool.query("DELETE FROM settings WHERE key='margin_default'");
  t.state.products = [...t.state.products, line(5, 'Alpha', '30 Days', 9)];
  out = await t.load(['Alpha']);
  assert.deepEqual([out.created, out.skipped, out.skippedWhy, out.skippedPlans], [0, 1, { no_margin: 1 }, [{ name: 'Alpha', label: '30 Days', reason: 'no_margin' }]]);
});
