import test from 'node:test';
import assert from 'node:assert/strict';
import {createCollabRuntime} from '../src/collab-runtime.mjs';
import {createLedgerService} from '../src/collab-ledger-service.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import * as workspace from '../../modules/collab/workspace-index.mjs';
const memory=()=>{let state=null;return {read:async()=>structuredClone(state),commit:async(expected,next)=>{if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'},compareAndSwap:async(expected,next)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true}}};
test('context and child prompt persist only with fenced task completion; next run uses stored context',async()=>{
 const store=memory(),seen=[];
 const runtime=createCollabRuntime({store,contexts:{read:async()=>['seed'],write:async()=>assert.fail('must not write context outside CAS')},
  model:async({scope,context})=>{
   seen.push(context);
   return {usedTokens:10,context:['new-'+scope.agentId],delegations:scope.agentId==='root'&&context[0]==='seed'?[{prompt:'child task',capabilities:['read'],budget:300}]:[]};
  }});
 await runtime.init({treeId:'tree',rootId:'root',actorId:'actor',values:resolveProfileFactors('L2'),tokenBudget:1000,capabilities:['read'],deadline:Date.now()+60000});
 await runtime.enqueue({agentId:'root',taskId:'first'});
 await runtime.runOne();
 const state=await runtime.read();assert.deepEqual(state.agents[0].context,['new-root']);
 assert.deepEqual(state.agents[1].context,[{role:'user',content:'child task'}]);
 await runtime.runOne();assert.deepEqual(seen[1],[{role:'user',content:'child task'}]);
 await runtime.enqueue({agentId:'root',taskId:'again'});await runtime.runOne();
 assert.deepEqual(seen[2],['new-root']);
});
test('successful workspace is automatically submitted and settled to its parent in one ledger CAS',async()=>{
 const actorId='actor',treeId='tree',agentId='child',taskId='task',fence=2,generation=1;
 let index=workspace.newWorkspaceIndex({actorId,treeId,agentId});
 index=workspace.attach(index,{expected:0,resource:'file',base:null}).state;
 index=workspace.stage(index,{expected:1,operationId:'op',resource:'file',kind:'CREATE',before:null,after:{snapshotId:'s',hash:'a'.repeat(64),size:1}}).state;
 const tree={actorId,id:treeId,deadline:Date.now()+60000,agents:[{id:'root',state:'READY',generation:1},{id:agentId,parent:'root',state:'READY',generation,capabilities:['write']}],tasks:[{id:taskId,agentId,fence,state:'SUCCEEDED'}],workspaces:[{taskId,fence,generation,index}]};
 const store=memory();const service=createLedgerService({store,actorId,treeId,readTree:async()=>tree});
 const receipt=await service.settleCompleted({agentId,generation,taskId,fence});
 assert.equal(receipt.status,'SETTLED');const s=await service.read();assert.equal(s.revision,1);assert.equal(s.transactions[0].recipientId,'root');
 assert.deepEqual(await service.settleCompleted({agentId,generation,taskId,fence}),receipt);
 assert.equal((await service.read()).revision,1);
 await service.aggregate({agentId:'root',generation:1},{transactionId:'aggregate',sourceIds:[receipt.transactionId]});
 assert.equal((await service.settleCompleted({agentId,generation,taskId,fence})).status,'CONSUMED');
 await assert.rejects(service.settleCompleted({agentId,generation,taskId,fence:1}),{code:'COLLAB_SUBMISSION_DENIED'});
});

test('internal merge supports create and delete only through explicit native operation ports',async()=>{
 const {createWorkspace}=await import('../src/collab-workspace.mjs');
 const {createMergeExecutor}=await import('../src/collab-merge.mjs');
 const chunks=new Map(),workspace=createWorkspace({blobs:{putIfAbsent:async(k,v)=>chunks.set(k,v),get:async k=>chunks.get(k)}});
 const content=await workspace.snapshot(new Blob(['new']));
 const records=new Map(),journal={begin:async intent=>{if(records.has(intent.operationId))return {status:records.get(intent.operationId)};records.set(intent.operationId,'PENDING');return {status:'NEW'}},finish:async(id,status)=>{records.set(id,status);return {status}}};
 let current=null,staged=null,published=0;
 const writer={verify:async()=>{},observe:async()=>current,reserve:async()=>{},
  stage:async(_id,parts)=>{for await(const part of parts)assert.equal(new TextDecoder().decode(part),'new');staged=content.hash;},
  publish:async intent=>{assert.equal(intent.after,staged);assert.equal(current,intent.before);current=staged;published++}};
 const create={operationId:'create',resource:'file',certificate:{},before:null,after:content};
 await assert.rejects(createMergeExecutor({writer,workspace,journal}).apply(create),{code:'COLLAB_MERGE_PORT_REQUIRED'});
 writer.verifyOperation=async intent=>assert.ok(['CREATE','DELETE'].includes(intent.kind));
 writer.stageDelete=async()=>{staged=null};
 const merge=createMergeExecutor({writer,workspace,journal});
 assert.equal((await merge.apply(create)).status,'COMMITTED');
 assert.equal((await merge.apply(create)).status,'COMMITTED');
 assert.equal(published,1);
 const remove={operationId:'delete',resource:'file',certificate:{},before:content.hash,after:null};
 assert.equal((await merge.apply(remove)).status,'COMMITTED');assert.equal(current,null);
 assert.equal(published,2);
});

test('durable reconciliation settles completed workspace after runtime restart without rerunning model',async()=>{
 const store=memory(),ledgerStore=memory(),actorId='actor',treeId='tree';
 const ledger=createLedgerService({store:ledgerStore,actorId,treeId,readTree:store.read});
 let calls=0,attempts=0,block=true;
 const hook=async scope=>{attempts++;if(block)throw Error('lost connection');return ledger.settleCompleted(scope)};
 const runtime=createCollabRuntime({store,contexts:{read:async()=>[]},model:async({scope})=>{
  calls++;
  let index=workspace.newWorkspaceIndex({actorId,treeId,agentId:scope.agentId});
  index=workspace.attach(index,{expected:0,resource:'file',base:null}).state;
  index=workspace.stage(index,{expected:1,operationId:'op',resource:'file',kind:'CREATE',before:null,after:{snapshotId:'snapshot',hash:'a'.repeat(64),size:1}}).state;
  const state=await store.read();state.workspaces=[{taskId:scope.taskId,fence:scope.fence,generation:scope.generation,index}];const old=state.revision;state.revision++;
  assert.equal(await store.commit(old,state),'COMMITTED');return {usedTokens:10,result:'ok'};
 },onCompleted:hook});
 await runtime.init({treeId,rootId:'root',actorId,values:resolveProfileFactors('L2'),tokenBudget:1000,capabilities:['write'],deadline:Date.now()+60000});
 await runtime.spawn({parentId:'root',childId:'child',capabilities:['write'],budget:300});
 await runtime.enqueue({agentId:'child',taskId:'work'});
 assert.equal((await runtime.runOne()).settlement.status,'PENDING');
 const recovered=createCollabRuntime({store,contexts:{read:async()=>[]},model:async()=>assert.fail('must not rerun model'),onCompleted:hook});
 block=false;
 assert.equal((await recovered.reconcileCompleted()).results[0].status,'SETTLED');
 assert.equal((await recovered.reconcileCompleted()).results[0].status,'SETTLED');
 assert.equal((await ledger.read()).transactions.length,1);assert.equal(calls,1);assert.equal(attempts,3);
 await recovered.terminate({agentId:'child',writerStopped:true});
 assert.equal((await recovered.reconcileCompleted()).results[0].status,'BLOCKED');
});

test('merge inspection reports actual native state after lost acknowledgement without retry or false commit',async()=>{
 const {createWorkspace}=await import('../src/collab-workspace.mjs');
 const {createMergeExecutor}=await import('../src/collab-merge.mjs');
 const chunks=new Map(),workspace=createWorkspace({blobs:{putIfAbsent:async(k,v)=>chunks.set(k,v),get:async k=>chunks.get(k)}});
 const content=await workspace.snapshot(new Blob(['new']));
 let journalState,entry,current='b'.repeat(64),writes=0,allowed=true;
 const journal={begin:async intent=>{if(entry)return {status:journalState};entry=intent;journalState='PENDING';return {status:'NEW'}},finish:async(_id,status)=>{journalState=status;return {status}},inspect:async intent=>{assert.deepEqual(intent,entry);return {status:journalState}}};
 const writer={verify:async()=>allowed,observe:async()=>current,reserve:async()=>{},stage:async(_id,parts)=>{for await(const _ of parts){}},publish:async intent=>{writes++;current=intent.after;throw Error('ack lost')}};
 const merge=createMergeExecutor({writer,workspace,journal}),request={operationId:'update',certificate:{},resource:'file',before:current,after:content};
 await assert.rejects(merge.apply(request),/ack lost/);assert.equal(journalState,'UNKNOWN_OUTCOME');
 assert.deepEqual(await merge.inspect(request),{status:'UNKNOWN_OUTCOME',observed:content.hash,comparison:'MATCHES_TARGET',requiresReconciliation:true});
 await assert.rejects(merge.apply(request),{code:'COLLAB_RECONCILIATION_REQUIRED'});assert.equal(writes,1);
 current='c'.repeat(64);assert.equal((await merge.inspect(request)).comparison,'DIVERGED');
 allowed=false;await assert.rejects(merge.inspect(request),{code:'COLLAB_MERGE_DENIED'});
});
