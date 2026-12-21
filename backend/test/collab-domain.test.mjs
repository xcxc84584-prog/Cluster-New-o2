import test from 'node:test';
import assert from 'node:assert/strict';
import {COLLAB_FACTOR} from '../../modules/core/ai-main-core.mjs';
import {newTree,delegate,createTask,addDependency,claimReady,releaseAttempt,heartbeat,takeOver,terminate} from '../../modules/runtime/tree.mjs';
import {netOperations} from '../../modules/collab/clearing.mjs';
import {digest} from '../../modules/stream/core.mjs';
const values=Object.fromEntries(Object.entries(COLLAB_FACTOR).map(([k,v])=>[k,v.default]));
const setup=()=>newTree({treeId:'tree',rootId:'root',actorId:'actor',values:{...values,maxConcurrentAgents:1},tokenBudget:100,capabilities:['read','write'],deadline:1000000,now:0});
test('delegation conserves rights and budget and transitions use revision CAS',()=>{
 let s=setup();const initial=structuredClone(s);
 s=delegate(s,{expected:0,parentId:'root',childId:'child',capabilities:['read'],budget:60,now:1}).state;
 assert.deepEqual(initial,setup());
 assert.throws(()=>delegate(s,{expected:0,parentId:'root',childId:'x',capabilities:['read'],budget:1,now:1}),{code:'COLLAB_STATE_CONFLICT'});
 assert.throws(()=>delegate(s,{expected:1,parentId:'child',childId:'x',capabilities:['write'],budget:1,now:1}),{code:'COLLAB_DELEGATION_DENIED'});
 assert.throws(()=>delegate(s,{expected:1,parentId:'root',childId:'x',capabilities:['read'],budget:41,now:1}),{code:'COLLAB_BUDGET_EXCEEDED'});
});
test('DAG refuses cycles; waiting parent releases slot; stale lease cannot return results',()=>{
 let s=setup();const run=(fn,args)=>{const r=fn(s,{expected:s.revision,...args});s=r.state;return r.event};
 run(delegate,{parentId:'root',childId:'child',capabilities:['read'],budget:60,now:1});
 run(createTask,{agentId:'root',taskId:'parent',priority:2,now:2});
 run(createTask,{agentId:'child',taskId:'child',now:3});
 assert.equal(run(claimReady,{now:4}).taskId,'parent');
 assert.throws(()=>claimReady(s,{expected:s.revision,now:5}),{code:'COLLAB_SLOT_LIMIT'});
 run(releaseAttempt,{taskId:'parent',fence:1,now:5,outcome:'WAITING',usedTokens:5,waitFor:['child']});
 // Waiting parent depends on child and releases its inference slot.
 run(createTask,{agentId:'child',taskId:'childHigh',priority:3,now:6});
 run(addDependency,{taskId:'child',dependencyId:'childHigh'});
 assert.throws(()=>addDependency(s,{expected:s.revision,taskId:'childHigh',dependencyId:'child'}),{code:'COLLAB_DAG_CYCLE'});
 const c=run(claimReady,{now:7});assert.equal(c.taskId,'childHigh');
 run(heartbeat,{taskId:'childHigh',fence:c.fence,now:8});
 assert.throws(()=>takeOver(s,{expected:s.revision,taskId:'childHigh',now:9,lifeCheckMissed:true,writerStopped:true}),{code:'COLLAB_TAKEOVER_UNSAFE'});
 assert.throws(()=>takeOver(s,{expected:s.revision,taskId:'childHigh',now:70000,lifeCheckMissed:true,writerStopped:false}),{code:'COLLAB_TAKEOVER_UNSAFE'});
 run(takeOver,{taskId:'childHigh',now:70000,lifeCheckMissed:true,writerStopped:true});
 assert.throws(()=>releaseAttempt(s,{expected:s.revision,taskId:'childHigh',fence:c.fence,now:70001,outcome:'SUCCEEDED'}),{code:'STALE_FENCING_TOKEN'});
 run(terminate,{agentId:'root',writerStopped:true});
 assert.ok(s.agents.every(a=>a.state==='TERMINATED'));assert.ok(s.tasks.every(t=>t.state==='CANCELLED'));
});
test('clearing preserves immutable lineage, rejects parallel branches and respects intermediate dependencies',()=>{
 const a=digest('a'),b=digest('b'),c=digest('c'),ops=[
  {id:'a',resource:'r',kind:'CREATE',before:null,after:a},
  {id:'b',resource:'r',kind:'UPDATE',before:a,after:b,predecessor:'a'},
  {id:'c',resource:'r',kind:'UPDATE',before:b,after:c,predecessor:'b'}];
 const cleared=netOperations(ops);assert.equal(cleared.plan.length,1);
 assert.equal(cleared.plan[0].after,c);assert.equal(cleared.lineage.length,3);
 assert.equal(netOperations([...ops,{id:'d',resource:'r',kind:'DELETE',before:c,after:null,predecessor:'c'}]).plan.length,0);
 assert.equal(netOperations(ops,{protectedInputs:['b']}).plan.length,3);
 assert.throws(()=>netOperations([ops[0],ops[1],{...ops[2],before:a,predecessor:'a'}]),{code:'COLLAB_CLEARING_CONFLICT'});
 assert.equal(cleared.manifestHash.length,64);
});

test('settlements can be consumed only once by the named parent, aggregated lineage persists',async()=>{
 const {newLedger,prepare,settle,aggregate}=await import('../../modules/collab/ledger.mjs');
 let s=newLedger({actorId:'actor',treeId:'tree'});
 const run=(fn,args)=>{const result=fn(s,{expected:s.revision,...args});s=result.state;return result};
 const a={id:'a',resource:'r1',kind:'CREATE',before:null,after:digest('a')};
 const b={id:'b',resource:'r2',kind:'CREATE',before:null,after:digest('b')};
 run(prepare,{transactionId:'t1',ownerId:'child1',operations:[a]});
 run(prepare,{transactionId:'t2',ownerId:'child2',operations:[b]});
 assert.throws(()=>settle(s,{expected:s.revision,transactionId:'t1',senderId:'child1',recipientId:'root',isParent:false}),{code:'COLLAB_SETTLEMENT_DENIED'});
 run(settle,{transactionId:'t1',senderId:'child1',recipientId:'root',isParent:true});
 run(settle,{transactionId:'t2',senderId:'child2',recipientId:'root',isParent:true});
 assert.throws(()=>aggregate(s,{expected:s.revision,transactionId:'top',ownerId:'other',sourceIds:['t1','t2']}),{code:'COLLAB_SETTLEMENT_DENIED'});
 const result=run(aggregate,{transactionId:'top',ownerId:'root',sourceIds:['t1','t2']});
 assert.equal(result.event.operationsAfter,2);assert.equal(s.transactions[2].manifest.lineage.length,2);
 assert.equal(run(aggregate,{transactionId:'top',ownerId:'root',sourceIds:['t1','t2']}).event,null);
 assert.throws(()=>aggregate(s,{expected:s.revision,transactionId:'other',ownerId:'root',sourceIds:['t1']}),{code:'COLLAB_SETTLEMENT_CONSUMED'});
});

test('resource protections compose without bypass; expired or unknown writers fail closed',async()=>{
 const {createResources,acquire,release,validateWriter,recoverExpired}=await import('../../modules/collab/resource-coordinator.mjs');
 let s=createResources(),now=1;
 const r={physicalRoot:'physicalMount',path:['Dir','a.md']},parent={physicalRoot:'physicalMount',path:['dir']},other={physicalRoot:'physicalMount',path:['b.md']};
 const run=(fn,args)=>{const result=fn(s,{expected:s.revision,now,...args});s=result.state;return result};
 const take=(lockId,ownerId,mode,resources,transactionId)=>run(acquire,{lockId,ownerId,mode,resources,transactionId,leaseMs:50});
 take('p1','a','PROTECTION',[parent],'tx1');take('p2','b','PROTECTION',[r],'tx2');
 assert.throws(()=>take('w','a','WRITE',[other,r]),{code:'COLLAB_LOCK_BLOCKED'});
 assert.equal(s.locks.length,2); // all or nothing
 run(release,{lockId:'p1',ownerId:'a',fence:1});
 assert.throws(()=>take('w','a','WRITE',[r]),{code:'COLLAB_LOCK_BLOCKED'});
 run(release,{lockId:'p2',ownerId:'b',fence:2});
 const w=take('w','a','WRITE',[r]).event;
 assert.equal(validateWriter(s,{lockId:'w',ownerId:'a',fence:w.fence,now},r),true);
 assert.throws(()=>validateWriter(s,{lockId:'w',ownerId:'a',fence:w.fence,now},other),{code:'COLLAB_WRITE_DENIED'});
 now=100;
 assert.throws(()=>validateWriter(s,{lockId:'w',ownerId:'a',fence:w.fence,now},r),{code:'STALE_FENCING_TOKEN'});
 assert.equal(run(recoverExpired,{lockId:'w',lifeCheckMissed:true,writerStopped:false}).event.type,'MERGE_RECOVERY_REQUIRED');
 assert.throws(()=>take('w2','b','WRITE',[r]),{code:'COLLAB_RECOVERY_REQUIRED'});
 run(recoverExpired,{lockId:'w',lifeCheckMissed:true,writerStopped:true,verifiedOutcome:true});
 assert.ok(take('w2','b','WRITE',[r]).event.fence>w.fence);
});
