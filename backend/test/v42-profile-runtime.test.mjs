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
test('all nine profile preferences resolve to finite effective ceilings; L0 allows 1 subagent with no depth/child caps',()=>{
 for(const level of PROFILE_LEVELS){
  const limits=resolveProfileFactors(level,READ_ONLY_CEILINGS);
  assert.ok(limits.maxAgentsPerTree<=16&&limits.maxConcurrentAgents<=4&&limits.treeTokenBudget<=100000);
  assert.ok(Object.values(limits).every(v=>v===null||Number.isSafeInteger(v)));
  assert.equal(limits.maxAgentDepth,null);
  assert.equal(limits.maxChildAgents,null);
 }
 assert.equal(COLLAB_PROFILE_FACTORS.INF.treeTokenBudget,null);
 assert.equal(COLLAB_PROFILE_FACTORS.INF.maxSubagents,null);
 assert.deepEqual(PROFILE_LEVELS.slice(0,8).map(l=>resolveProfileFactors(l).maxSubagents),[1,2,4,8,16,32,64,128]);
 assert.equal(resolveProfileFactors('L0').maxSubagents,1);
 assert.equal(resolveProfileFactors('L0').maxAgentsPerTree,2);
 assert.equal(resolveProfileFactors('L0').maxAgentDepth,null);
 assert.equal(resolveProfileFactors('L0').maxChildAgents,null);
 assert.equal(resolveProfileFactors('L2').treeTokenBudget,80000);
 assert.throws(()=>resolveProfileFactors('L99'),{code:'COLLAB_FACTOR_INVALID'});
});
test('selected profile is captured and sent to model; L0 allows 1 subagent and enforces L0 token budget',async()=>{
 const runtime=fixture(async({scope,maxChildren,prompt})=>{
  assert.equal(scope.profileLevel,'L0');
  if(prompt==='test'){
   assert.equal(maxChildren,1);
   return {result:'root',usedTokens:20,delegations:[{prompt:'child1',budget:256},{prompt:'child2',budget:256}]};
  }
  return {result:'child-done',usedTokens:10,delegations:[]};
 });
 await assert.rejects(runtime.create({prompt:'test',budget:4097,profileLevel:'L0'}),{code:'COLLAB_INVALID_TASK'});
 const created=await runtime.create({prompt:'test',budget:1024,profileLevel:'L0'});
 assert.equal(created.profileLevel,'L0');await runtime.runBatch({drain:true});
 const state=await runtime.read();
 assert.equal(state.agents.length,2);
 assert.equal(state.totalSpawnedSubagents,1);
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
 const requested={...resolveProfileFactors('L7'),maxSubagents:7,maxAgentsPerTree:8,maxConcurrentAgents:6,treeTokenBudget:30000};
 const state=await runtime.create({prompt:'task',budget:20000,profileLevel:'L7',factorCeilings:requested});
 assert.equal(state.limits.maxSubagents,7);
 assert.equal(state.limits.maxAgentsPerTree,8);
 assert.equal(state.limits.maxAgentDepth,null);
 assert.equal(state.limits.maxChildAgents,null);
 assert.equal(state.limits.maxConcurrentAgents,4);
 assert.equal(state.limits.treeTokenBudget,30000);
 const l1=fixture(async()=>({result:'unused',usedTokens:1}));
 await assert.rejects(l1.create({prompt:'task',budget:16001,profileLevel:'L1',factorCeilings:requested}),{code:'COLLAB_INVALID_TASK'});
 await assert.rejects(l1.create({prompt:'task',budget:2000,profileLevel:'L1',factorCeilings:{...requested,unexpected:1}}),{code:'COLLAB_INVALID_TASK'});
});

test('claimed MCP runtime requires live verification and same command policy as owner',async()=>{
 const {createCommandCore}=await import('../../modules/command-core/index.mjs');
 const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 let calls=0,approvals=0;const agentSession=crypto.randomUUID(),remoteTask=crypto.randomUUID();
 const core=createCommandCore({actorId:'actor',storage,engine:{execute:async()=>assert.fail('no native writes')},
  locks:{request:async(_key,_opts,fn)=>fn({})},audit:()=>true,approve:async()=>{approvals++;return 'once'},
  collabApi:async(_op,_args,options)=>{assert.deepEqual(options.remote,{sessionId:agentSession,taskId:remoteTask});calls++;return {runtimeEnabled:true}}});
 const command='wps collab runtime run --tree-id '+crypto.randomUUID();
 const context={agentSession,remoteTask,remoteBudgetMs:10000,verifyRemote:async()=>true};
 assert.equal((await core.execute(command,{agentSession,remoteTask})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.execute(command,context)).status,'SUCCESS');assert.equal(calls,1);assert.equal(approvals,1);
 await core.setRule('wps collab runtime run','DENY');
 assert.equal((await core.execute(command,context)).error,'COMMAND_DENIED');assert.equal(calls,1);
});

test('remote store includes atomic claim CTE on both read and commit',async()=>{
 const {createSessionRuntimeStore}=await import('../src/collab-runtime-store.mjs');
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),remoteSessionId=crypto.randomUUID(),remoteTaskId=crypto.randomUUID();
 let calls=0;
 const store=createSessionRuntimeStore({query:async(sql,args)=>{
  assert.match(sql,/WITH claim AS MATERIALIZED/);assert.match(sql,/FOR SHARE OF s,t/);
  assert.deepEqual(args.slice(-3),[actorId,remoteSessionId,remoteTaskId]);calls++;
  return sql.includes('commit_session_tree')?[{status:'COLLAB_REMOTE_DENIED'}]:[{claimed:false,state:null}];
 },verifiedActorId:actorId,treeId,remoteSessionId,remoteTaskId,sessionHash:'a'.repeat(64),encryptionKey:'b'.repeat(64)});
 await assert.rejects(store.read(),{code:'COLLAB_REMOTE_DENIED'});
 assert.equal(await store.commit(-1,{mode:'READ_ONLY',actorId,id:treeId,revision:0,remoteSessionId,tasks:[]},{type:'TREE_CREATED'}),'COLLAB_REMOTE_DENIED');
 assert.equal(calls,2);
});
