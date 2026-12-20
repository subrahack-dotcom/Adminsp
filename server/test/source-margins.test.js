import test from 'node:test';
import assert from 'node:assert/strict';
import { durationGroup, groupDurations, marginFor, durationMarginsSchema, neatDuration } from '../src/source-margins.js';
import { syncCatalog, tierPrices } from '../src/upstream.js';
import { priceFor } from '../src/validation.js';
import { harness, REAL, closeAll, write, createProduct } from './helper.js';
test.after(closeAll);
test('duration list combines hour/day plans, merges variants and sorts elapsed time', () => {
  const groups = groupDurations(['3 Days','2 hours','1 Hour','1 day','3 hours','2 Days','1 hr','24 hours'].map(label=>({label})));
  assert.deepEqual(groups.map(g=>g.label),['1 Hour','2 Hours','3 Hours','1 Day','2 Days','3 Days']);
  assert.equal(groups[0].count,2); assert.equal(groups[3].count,2);
  assert.notEqual(durationGroup('Lifetime').key,durationGroup('Trial').key);
});
test('individual margin replaces duration margin; duration replaces default',()=>{
  const cfg={pct:5,fixed:1,durationMargins:{'minutes:60':{pct:10,fixed:2}},planMargins:{one:{pct:20,fixed:3}}};
  assert.deepEqual(marginFor(cfg,'1 hour','one'),{pct:20,fixed:3});
  assert.deepEqual(marginFor(cfg,'1 hr','two'),{pct:10,fixed:2});
  assert.deepEqual(marginFor(cfg,'2 Days','two'),{pct:5,fixed:1});
  cfg.planMargins.one={pct:0,fixed:0}; assert.deepEqual(marginFor(cfg,'1 hour','one'),{pct:0,fixed:0});
});
test('margin input rejects negative, nonnumeric and excessive values',()=>{
  for(const margin of [{pct:-1,fixed:0},{pct:0,fixed:-1},{pct:1001,fixed:0},{pct:0,fixed:1000001},{pct:'10',fixed:0}]) assert.equal(durationMarginsSchema.safeParse({'minutes:60':margin}).success,false);
});
test('sync computes price from USD cost with duration or individual margins',async()=>{
  const statements=[];
  const db={query:async(sql,values)=>{statements.push({sql,values});return {rows:sql.startsWith('SELECT id FROM products')?[{id:'product'}]:sql.startsWith('SELECT pl.id')?[{id:'plan'}]:[]};}};
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products:[{product_id:62,product_name:'Test',duration:'1 hr',price_usd:2}]}})});
  const cfg={url:'https://provider.test',token:'test',pct:99,fixed:99,durationMargins:{'minutes:60':{pct:10,fixed:0.5}}};
  await syncCatalog(db,cfg,fetcher);
  assert.equal(statements.find(s=>s.sql.startsWith('UPDATE product_plans')).values[3],270);
  statements.length=0;await syncCatalog(db,{...cfg,planMargins:{plan:{pct:0,fixed:0.2}}},fetcher);
  assert.equal(statements.find(s=>s.sql.startsWith('UPDATE product_plans')).values[3],220);
});
test('saved margins persist, apply only to upstream plans and survive re-sync', {skip:!REAL}, async()=>{
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products:[{product_id:62,product_name:'API Test',duration:'1 Hour',price_usd:2}]}})});
  const {agent,pool}=await harness({fetcher});
  const stock=await createProduct(agent);
  await write(agent,'put','/api/admin/sources/upstream',{url:'https://provider.test',token:'test',markupPct:5,markupFixed:1,durationMargins:{'minutes:60':{pct:10,fixed:0.5}}}).expect(200);
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  const overview=(await agent.get('/api/admin/sources/upstream').expect(200)).body;
  assert.equal(overview.durations[0].label,'1 Hour');assert.equal(overview.token,undefined);
  const plan=(await agent.get('/api/admin/sources/upstream/plans').expect(200)).body.data[0];assert.equal(Number(plan.price_cents),270);
  await write(agent,'put',`/api/admin/sources/upstream/plans/${plan.id}/margin`,{margin:{pct:0,fixed:0.2}}).expect(200);
  await write(agent,'post','/api/admin/sources/upstream/apply-margins',{}).expect(200);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans WHERE id=$1',[plan.id])).rows[0].price_cents),220);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans WHERE id=$1',[stock.plans[0].id])).rows[0].price_cents),500);
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans WHERE id=$1',[plan.id])).rows[0].price_cents),220);
  await write(agent,'put',`/api/admin/sources/upstream/plans/${plan.id}/margin`,{margin:null}).expect(200);
  await write(agent,'post','/api/admin/sources/upstream/apply-margins',{}).expect(200);
  assert.equal(Number((await pool.query('SELECT price_cents FROM product_plans WHERE id=$1',[plan.id])).rows[0].price_cents),270);
  await write(agent,'put',`/api/admin/sources/upstream/plans/${stock.plans[0].id}/margin`,{margin:{pct:10,fixed:1}}).expect(404);
});

test('the admin loads only the chosen parent products; the rest stay as they are', {skip:!REAL}, async()=>{
  let price=2;
  const item=(id,name,duration)=>({product_id:id,product_name:name,duration,price_usd:price});
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products:[item(1,'Alpha','1 Day'),item(2,'Alpha','7 Days'),item(3,'Beta','1 Day'),item(4,'Gamma','1 Day')]}})});
  const {agent,pool}=await harness({fetcher});
  await write(agent,'put','/api/admin/sources/upstream',{url:'https://provider.test',token:'test',markupPct:0,markupFixed:0}).expect(200);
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
  await syncCatalog(pool,{url:'https://provider.test',token:'test',pct:0,fixed:0},fetcher,{knownOnly:true});
  assert.deepEqual(await names(),['Alpha','Beta']);assert.equal(await cost('Alpha'),500);
  // No names = load everything, as before.
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  assert.deepEqual(await names(),['Alpha','Beta','Gamma']);
});

test('a margin prices user, reseller and pro reseller separately; an individual margin shuts the default out', () => {
  const cfg = { pct: 50, fixed: 0, tiers: { reseller: { pct: 30, fixed: 0 }, pro: { pct: 10, fixed: 0 } }, planMargins: { one: { pct: 100, fixed: 0, reseller: { pct: 80, fixed: 0 }, pro: { pct: 60, fixed: 0 } } } };
  assert.deepEqual(tierPrices(200, marginFor(cfg, '1 Day', 'two')), { price: 300, reseller: 260, pro: 220 });
  assert.deepEqual(tierPrices(200, marginFor(cfg, '1 Day', 'one')), { price: 400, reseller: 360, pro: 320 });
  // A margin saved before tiers existed leaves the reseller and pro prices alone.
  assert.deepEqual(tierPrices(200, { pct: 50, fixed: 0 }), { price: 300, reseller: null, pro: null });
});
test('re-sync keeps every margin and brings the new cost; individual margins can be removed together; products delete in bulk', { skip: !REAL }, async () => {
  let cost = 2;
  const item = (id, name) => ({ product_id: id, product_name: name, duration: '1 Day', price_usd: cost });
  const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { products: [item(1, 'Alpha'), item(2, 'Beta'), item(3, 'Gamma')] } }) });
  const { agent, pool } = await harness({ fetcher });
  const stock = await createProduct(agent);
  await write(agent, 'put', '/api/admin/sources/upstream', { url: 'https://provider.test', token: 'test', markupPct: 50, markupFixed: 0, markupTiers: { reseller: { pct: 30, fixed: 0 }, pro: { pct: 10, fixed: 0 } } }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', {}).expect(200);
  const prices = async () => Object.fromEntries((await pool.query("SELECT pr.name,pl.price_cents,pl.reseller_price_cents,pl.pro_price_cents FROM product_plans pl JOIN products pr ON pr.id=pl.product_id WHERE pr.source='upstream'")).rows
    .map(r => [r.name, [Number(r.price_cents), Number(r.reseller_price_cents), Number(r.pro_price_cents)]]));
  assert.deepEqual(await prices(), { Alpha: [300, 260, 220], Beta: [300, 260, 220], Gamma: [300, 260, 220] });
  const list = (await agent.get('/api/admin/sources/upstream/plans').expect(200)).body.data;
  const id = name => list.find(p => p.product_name === name).id;
  const own = { pct: 100, fixed: 0, reseller: { pct: 80, fixed: 0 }, pro: { pct: 60, fixed: 0 } };
  for (const name of ['Alpha', 'Beta']) await write(agent, 'put', `/api/admin/sources/upstream/plans/${id(name)}/margin`, { margin: own }).expect(200);
  // The default changes and the parent's cost doubles: individual plans keep their own margin, the rest follow the new default.
  cost = 4;
  await write(agent, 'put', '/api/admin/sources/upstream', { markupPct: 25, markupFixed: 0, markupTiers: { reseller: { pct: 20, fixed: 0 }, pro: { pct: 5, fixed: 0 } } }).expect(200);
  await write(agent, 'post', '/api/admin/sources/upstream/sync', {}).expect(200);
  assert.deepEqual(await prices(), { Alpha: [800, 720, 640], Beta: [800, 720, 640], Gamma: [500, 480, 420] });
  const info = (await agent.get('/api/admin/sources/upstream').expect(200)).body;
  assert.deepEqual([info.markupPct, info.markupTiers.reseller.pct, info.markupTiers.pro.pct, info.individualMargins], [25, 20, 5, 2]);
  assert.equal((await agent.get('/api/admin/sources/upstream/plans?only=individual').expect(200)).body.total, 2);
  // Remove one chosen individual margin: only that plan goes back under the default.
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/upstream/plan-margins/clear', { ids: [id('Alpha')] }).expect(200)).body, { cleared: 1 });
  assert.deepEqual(await prices(), { Alpha: [500, 480, 420], Beta: [800, 720, 640], Gamma: [500, 480, 420] });
  // Remove all of them.
  assert.deepEqual((await write(agent, 'post', '/api/admin/sources/upstream/plan-margins/clear', {}).expect(200)).body, { cleared: 1 });
  assert.deepEqual(await prices(), { Alpha: [500, 480, 420], Beta: [500, 480, 420], Gamma: [500, 480, 420] });
  // Bulk delete: ticked products, then everything matching a search; a deleted plan's individual margin goes with it.
  await write(agent, 'put', `/api/admin/sources/upstream/plans/${id('Gamma')}/margin`, { margin: own }).expect(200);
  const products = (await agent.get('/api/admin/products').expect(200)).body.data;
  const pid = name => products.find(p => p.name === name).id;
  await write(agent, 'post', '/api/admin/products/bulk-delete', {}).expect(400);
  assert.deepEqual((await write(agent, 'post', '/api/admin/products/bulk-delete', { ids: [pid('Gamma'), pid('Alpha')] }).expect(200)).body, { deleted: 2 });
  assert.equal((await agent.get('/api/admin/sources/upstream').expect(200)).body.individualMargins, 0);
  assert.deepEqual((await pool.query("SELECT value FROM settings WHERE key='upstream_plan_margins'")).rows.map(r => (typeof r.value === 'string' ? JSON.parse(r.value) : r.value).v), [{}]);
  assert.deepEqual((await write(agent, 'post', '/api/admin/products/bulk-delete', { all: true, q: 'bet' }).expect(200)).body, { deleted: 1 });
  assert.deepEqual((await agent.get('/api/admin/products').expect(200)).body.data.map(p => p.id), [stock.id]);
});
test('a pro reseller buys at the pro price, a reseller at the reseller price, a user at the normal price', () => {
  const plan = { price_cents: '1000', reseller_price_cents: '800', pro_price_cents: '700' };
  assert.deepEqual(['user', 'reseller', 'pro'].map(tier => priceFor({ tier }, plan, null)), [1000, 800, 700]);
  assert.equal(priceFor({ tier: 'pro' }, { ...plan, pro_price_cents: null }, null), 800);
  assert.equal(priceFor({ tier: 'pro' }, { price_cents: 1000, reseller_price_cents: null, pro_price_cents: null }, null), 1000);
  assert.equal(priceFor({ tier: 'pro' }, plan, 650), 650);
});

test('a supplier duration is shown in a tidy spelling and stays in the same margin group',()=>{
  for(const [raw,neat] of [['1 DaYs','1 Day'],['7 DaYs','7 Days'],['30days','30 Days'],['1 HOURS','1 Hour'],['2 hrs','2 Hours'],['LiFeTime','Lifetime'],['1 MoNth','1 Month'],['VIP','VIP'],['7 Days','7 Days']]){
    assert.equal(neatDuration(raw),neat);
    assert.equal(durationGroup(neat).key,durationGroup(raw).key);
  }
});

test('a Load from the parent shop saves "DaYs" as "Days" by itself', {skip:!REAL}, async()=>{
  const products=[{product_id:1,product_name:'Parent Key',duration:'1 DaYs',price_usd:2},{product_id:2,product_name:'Parent Key',duration:'30 DaYs',price_usd:9}];
  const fetcher=async()=>({ok:true,status:200,json:async()=>({ok:true,data:{products}})});
  const {agent,pool}=await harness({fetcher});
  await write(agent,'put','/api/admin/sources/upstream',{url:'https://provider.test',token:'test',markupPct:0,markupFixed:0}).expect(200);
  assert.ok(!JSON.stringify((await agent.get('/api/admin/sources/upstream/catalog').expect(200)).body).includes('DaYs'));
  await write(agent,'post','/api/admin/sources/upstream/sync',{}).expect(200);
  const labels=(await pool.query("SELECT pl.label FROM product_plans pl JOIN products p ON p.id=pl.product_id WHERE p.source='upstream' ORDER BY pl.cost_cents")).rows.map(r=>r.label);
  assert.deepEqual(labels,['1 Day','30 Days']);
});
