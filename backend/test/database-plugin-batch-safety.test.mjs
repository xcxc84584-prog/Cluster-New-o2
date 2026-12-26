import test from 'node:test';
import assert from 'node:assert/strict';
import {createDatabaseDataPlane} from '../src/plugins/database/data-plane.mjs';
import {createAdaptiveController,deriveExecutionPolicy} from '../src/plugins/database/adaptive.mjs';
import {createAdaptiveBatcher} from '../src/plugins/database/scheduler.mjs';

const id=()=>crypto.randomUUID();
const node=id(),tenant=id(),owner=id();
const url=h=>'postgresql://fixture:fake-secret@'+h+'.neon.tech/test';
const env=()=>({O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-data'),DATABASE_URL_3:url('ep-state'),
 DATABASE_PLUGIN_ID_DB01:node,DATABASE_PLUGIN_DATA_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'2000',
 DATABASE_PLUGIN_CLEANUP_RESERVE_MS:'50',DATABASE_PLUGIN_MAX_RETRIES:'2'});
const ctx=(overrides={})=>({tenantId:tenant,epoch:'1',leaseOwner:owner,leaseToken:'1',deadlineAt:Date.now()+1500,...overrides});
const req=(resourceId,overrides={})=>({version:1,requestId:id(),operation:'resource.read',deadlineAt:Date.now()+1500,
 input:{resourceId},...overrides});
const rec=resourceId=>({resourceId,kind:'note',title:'fixture',version:'1',deleted:false});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const makeBatcher=({target=2,windowMs=25,depth=128}={})=>createAdaptiveBatcher({
 controller:{profile:()=>({targetBatchSize:target,targetConcurrency:target,batchWindowMs:windowMs}),policy:()=>({maxQueueDepth:depth})},maxBatchSize:target});
function permitMock({acquire}={}){
 const grants=[],releases=[],retries=[];
 return {grants,releases,retries,async acquirePermit(args){
   grants.push(args);return acquire?await acquire(args,grants.length):{granted:true,permitId:id(),token:'1',units:args.units,leaseUntil:new Date(Date.now()+args.ttlMs).toISOString()};
 },async releasePermit(args){releases.push(args);return {status:args.outcome==='unknown'?'QUARANTINED':'RELEASED'};},
 async consumeRetryBudget(args){retries.push(args);return {allowed:true};}};
}

test('same batch: short caller abort during SQL does not cancel long read or replay ambiguous read; physical calls counted once',async()=>{
 const short=id(),long=id(),samples=[],permits=permitMock(),ctrl=createAdaptiveController({policy:deriveExecutionPolicy(env())});
 const ac=new AbortController();
 let shortStarted,finishLong;
 const started=new Promise(resolve=>shortStarted=resolve),longRead=new Promise(resolve=>finishLong=resolve);
 const calls=[];
 const gw=createDatabaseDataPlane(env(),{controller:ctrl,batcher:makeBatcher(),permitCoordinator:permits,retry:true,
 authorize:async c=>c,telemetrySink:s=>samples.push(s),
 adapter:()=>({read:async(args,signal)=>{
   calls.push({resource:args[3],signal});
   if(args[3]===short){shortStarted();return new Promise(()=>{});}
   await longRead;return rec(long);
 }})});
 const first=gw.execute(req(short),ctx(),{signal:ac.signal});
 const second=gw.execute(req(long),ctx());
 await started;ac.abort();
 const a=await first;
 assert.equal(a.error.code,'DB_PLUGIN_DEADLINE');
 assert.equal(calls.length,2);
 assert.equal(calls.find(c=>c.resource===long).signal.aborted,false);
 finishLong();
 const b=await second;
 assert.equal(b.status,'ok');assert.equal(b.output.resourceId,long);
 assert.equal(permits.grants.length,1);assert.equal(permits.grants[0].units,2);
 assert.equal(permits.releases.length,1);assert.equal(permits.releases[0].outcome,'unknown');
 assert.equal(permits.retries.length,0);
 assert.equal(ctrl.runtime().sqlRoundTrips,2);assert.equal(ctrl.runtime().permitRoundTrips,2);
 assert.equal(ctrl.runtime().totalRequests,2);
 assert.equal(ctrl.runtime().adapterCalls,2);
 assert.equal(ctrl.runtime().confirmedSqlRoundTrips,1);assert.equal(ctrl.runtime().unknownSqlRoundTrips,1);
 assert.equal(ctrl.runtime().observedQuarantinedPermitUnits,2);
 assert.equal(ctrl.runtime().quarantinedInflightScope,'local-unknown-operations-not-authority');
 const phys=samples.filter(s=>s.kind==='batch'),logical=samples.filter(s=>s.kind==='item');
 assert.equal(phys.length,1);assert.equal(phys[0].batchSqlRoundTrips,2);assert.equal(phys[0].batchPermitRoundTrips,2);
 assert.equal(logical.length,2);assert(logical.every(s=>s.physicalAccounted));
 const series=ctrl.metricsSeries({metric:'roundTrips',from:0,to:Date.now()+10});
 assert.equal(series.points.reduce((n,p)=>n+p.value,0),4);
});

test('batched auth denial/epoch drift/shortened deadline only fails the affected item before SQL',async()=>{
 const good=id(),bad=id(),calls=[],permits=permitMock(),seen=new Map();
 const gw=createDatabaseDataPlane(env(),{batcher:makeBatcher(),permitCoordinator:permits,
 authorize:async(c,op,{input})=>{
   const n=(seen.get(input.resourceId)||0)+1;seen.set(input.resourceId,n);
   if(input.resourceId===bad&&n>1)return {...c,epoch:'2'};
   return c;
 },adapter:()=>({read:async(args)=>{calls.push(args[3]);return rec(args[3]);}})});
 const [a,b]=await Promise.all([gw.execute(req(bad),ctx()),gw.execute(req(good),ctx())]);
 assert.equal(a.error.code,'DB_PLUGIN_DENIED');assert.equal(b.status,'ok');
 assert.deepEqual(calls,[good]);assert.equal(seen.get(bad),2);assert.equal(seen.get(good),2);
 assert.equal(permits.grants.length,1);assert.equal(permits.grants[0].units,2);
 assert.equal(permits.releases[0].outcome,'failed');
});

test('batching cannot mix authority epochs, tenants, or independently authorized gateway instances',async()=>{
 const batcher=makeBatcher({windowMs:5}),permits=permitMock(),calls=[];
 const make=()=>createDatabaseDataPlane(env(),{batcher,permitCoordinator:permits,authorize:async c=>c,
 adapter:()=>({read:async(args)=>{calls.push(args);return rec(args[3]);}})});
 const a=make(),b=make(),x=id(),y=id(),z=id(),w=id(),other=id();
 const results=await Promise.all([
   a.execute(req(x),ctx()),a.execute(req(y),ctx({epoch:'2'})),b.execute(req(z),ctx()),
   a.execute(req(w),ctx({tenantId:other}))
 ]);
 assert(results.every(r=>r.status==='ok'));
 assert.equal(permits.grants.length,4);assert(permits.grants.every(g=>g.units===1));
 assert(calls.some(a=>a[1]===other&&a[3]===w));assert(calls.some(a=>a[2]==='2'&&a[3]===y));
});

test('queue reacquisition uses new permit signal and counts each denied/accepted authority attempt exactly once',async()=>{
 const q=[],permits=permitMock({acquire:(args,n)=>n<3?{granted:false,reason:'POOL_EXHAUSTED',retryAfterMs:1}:
   {granted:true,permitId:id(),token:'1',leaseUntil:new Date(Date.now()+args.ttlMs).toISOString()}});
 const ctrl=createAdaptiveController({policy:deriveExecutionPolicy(env())});
 const gw=createDatabaseDataPlane(env(),{controller:ctrl,permitCoordinator:permits,authorize:async c=>c,
 fairQueue:{async enqueue(args){q.push(args);await wait(2);},releaseNext(){}},
 adapter:()=>({read:async(args)=>rec(args[3])})});
 const r=await gw.execute(req(id()),ctx());
 assert.equal(r.status,'ok');assert.equal(q.length,2);assert.equal(permits.grants.length,3);
 assert.equal(new Set(permits.grants.map(g=>g.signal)).size,3);
 assert.equal(permits.releases.length,1);assert.equal(ctrl.runtime().permitRoundTrips,4);
});

test('execution signal enforces layered budget (not total deadline), read timeout quarantines; missing receipt does not',async()=>{
 const permits=permitMock(),e=env(),ctrl=createAdaptiveController({policy:deriveExecutionPolicy(e)});
 const start=Date.now(),d=start+1000,seen=[];
 const gw=createDatabaseDataPlane(e,{permitCoordinator:permits,controller:ctrl,retry:true,authorize:async c=>c,
 adapter:()=>({read:async(args,signal)=>{seen.push(signal);return new Promise(()=>{});},lookup:async()=>null})});
 const keepAlive=setTimeout(()=>{},1500);
 try{
   const r=await gw.execute(req(id(),{deadlineAt:d}),ctx({deadlineAt:d}));
   assert.equal(r.error.code,'DB_PLUGIN_DEADLINE');assert.equal(seen.length,1);
   assert.equal(seen[0].aborted,true);assert.equal(permits.releases[0].outcome,'unknown');
   assert(Date.now()-start<950,'execution consumed cleanup reserve');
   // No genuine receipt means logical unknown; lookup permit's SQL completed.
   const lookup=await gw.execute({version:1,requestId:id(),operation:'resource.operation',operationId:id(),deadlineAt:Date.now()+1000,input:{}},ctx());
   assert.equal(lookup.status,'unknown');assert.equal(permits.releases.at(-1).outcome,'ok');
   assert.equal(permits.grants.at(-1).operationId,null);
 }finally{clearTimeout(keepAlive);}
});

test('batch queue rejects overflow and filters canceled item before dispatch without disturbing other key',async()=>{
 const batcher=makeBatcher({target:4,windowMs:50,depth:2}),ac=new AbortController(),calls=[];
 const run=async items=>{calls.push(items.map(i=>i.v));return items.map(i=>({status:'ok',output:i.v}));};
 const a=batcher.submit({key:'a',item:{v:1},deadlineAt:Date.now()+500,signal:ac.signal,executeBatch:run});
 const b=batcher.submit({key:'b',item:{v:2},deadlineAt:Date.now()+500,executeBatch:run});
 await assert.rejects(batcher.submit({key:'c',item:{v:3},deadlineAt:Date.now()+500,executeBatch:run}),{code:'DB_PLUGIN_OVERLOADED'});
 ac.abort();await assert.rejects(a,{code:'DB_PLUGIN_DEADLINE'});
 await batcher.flushAll();
 assert.equal((await b).output,2);assert.deepEqual(calls,[[2]]);assert.equal(batcher.pendingCount(),0);
});
