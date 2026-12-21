import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadOnlyRuntime} from '../src/collab-readonly.mjs';
function fixture(model){
 let state;const store={read:async()=>structuredClone(state),commit:async(expected,next)=>{if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}};
 const treeId=crypto.randomUUID(),actorId=crypto.randomUUID();
 return {store,treeId,actorId,runtime:createReadOnlyRuntime({store,treeId,actorId,model})};
}
test('parent releases its slot, receives only own child results, and synthesizes in a fresh fenced round',async()=>{
 let calls=[];
 const f=fixture(async input=>{
  calls.push(input);
  if(input.prompt==='root'&&!input.previous)return {usedTokens:100,result:'plan',waitForChildren:true,delegations:[{prompt:'child A',budget:500},{prompt:'child B',budget:500}]};
  if(input.prompt==='child A')return {usedTokens:50,result:'answer A'};
  if(input.prompt==='child B')return {usedTokens:70,failed:true,result:'child failed'};
  assert.equal(input.scope.round,2);assert.equal(input.budget,1900);
  assert.deepEqual(input.previous.children.map(c=>[c.status,c.result]),[['SUCCEEDED','answer A'],['FAILED','child failed']]);
  return {usedTokens:100,result:'final synthesis'};
 });
 await f.runtime.create({prompt:'root',budget:3000});
 const first=await f.runtime.runOne();assert.equal(first.state.tasks[0].state,'WAITING');assert.equal(first.state.tasks[0].expiresAt,0);
 // Recreate runtime to prove no in-memory continuation dependency.
 const resumed=createReadOnlyRuntime({store:f.store,treeId:f.treeId,actorId:f.actorId,model:async input=>{
  if(input.prompt==='child A')return {usedTokens:50,result:'answer A'};
  if(input.prompt==='child B')return {usedTokens:70,failed:true,result:'child failed'};
  calls.push(input);assert.equal(input.scope.round,2);assert.equal(input.budget,1900);assert.deepEqual(input.previous.children.map(c=>[c.status,c.result]),[['SUCCEEDED','answer A'],['FAILED','child failed']]);return {usedTokens:100,result:'final synthesis'};
 }});
 const outcomes=await resumed.runBatch({drain:true});assert.ok(outcomes.some(x=>x.status==='fulfilled'));
 const state=await resumed.read();assert.equal(state.tasks[0].state,'SUCCEEDED');assert.equal(state.tasks[0].result,'final synthesis');assert.equal(state.tasks[0].usedTokens,200);assert.equal(state.agents[0].used,200);assert.equal(calls.length,2);assert.ok(state.tasks[0].fence>first.state.tasks[0].fence);
});
test('wait requests cannot reserve the entire remaining budget or elevate profile',async()=>{
 const f=fixture(async()=>({usedTokens:200,result:'no room',waitForChildren:true,delegations:[{prompt:'oversized',budget:700}]}));
 await f.runtime.create({prompt:'root',budget:1000});await f.runtime.runOne();
 const state=await f.runtime.read();assert.equal(state.tasks[0].state,'SUCCEEDED');assert.equal(state.agents.length,1);assert.equal(state.tasks[0].rejectedDelegations,1);
});
test('normal DAG cannot use the terminal-child exception to wait on unrelated tasks',async()=>{
 const {newTree,createTask,claimReady,releaseAttempt}=await import('../../modules/runtime/tree.mjs');
 const {resolveProfileFactors}=await import('../../modules/collab/factor.mjs');
 let s=newTree({treeId:'tree',rootId:'root',actorId:'actor',values:resolveProfileFactors('L3'),tokenBudget:1000,capabilities:[],deadline:100000,now:0});
 s=createTask(s,{expected:s.revision,agentId:'root',taskId:'a',now:1}).state;s=createTask(s,{expected:s.revision,agentId:'root',taskId:'b',now:2}).state;
 s=claimReady(s,{expected:s.revision,now:3}).state;
 assert.throws(()=>releaseAttempt(s,{expected:s.revision,taskId:'a',fence:1,now:4,outcome:'WAITING',waitFor:['b'],waitForTerminalChildren:true}),{code:'COLLAB_DELEGATION_DENIED'});
});

test('stopped parent cannot create a child or charge completion after its fence is revoked',async()=>{
 let started,release;
 const ready=new Promise(r=>{started=r}),wait=new Promise(r=>{release=r});
 const f=fixture(async()=>{started();await wait;return {usedTokens:50,result:'late',waitForChildren:true,delegations:[{prompt:'never',budget:300}]}});
 await f.runtime.create({prompt:'root',budget:1000});const run=f.runtime.runOne();await ready;await f.runtime.stop();release();
 await assert.rejects(run,{code:'STALE_FENCING_TOKEN'});
 const state=await f.runtime.read();assert.equal(state.agents.length,1);assert.equal(state.tasks[0].state,'CANCELLED');assert.equal(state.agents[0].used,0);
});
