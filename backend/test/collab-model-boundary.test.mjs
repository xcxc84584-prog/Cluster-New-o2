import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserRuntime} from '../src/collab-browser-runtime.mjs';
import {createReadOnlyRuntime} from '../src/collab-readonly.mjs';
import * as tree from '../../modules/runtime/tree.mjs';
import {resolveCollabRoomProfile} from '../../modules/core/ai-profile.mjs';
const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),room=crypto.randomUUID();
function memory(){let state=null;return {read:async()=>structuredClone(state),commit:async(expected,value)=>{if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(value);return 'COMMITTED'}}}
async function setup(){
 const store=memory(),root=createReadOnlyRuntime({store,actorId,treeId,model:async()=>assert.fail('unexpected')});
 await root.create({prompt:'fixture',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room});
 const runtime=createBrowserRuntime({store,actorId,treeId});
 const {scope}=await runtime.claim(),body={requestId:crypto.randomUUID(),taskId:scope.modelRunId,roomId:treeId,profileLevel:'INF',round:1};
 await runtime.beginModel(scope,body);return {store,runtime,scope,body};
}
test('room profiles inherit all levels; model may narrow but not escalate',()=>{
 for(const level of ['L0','L1','L2','L3','L4','L5','L6','L7','INF'])assert.equal(resolveCollabRoomProfile(level),level);
 assert.equal(resolveCollabRoomProfile('INF','L3'),'L3');
 assert.throws(()=>resolveCollabRoomProfile('L3','INF'),{code:'COLLAB_PROFILE_ESCALATION_DENIED'});
 assert.throws(()=>resolveCollabRoomProfile('L3','bad'));
});
test('prepared rejection is idempotent and cannot settle fabricated success',async()=>{
 const {store,runtime,scope,body}=await setup();
 assert.equal((await store.read()).tasks[0].pendingModel.phase,'PREPARED');
 await runtime.rejectPreparedModel(scope,body,'COLLAB_BUDGET_EXCEEDED');
 await runtime.rejectPreparedModel(scope,body,'COLLAB_BUDGET_EXCEEDED');
 await assert.rejects(runtime.complete(scope,{outcome:'SUCCEEDED'}),{code:'COLLAB_MODEL_SEQUENCE_INVALID'});
 assert.equal((await runtime.complete(scope,{outcome:'FAILED',errorCode:'COLLAB_BUDGET_EXCEEDED'})).state,'FAILED');
});
test('submitted request is not cleared by preflight rejection, exact receipt is counted once',async()=>{
 const {store,runtime,scope,body}=await setup();
 await runtime.markModelSubmitted(scope,body);
 await assert.rejects(runtime.rejectPreparedModel(scope,body,'COLLAB_BUDGET_EXCEEDED'),{code:'COLLAB_RECONCILIATION_REQUIRED'});
 await assert.rejects(runtime.complete(scope,{outcome:'FAILED'}),{code:'COLLAB_RECONCILIATION_REQUIRED'});
 await assert.rejects(runtime.finishModel(scope,body,'UNKNOWN_OUTCOME',null),{code:'COLLAB_USAGE_UNKNOWN'});
 const usage={total_tokens:45,input_tokens:20,output_tokens:25};
 await runtime.finishModel(scope,body,'COMPLETE',usage);await runtime.finishModel(scope,body,'COMPLETE',usage);
 await assert.rejects(runtime.finishModel(scope,body,'COMPLETE',{total_tokens:46,input_tokens:21,output_tokens:25}),{code:'COLLAB_MODEL_SEQUENCE_INVALID'});
 assert.equal((await store.read()).agents[0].used,45);
 assert.equal((await runtime.complete(scope,{outcome:'SUCCEEDED',result:'done'})).state,'SUCCEEDED');
});

test('renewable work horizon follows authoritative model progress beyond 14 minutes; heartbeat alone cannot extend it',async()=>{
 let now=1_000_000;const store=memory(),clock=()=>now;
 const root=createReadOnlyRuntime({store,actorId,treeId,clock,model:async()=>assert.fail('unexpected')});
 await root.create({prompt:'fixture',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true});
 const runtime=createBrowserRuntime({store,actorId,treeId,clock});
 const {scope}=await runtime.claim(),initial=(await store.read()).deadline;
 for(let round=1;round<=4;round++){
  const body={requestId:crypto.randomUUID(),taskId:scope.modelRunId,roomId:treeId,profileLevel:'INF',round};
  await runtime.beginModel(scope,body);await runtime.markModelSubmitted(scope,body);
  for(let i=0;i<6;i++){now+=45000;await runtime.renew(scope)}
  await runtime.finishModel(scope,body,'READY',{input_tokens:20,output_tokens:20,total_tokens:40});
 }
 assert.ok(now>1_000_000+14*60000);const advanced=(await store.read()).deadline;assert.ok(advanced>initial);
 while(now+45000<advanced){now+=45000;await runtime.renew(scope);assert.equal((await store.read()).deadline,advanced)}
 now=advanced;await assert.rejects(runtime.renew(scope),{code:'COLLAB_TASK_EXPIRED'});
});

test('measured child budget top-up preserves parent reserve and total, is idempotent',async()=>{
 const store=memory(),now=Date.now(),clock=()=>now;
 const root=createReadOnlyRuntime({store,actorId,treeId,clock,model:async()=>assert.fail('unexpected')});
 await root.create({prompt:'fixture',budget:20000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true});
 let s=await store.read(),orig=s.revision,main=s.agents[0].id;
 s=tree.delegate(s,{expected:s.revision,parentId:main,childId:'child',capabilities:[],budget:512,now}).state;
 s=tree.createTask(s,{expected:s.revision,agentId:'child',taskId:'child-task',priority:100,prompt:'child',now}).state;
 await store.commit(orig,s);
 const runtime=createBrowserRuntime({store,actorId,treeId,clock});
 const {scope}=await runtime.claim();assert.equal(scope.agentId,'child');
 const body={requestId:crypto.randomUUID(),taskId:scope.modelRunId,roomId:treeId,profileLevel:'INF',round:1};
 assert.equal(await runtime.beginModel(scope,body),512);
 const effective=await runtime.topUpPreparedModel(scope,body,{inputTokens:6500,outputCap:6500});
 assert.ok(effective>6500);assert.equal(await runtime.topUpPreparedModel(scope,body,{inputTokens:6500,outputCap:6500}),effective);
 s=await store.read();assert.equal(s.tokenBudget,20000);assert.equal(s.agents[0].budget,20000);
 assert.ok(s.agents[0].budget-s.agents[1].budget>=6500);
 await runtime.markModelSubmitted(scope,body);await runtime.finishModel(scope,body,'COMPLETE',{input_tokens:6500,output_tokens:30,total_tokens:6530});
 assert.equal((await store.read()).agents[1].used,6530);
});
