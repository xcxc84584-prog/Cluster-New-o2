import test from 'node:test';
import assert from 'node:assert/strict';
import {COLLAB_PROFILE_FACTORS,PROFILE_LEVELS} from '../../modules/core/ai-main-core.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import {createReadOnlyRuntime,READ_ONLY_CEILINGS} from '../src/collab-readonly.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
function fixture(model){
 let state=null;
 const store={read:async()=>structuredClone(state),commit:async(expected,next)=>{
  if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';
  state=structuredClone(next);return 'COMMITTED';
 }};
 return createReadOnlyRuntime({store,model,treeId:'tree',actorId:'actor'});
}
test('all nine profile preferences resolve to finite effective ceilings; L0 disables delegation',()=>{
 for(const level of PROFILE_LEVELS){
  const limits=resolveProfileFactors(level,READ_ONLY_CEILINGS);
  assert.ok(limits.maxAgentsPerTree<=16&&limits.maxConcurrentAgents<=4&&limits.treeTokenBudget<=100000);
  assert.ok(Object.values(limits).every(Number.isSafeInteger));
 }
 assert.equal(COLLAB_PROFILE_FACTORS.INF.treeTokenBudget,null);
 assert.equal(resolveProfileFactors('L0').maxAgentDepth,0);
 assert.equal(resolveProfileFactors('L0').maxChildAgents,0);
 assert.equal(resolveProfileFactors('L2').treeTokenBudget,80000);
 assert.throws(()=>resolveProfileFactors('L99'),{code:'COLLAB_FACTOR_INVALID'});
});
test('selected profile is captured and sent to model; L0 rejects child work and excessive budget',async()=>{
 const runtime=fixture(async({scope,maxChildren})=>{
  assert.equal(scope.profileLevel,'L0');assert.equal(maxChildren,0);
  return {result:'root',usedTokens:20,delegations:[{prompt:'no',budget:256}]};
 });
 await assert.rejects(runtime.create({prompt:'test',budget:513,profileLevel:'L0'}),{code:'COLLAB_INVALID_TASK'});
 const created=await runtime.create({prompt:'test',budget:512,profileLevel:'L0'});
 assert.equal(created.profileLevel,'L0');await runtime.runBatch({drain:true});
 assert.equal((await runtime.read()).agents.length,1);
});
test('bounded drain runs newly proposed children without extra user input and without tool rights',async()=>{
 const runtime=fixture(async({prompt})=>({result:prompt,usedTokens:10,delegations:prompt==='root'?[{prompt:'child',budget:500}]:[]}));
 await runtime.create({prompt:'root',budget:2000,profileLevel:'L2'});
 await runtime.runBatch({drain:true});
 const state=await runtime.read();assert.equal(state.agents.length,2);
 assert.ok(state.tasks.every(t=>t.state==='SUCCEEDED'));
 assert.ok(state.agents.every(a=>a.capabilities.length===0));
 assert.equal(parse('wps collab runtime create --prompt hi --budget 512 --profile L0').args.profile,'L0');
 assert.equal(parse('wps collab runtime run --tree-id tree --drain yes').args.drain,'yes');
});

test('owner Factor configuration narrows actual runtime limits, never raises profile or server ceiling',async()=>{
 const runtime=fixture(async()=>({result:'unused',usedTokens:1}));
 const requested={...resolveProfileFactors('L7'),maxAgentsPerTree:8,maxChildAgents:2,maxConcurrentAgents:6,treeTokenBudget:30000};
 const state=await runtime.create({prompt:'task',budget:20000,profileLevel:'L7',factorCeilings:requested});
 assert.equal(state.limits.maxAgentsPerTree,8);
 assert.equal(state.limits.maxChildAgents,2);
 assert.equal(state.limits.maxConcurrentAgents,4);
 assert.equal(state.limits.treeTokenBudget,30000);
 const l1=fixture(async()=>({result:'unused',usedTokens:1}));
 await assert.rejects(l1.create({prompt:'task',budget:16001,profileLevel:'L1',factorCeilings:requested}),{code:'COLLAB_INVALID_TASK'});
 await assert.rejects(l1.create({prompt:'task',budget:2000,profileLevel:'L1',factorCeilings:{...requested,unexpected:1}}),{code:'COLLAB_INVALID_TASK'});
});
