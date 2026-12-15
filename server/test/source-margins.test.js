import test from 'node:test';
import assert from 'node:assert/strict';
import { durationGroup, groupDurations, marginFor, durationMarginsSchema } from '../src/source-margins.js';
import { syncCatalog } from '../src/upstream.js';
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
