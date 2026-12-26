import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {createSyncEngine} from '../src/plugins/database/sync.mjs';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';
const url=host=>'postgresql://fixture:fixture@'+host+'.neon.tech/db';
const env={O2_DATABASE_URL:url('ep-original'),DATABASE_URL_2:url('ep-data'),DATABASE_URL_3:url('ep-state'),DATABASE_URL_4:url('ep-backup'),
 DATABASE_PLUGIN_ID_DB01:id(),DATABASE_PLUGIN_ID_DB02:id(),DATABASE_PLUGIN_ID_DB03:id(),
 DATABASE_PLUGIN_SYNC_ENABLED:'1',DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'3000'};
const event=(source)=>({source,sourceInstance:env['DATABASE_PLUGIN_ID_'+source],eventId:id(),tenantId:id(),operationId:id(),
 kind:source==='DB01'?'resource':'state',entryId:id(),version:'1',epoch:'1',action:'create',payload:source==='DB01'?{}:{stateKind:'session'},token:id()});
const permit=(cluster,poolId,trace)=>({ready:true,poolId,ownerId:id(),acquirePermit:async p=>{
 trace.push(['permit',cluster,p.operationName]);return {granted:true,permitId:id(),token:'1',leaseUntil:new Date(Date.now()+2500).toISOString()};
},releasePermit:async()=>({status:'RELEASED'})});
test('sync default off and explicit authorization/configuration; no public admin execution',async()=>{
 let calls=0;const plugin=createDatabasePlugin({...env,DATABASE_PLUGIN_SYNC_ENABLED:'0'},{syncAdapter:()=>{calls++;throw Error('unexpected');}});
 plugin.start();await assert.rejects(plugin.execute('sync.claim',{}, {authorized:true}),{code:'DB_PLUGIN_INVALID'});await plugin.dispose();
 const s=createSyncEngine({...env,DATABASE_PLUGIN_SYNC_ENABLED:'0'},{adapter:()=>{calls++;throw Error('unexpected')}});
 assert.equal((await s.runTick()).status,'disabled');assert.equal(calls,0);
});
test('independent per-source, per-consumer delivery; missing target ACK never acknowledged; replay dedup',async()=>{
 const a=event('DB01'),b=event('DB02'),ds=[a,b],ack=new Set(),committed=new Set(),trace=[],finish=[];
 let failBackup=true,loseAck=true;
 const clusterFor=u=>u===env.DATABASE_URL_2?'DB01':u===env.DATABASE_URL_3?'DB02':'DB03';
 const coordinatorFactory=(c,pool)=>permit(c,pool,trace);
 const adapter=u=>{const cluster=clusterFor(u);return {
  claim:async([instance,consumer,,limit])=>{const items=ds.filter(e=>e.source===cluster&&!ack.has(consumer+e.eventId)).slice(0,limit);return {items,backlog:items.length,poison:0};},
  finish:async([,consumer,,eventId,,result])=>{finish.push({consumer,eventId,result});if(result==='ack')ack.add(consumer+eventId);return true;},
  status:async()=>({backlog:0,poison:0}),
  apply:async([,json])=>{
   const e=JSON.parse(json),key=cluster+e.eventId;
   if(cluster==='DB03'&&failBackup)throw Error('unavailable');
   if(committed.has(key))return {status:'duplicate',eventId:e.eventId};
   committed.add(key);
   if(cluster==='DB02'&&e.source==='DB01'&&loseAck){loseAck=false;throw Error('lost response');}
   return {status:'applied',eventId:e.eventId};
  }
 }};
 const s=createSyncEngine(env,{adapter,coordinatorFactory});
 const one=await s.runTick({budgetMs:2000});
 assert.equal(one.status,'degraded');assert.equal(ack.has('index'+a.eventId),false);assert.equal(ack.has('index'+b.eventId),true);
 assert.equal(finish.filter(f=>f.consumer==='backup'&&f.result==='ack').length,0);
 failBackup=false;
 const two=await s.runTick({budgetMs:2000});
 assert.equal(two.status,'ok');assert.equal(two.lanes.find(l=>l.source==='DB01'&&l.consumer==='index').duplicates,1);
 assert.equal(ack.size,4);assert.equal(committed.size,4);assert.ok(trace.every(t=>['DB01','DB02','DB03'].includes(t[1])));
});
test('invalid event is isolated and cannot dispatch target; unauthorized alias cannot route',async()=>{
 const good=event('DB01'),bad={...event('DB02'),payload:{invalid:'x'},epoch:'0'};let dispatched=0,poisoned=0;
 const adapter=u=>({claim:async()=>({items:[u===env.DATABASE_URL_2?good:bad],backlog:1,poison:0}),
  finish:async(...args)=>{if(args[0][5]==='poison')poisoned++;return true;},status:async()=>({}),
  apply:async([,json])=>{dispatched++;return {status:'applied',eventId:JSON.parse(json).eventId};}});
 const s=createSyncEngine({...env,DATABASE_URL_4:env.O2_DATABASE_URL},{adapter,coordinatorFactory:(c,p)=>permit(c,p,[])});
 const r=await s.runTick({budgetMs:2000});
 assert.equal(r.status,'degraded');assert.equal(dispatched,1);assert.equal(poisoned,1);
 assert.ok(r.lanes.filter(l=>l.consumer==='backup').every(l=>l.status==='unavailable'));
});

test('actual plugin scheduled tick runs sync lanes independently of the empty job registry',async()=>{
 const trace=[];
 const adapter=u=>({
  claim:async()=>{trace.push(u);return {items:[],backlog:0,poison:0};},
  finish:async()=>true,status:async()=>({backlog:0,poison:0}),apply:async()=>{throw Error('no events');}
 });
 const plugin=createDatabasePlugin(env,{syncAdapter:adapter,syncCoordinatorFactory:(c,p)=>permit(c,p,[]),
  schedulerAdapter:()=>{throw Error('empty registry must not query provider');}});
 plugin.start();
 const result=await plugin.runScheduledTick({budgetMs:2000});
 assert.equal(result.sync.status,'ok');
 assert.equal(result.sync.lanes.length,4);
 assert.deepEqual(new Set(trace),new Set([env.DATABASE_URL_2,env.DATABASE_URL_3]));assert.equal(trace.length,4);
 await plugin.dispose();
});
