import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COLLAB_FACTOR} from '../../modules/core/ai-main-core.mjs';
import {createCollabRuntime} from '../src/collab-runtime.mjs';
import {createResourceService} from '../src/collab-resources.mjs';
import {createWorkspace} from '../src/collab-workspace.mjs';
import {createMergeExecutor,threeWay} from '../src/collab-merge.mjs';
import {createLedgerService} from '../src/collab-ledger-service.mjs';
import {createRuntimeStore} from '../src/collab-runtime-store.mjs';
import {createCollabStorage} from '../src/collab-storage.mjs';
const values=Object.fromEntries(Object.entries(COLLAB_FACTOR).map(([k,v])=>[k,v.default]));
const memory=()=>{let state=null;return {read:async()=>structuredClone(state),async compareAndSwap(expected,next){if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true},async commit(expected,next){if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}}};
test('runtime claims distinct agents in parallel, isolates context and charges usage',async()=>{
 const store=memory(),context=new Map(),seen=[],gate={};let active=0;
 const ctx={read:async({agentId})=>context.get(agentId),write:async({agentId},v)=>context.set(agentId,v)};
 const runtime=createCollabRuntime({store,contexts:ctx,model:async({scope,context,budget})=>{
  active++;seen.push([scope.agentId,context,budget]);await new Promise(r=>gate[scope.agentId]=r);
  return {usedTokens:5,context:[scope.agentId],result:scope.taskId};
 }});
 await runtime.init({treeId:'tree',rootId:'root',actorId:'actor',values,tokenBudget:100,capabilities:['read','write'],deadline:Date.now()+60000});
 await runtime.spawn({parentId:'root',childId:'a',capabilities:['read'],budget:30});
 await runtime.spawn({parentId:'root',childId:'b',capabilities:['read'],budget:30});
 context.set('a',['private-a']);context.set('b',['private-b']);
 await Promise.all([runtime.enqueue({agentId:'a',taskId:'ta'}),runtime.enqueue({agentId:'b',taskId:'tb'})]);
 const runs=[runtime.runOne(),runtime.runOne()];
 try{
  for(let i=0;i<100&&active!==2;i++)await new Promise(r=>setTimeout(r,2));
  assert.equal(active,2);assert.deepEqual(seen.sort((x,y)=>x[0].localeCompare(y[0])),[['a',['private-a'],30],['b',['private-b'],30]]);
 }finally{Object.values(gate).forEach(r=>r());await Promise.all(runs)}
 assert.deepEqual((await store.read()).agents.map(a=>a.used),[0,5,5]);
});
test('resource service serializes parent-child conflicts and overlays without expanding ACL',async()=>{
 const store=memory(),r=createResourceService({store,resolve:async x=>x,clock:()=>10});
 const parent={physicalRoot:'p',path:['dir']},child={physicalRoot:'p',path:['DIR','file']};
 const a=await r.acquire({lockId:'a',ownerId:'a',mode:'PROTECTION',resources:[parent],leaseMs:100});
 await assert.rejects(r.acquire({lockId:'b',ownerId:'b',mode:'WRITE',resources:[child],leaseMs:100}),{code:'COLLAB_LOCK_BLOCKED'});
 assert.deepEqual(await r.effectiveRights(child,{R:'Q',W:'A',D:'-',X:'A'}),{R:'Q',W:'-',D:'-',X:'-'});
 await r.release({lockId:'a',ownerId:'a',fence:a.event.fence});
 assert.equal((await r.effectiveRights(child,{W:'Q'})).W,'Q');
});
const blobStore=()=>{const map=new Map();return {map,putIfAbsent:async(key,b)=>{if(!map.has(key))map.set(key,b.slice())},get:async k=>map.get(k)?.slice()}};
test('workspace streams deduplicated content and merge does not publish on conflict or unknown outcome',async()=>{
 const blobs=blobStore(),workspace=createWorkspace({blobs});
 const base=await workspace.snapshot(new Blob(['base'])),next=await workspace.snapshot(new Blob(['next']));
 await workspace.snapshot(new Blob(['base']));assert.equal(blobs.map.size,2);
 assert.equal(workspace.changeSet(base,next).changedChunks.length,1);
 const states=new Map(),journal={begin:async({operationId})=>{if(states.has(operationId))return {status:states.get(operationId)};states.set(operationId,'PENDING');return {status:'NEW'}},finish:async(id,status)=>{states.set(id,status);return {status}}};
 let current=base.hash,staged=false,publish=0;
 const writer={verify:async()=>{},reserve:async()=>{},observe:async()=>current,
  stage:async(_id,parts)=>{for await(const b of parts)assert.equal(new TextDecoder().decode(b),'next');staged=true;},
  publish:async()=>{assert.ok(staged);publish++;current=next.hash;}};
 const executor=createMergeExecutor({writer,workspace,journal}),spec={operationId:'one',certificate:{},resource:'r',before:base.hash,after:next};
 assert.equal((await executor.apply(spec)).status,'COMMITTED');
 assert.equal((await executor.apply(spec)).status,'COMMITTED');assert.equal(publish,1);
 await assert.rejects(executor.apply({...spec,operationId:'two'}),{code:'COLLAB_MERGE_CONFLICT'});
 assert.equal(states.get('two'),'FAILED');assert.equal(publish,1);
 current=base.hash;writer.publish=async()=>{throw Error('connection lost')};
 await assert.rejects(executor.apply({...spec,operationId:'three'}),/connection lost/);
 assert.equal(states.get('three'),'UNKNOWN_OUTCOME');
 await assert.rejects(executor.apply({...spec,operationId:'three'}),{code:'COLLAB_RECONCILIATION_REQUIRED'});
 assert.throws(()=>threeWay('a','b','c'),{code:'COLLAB_MERGE_CONFLICT'});
});
test('ledger validates parent, task owner and stale generation before recording or consuming',async()=>{
 const actorId='actor',treeId='tree',store=memory(),tree={actorId,id:treeId,deadline:Date.now()+60000,agents:[{id:'root',generation:1,state:'READY'},{id:'a',parent:'root',generation:2,state:'READY',capabilities:['write']}],tasks:[{id:'t',agentId:'a',fence:2,state:'SUCCEEDED'}]};
 const ledger=createLedgerService({store,readTree:async()=>tree,actorId,treeId});
 const scope={agentId:'a',generation:2},args={transactionId:'tx',taskId:'t',fence:2,operations:[{id:'o',resource:'r',kind:'CREATE',before:null,after:'a'.repeat(64)}]};
 await assert.rejects(ledger.submit({...scope,generation:1},args),{code:'COLLAB_SETTLEMENT_DENIED'});
 await ledger.submit(scope,args);await ledger.submit(scope,args);
 await assert.rejects(ledger.settle(scope,{transactionId:'tx',recipientId:'other'}),{code:'COLLAB_SETTLEMENT_DENIED'});
 await ledger.settle(scope,{transactionId:'tx',recipientId:'root'});
 await ledger.aggregate({agentId:'root',generation:1},{transactionId:'merged',sourceIds:['tx']});
 assert.equal((await ledger.read()).transactions[0].status,'CONSUMED');
});
async function exerciseRuntimeRenewal(query){
 const actor=crypto.randomUUID(),other=crypto.randomUUID(),treeId='renewal';
 const now=Date.now(),scope={taskId:'task',agentId:'agent',fence:2,generation:3};
 const state={actorId:actor,id:treeId,revision:0,deadline:now+120000,limits:{leaseSeconds:60},
  agents:[{id:'agent',state:'READY',generation:3}],tasks:[{id:'task',agentId:'agent',state:'RUNNING',fence:2,expiresAt:now+20000}],
  metadata:'x'.repeat(256*1024)};
 let requests=0,bytes=0;
 const store=createRuntimeStore({query:async(sql,args)=>{requests++;bytes+=new TextEncoder().encode(JSON.stringify(args)).length;return query(sql,args)},verifiedActorId:actor,treeId});
 assert.equal(await store.commit(-1,state,{type:'TREE_CREATED'}),'COMMITTED');
 const initialBytes=bytes;requests=0;bytes=0;
 await assert.rejects(store.commit(0,{...state,revision:1,workspaces:[{index:{entries:[{text:'must never reach SQL'}]}}]},{type:'WORKSPACE_ATTACHED'}),{code:'COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD'});
 assert.equal(requests,0);
 const op=crypto.randomUUID();
 assert.equal(await store.renew(scope,op),'COMMITTED');
 assert.equal(requests,1);assert.ok(bytes<1024);assert.ok(initialBytes/bytes>100);
 const heartbeatBytes=bytes;
 const updated=await store.read();
 assert.equal(updated.revision,1);assert.ok(updated.tasks[0].expiresAt>state.tasks[0].expiresAt);
 assert.equal(updated.metadata,state.metadata);
 assert.equal(await store.renew(scope,op),'REPLAYED');
 assert.equal((await store.read()).revision,1);
 await assert.rejects(store.renew({...scope,fence:1}),{code:'STALE_FENCING_TOKEN'});
 await assert.rejects(store.renew({...scope,generation:2}),{code:'STALE_FENCING_TOKEN'});
 await assert.rejects(createRuntimeStore({query,verifiedActorId:other,treeId}).renew(scope),{code:'STALE_FENCING_TOKEN'});
 // A new fence cannot be superseded by old heartbeat; old lease cannot renew.
 updated.tasks[0].fence=3;updated.tasks[0].expiresAt=Date.now()-1000;updated.revision++;
 assert.equal(await store.commit(1,updated,{type:'TASK_TAKEN_OVER'}),'COMMITTED');
 await assert.rejects(store.renew(scope),{code:'STALE_FENCING_TOKEN'});
 await assert.rejects(store.renew({...scope,fence:3}),{code:'STALE_FENCING_TOKEN'});
 const final=await store.read();assert.equal(final.revision,2);assert.equal(final.tasks[0].fence,3);
 console.info(JSON.stringify({fixture:'staging-runtime-renewal',fullCommitArgumentBytes:initialBytes,heartbeatArgumentBytes:heartbeatBytes,heartbeatQueryCount:1}));
}
test('local PostgreSQL engine runtime heartbeat avoids snapshot transfer',{skip:!process.env.O2_TEST_PGLITE_MODULE},async()=>{
 const {PGlite}=await import(process.env.O2_TEST_PGLITE_MODULE),db=new PGlite();
 try{await db.exec(await readFile(new URL('../../db/016_collab_runtime.sql',import.meta.url),'utf8'));
  await exerciseRuntimeRenewal(async(sql,args)=>(await db.query(sql,args)).rows);
 }finally{await db.close()}
});
test('PostgreSQL runtime state, journal, content and domain CAS are tenant scoped',{skip:!process.env.O2_TEST_PG_URL},async()=>{
 const {Client}=await import('pg');
 const clients=Array.from({length:2},()=>new Client({connectionString:process.env.O2_TEST_PG_URL}));
 await Promise.all(clients.map(c=>c.connect()));
 const [a,b]=clients.map(c=>async(sql,args=[])=>{const result=await c.query(sql,args);return result.rows});
 try{
  for(const path of ['016_collab_runtime.sql','017_collab_storage.sql']){const sql=await readFile(new URL('../../db/'+path,import.meta.url),'utf8');await a(sql);await a(sql)}
  await exerciseRuntimeRenewal(a);
  const actor=crypto.randomUUID(),other=crypto.randomUUID(),treeId='test';
  const sa=createRuntimeStore({query:a,verifiedActorId:actor,treeId}),sb=createRuntimeStore({query:b,verifiedActorId:actor,treeId});
  const state={actorId:actor,id:treeId,revision:0};
  const op=crypto.randomUUID(),event={type:'TREE_CREATED'};
  assert.equal(await sa.commit(-1,state,event,op),'COMMITTED');
  assert.equal(await sb.commit(-1,state,event,op),'REPLAYED');
  assert.deepEqual((await Promise.all([sa.commit(0,{...state,revision:1,tag:'a'},event),sb.commit(0,{...state,revision:1,tag:'b'},event)])).sort(),['COMMITTED','STATE_CONFLICT']);
  assert.equal(await createRuntimeStore({query:b,verifiedActorId:other,treeId}).read(),null);
  const x=createCollabStorage({query:a,verifiedActorId:actor}),y=createCollabStorage({query:b,verifiedActorId:other});
  const blob=await createWorkspace({blobs:x.blobs}).snapshot(new Blob(['private']));
  assert.equal(await y.blobs.get(blob.chunks[0].hash),null);
  const pin=crypto.randomUUID();
  assert.equal(await x.manifests.pin(pin,blob),true);
  assert.equal(await x.manifests.pin(pin,blob),false);
  assert.equal(await y.manifests.release(pin),false);
  assert.equal(await x.manifests.release(pin),true);
  const domain=x.domain('resources','account');
  assert.equal(await domain.compareAndSwap(null,{revision:1}),true);
  assert.equal(await domain.compareAndSwap(null,{revision:1}),false);
  const intent={operationId:crypto.randomUUID(),resource:'r'};
  assert.equal((await x.journal.begin(intent)).status,'NEW');
  assert.equal((await x.journal.begin(intent)).status,'PENDING');
  await x.journal.finish(intent.operationId,'UNKNOWN_OUTCOME');
  assert.equal((await x.journal.begin(intent)).status,'UNKNOWN_OUTCOME');
 }finally{await Promise.all(clients.map(c=>c.end()))}
});
test('model proposed child delegation is budgeted atomically and cannot increase rights',async()=>{
 const store=memory(),contexts={read:async()=>[],write:async()=>{}};
 const runtime=createCollabRuntime({store,contexts,model:async()=>({usedTokens:5,result:'root result',delegations:Array.from({length:3},()=>({budget:20,capabilities:['read']}))})});
 await runtime.init({treeId:'tree',rootId:'root',actorId:'actor',values,tokenBudget:100,capabilities:['read'],deadline:Date.now()+60000});
 await runtime.enqueue({agentId:'root',taskId:'rootTask'});
 await runtime.runOne();
 const state=await runtime.read();
 assert.equal(state.agents.length,4);assert.equal(state.tasks.length,4);
 assert.equal(state.agents[0].used,5);assert.equal(state.agents.slice(1).reduce((n,a)=>n+a.budget,0),60);
 assert.ok(state.agents.slice(1).every(a=>a.capabilities.length===1&&a.capabilities[0]==='read'));
});
test('500 MiB snapshot uses bounded 1 MiB slices and deduplicates repeated content',async()=>{
 const blobs=blobStore(),workspace=createWorkspace({blobs}),size=500*1024*1024,block=new Uint8Array(1024*1024);
 let maxSlice=0;
 const lazy={size,slice(start,end){maxSlice=Math.max(maxSlice,end-start);return {arrayBuffer:async()=>block.buffer.slice(0,end-start)}}};
 const snapshot=await workspace.snapshot(lazy);
 assert.equal(snapshot.size,size);assert.equal(snapshot.chunks.length,500);assert.equal(blobs.map.size,1);assert.equal(maxSlice,1024*1024);
 let total=0;for await(const bytes of workspace.read(snapshot))total+=bytes.length;
 assert.equal(total,size);
});

test('invalid delegation does not overwrite the agent context or refund uncertain usage',async()=>{
 const store=memory();let writes=0;
 const runtime=createCollabRuntime({store,contexts:{read:async()=>['previous'],write:async()=>{writes++}},model:async()=>({usedTokens:5,context:['invalid'],delegations:[{budget:20,capabilities:['write']}]})});
 await runtime.init({treeId:'tree',rootId:'root',actorId:'actor',values,tokenBudget:100,capabilities:['read'],deadline:Date.now()+60000});
 await runtime.enqueue({agentId:'root',taskId:'rootTask'});
 await assert.rejects(runtime.runOne(),{code:'COLLAB_DELEGATION_DENIED'});
 assert.equal(writes,0);
 const state=await store.read();assert.equal(state.agents.length,1);assert.equal(state.tasks[0].state,'RUNNING');
 assert.throws(()=>runtime.recover({taskId:'rootTask',fence:state.tasks[0].fence}),{code:'COLLAB_RECONCILIATION_REQUIRED'});
});
