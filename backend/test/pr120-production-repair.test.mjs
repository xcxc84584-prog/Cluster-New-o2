// PR #120 Production Repair integration suite (T08-T23).
// Covers admission queueing, slot recycling, cumulative meter preservation,
// concurrent budget top-up/reclaim, create idempotency, cooperative cancel &
// reconcile, renewable time guardrails, safe parser diagnostics, compact
// revisioned command catalog, and real PostgreSQL 16 DB022 verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withAuditFixtureLock} from './audit-fixture.mjs';
import {CHAT_POLICY,COLLAB_ADMISSION_POLICY,PROFILE_VERSION} from '../../modules/core/ai-main-core.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import * as tree from '../../modules/runtime/tree.mjs';
import {createBrowserRuntime} from '../src/collab-browser-runtime.mjs';
import {createAutonomousCollabCoordinator} from '../../modules/collab/autonomous-orchestrator.mjs';
import {createBrowserCollabRunner} from '../../modules/collab/agent-executor.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {createWps} from '../../modules/wps/index.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {parsePluginCommand} from '../../modules/plugin-core/gateway.mjs';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {collabRoute} from '../src/plugins/collab-api.mjs';
import {createSessionRuntimeStore} from '../src/collab-runtime-store.mjs';
import {createReadOnlyRuntime} from '../src/collab-readonly.mjs';
import {digest} from '../src/google-oauth.mjs';
import {profileSnapshot as realProfileSnapshot} from '../../modules/core/ai-profile.mjs';

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const rootDir=path.resolve(__dirname,'../..');
const TOKEN_A='A'.repeat(43),TOKEN_B='B'.repeat(43);
const COOKIE='__Host-cluster-o2='+TOKEN_A;
const COOKIE_B='__Host-cluster-o2='+TOKEN_B;

function sseResponse(events){
 const enc=new TextEncoder();
 return new Response(new ReadableStream({
  start(ctrl){
   for(const ev of events)ctrl.enqueue(enc.encode(`data: ${typeof ev==='string'?ev:JSON.stringify(ev)}\n\n`));
   ctrl.close();
  },
 }),{headers:{'Content-Type':'text/event-stream'}});
}

function makeInMemoryTreeStore(initial=null){
 let state=initial?structuredClone(initial):null;
 const ops=new Map();
 const createOps=new Map();
 return {
  get raw(){return state;},
  read:async()=>state?structuredClone(state):null,
  commit:async(expected,next,event,opId=crypto.randomUUID(),fpOverride=null)=>{
   const fp=fpOverride??JSON.stringify([expected,event?.type,next]);
   if(expected===-1){
    const key=next.actorId+':'+opId;
    if(createOps.has(key)){
     const prev=createOps.get(key);
     if(prev.fp!==fp)return 'IDEMPOTENCY_CONFLICT';
     return prev.treeId===next.id?'REPLAYED':'REPLAYED:'+prev.treeId;
    }
    createOps.set(key,{fp,treeId:next.id});
    state=structuredClone(next);
    return 'COMMITTED';
   }
   if(ops.has(opId))return ops.get(opId)===fp?'REPLAYED':'IDEMPOTENCY_CONFLICT';
   if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';
   state=structuredClone(next);
   ops.set(opId,fp);
   return 'COMMITTED';
  },
 };
}

async function makeMultiTreeDb(actor,{otherActors=[],ready=true}={}){
 const hashA=await digest(TOKEN_A),hashB=await digest(TOKEN_B);
 const actors=new Map([[hashA,actor]]);
 if(otherActors[0])actors.set(hashB,otherActors[0]);
 const trees=new Map();
 const createOps=new Map(); // actorId:opId -> {treeId, fp}
 const settledCalls=[];
 const session=async hash=>actors.get(hash)??null;
 const collabRuntime=({verifiedActorId,treeId})=>({
  read:async()=>{const s=trees.get(treeId);return s&&s.actorId===verifiedActorId?structuredClone(s):null;},
  commit:async(expected,next,event,opId=crypto.randomUUID(),fpOverride=null)=>{
   const fp=JSON.stringify(fpOverride??[expected,event?.type,next]);
   if(expected===-1){
    const ck=verifiedActorId+':'+opId;
    if(createOps.has(ck)){
     const prev=createOps.get(ck);
     if(prev.fp!==fp)return 'IDEMPOTENCY_CONFLICT';
     return prev.treeId===treeId?'REPLAYED':'REPLAYED:'+prev.treeId;
    }
    createOps.set(ck,{treeId,fp});
    trees.set(treeId,structuredClone(next));
    return 'COMMITTED';
   }
   const cur=trees.get(treeId);
   if(!cur||cur.actorId!==verifiedActorId)return 'COLLAB_TREE_NOT_FOUND';
   if(cur.revision!==expected)return 'STATE_CONFLICT';
   trees.set(treeId,structuredClone(next));
   return 'COMMITTED';
  },
 });
 return {
  trees,
  settledCalls,
  db:{
   session,
   recordSystemEvent:async()=>{},
   collabReady:async()=>ready,
   collabAutonomousReady:async()=>ready,
   collabRenewableReady:async()=>ready,
   collabRepairReady:async()=>ready,
   collabRuntime,
   settleCollabReadyChatWork:async args=>{settledCalls.push(args);return true;},
   renewCollabChatWork:async()=>true,
  },
 };
}

function makePost(pathName,body,cookie=COOKIE){
 return new Request('https://cluster.test'+pathName,{
  method:'POST',
  headers:{Origin:'https://cluster.test',Cookie:cookie,'Content-Type':'application/json'},
  body:JSON.stringify(body),
 });
}

// T08/T09/T11: 4-slot admission reserve, WAITING_RESOURCE queue, cross-actor isolation.
test('T08/T09/T11: actor 4-slot cap reserves 1 slot for outer Chat, queues Collab waves, and isolates second actor',async()=>{
 const actorA={id:crypto.randomUUID(),kind:'member'};
 const actorB={id:crypto.randomUUID(),kind:'member'};
 const activeByActor=new Map();
 const maxSeenByActor=new Map();
 const hashA=await digest(TOKEN_A),hashB=await digest(TOKEN_B);
 const makeChatDb=()=>({
  session:async h=>h===hashB?actorB:h===hashA?actorA:null,
  recordSystemEvent:async()=>{},
  chatUsage:async()=>0,
  beginChatRound:async({actor:aid,snapshot,maxActive=4})=>{
   const cur=activeByActor.get(aid)||0;
   if(cur>=maxActive)return {decision:'AI_TASK_BUSY',admissionVersion:2,activeRounds:cur,readyTasks:2,recoveredUnknown:0};
   activeByActor.set(aid,cur+1);
   maxSeenByActor.set(aid,Math.max(maxSeenByActor.get(aid)||0,cur+1));
   return {decision:'OK',snapshot,remainingMs:60000};
  },
  finishChatRound:async({actor:aid})=>{
   activeByActor.set(aid,Math.max(0,(activeByActor.get(aid)||1)-1));
   return true;
  },
 });
 // Use chatRoute directly: Collab uses maxActive = 3 (4 - outerChatReserve=1).
 const chatDb=makeChatDb();
 let inFlight=0;
 const baseChat=(actor,extra={})=>({
  op:'stream',actorId:actor.id,requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),
  model:'luna',modelId:'gpt-6-luna',key:'sk-fixture-secret',tools:false,
  messages:[{role:'user',content:'hi'}],contexts:[],round:1,
  profileVersion:PROFILE_VERSION,profileLevel:'INF',...extra,
 });
 const env={};
 const countOk=async()=>Response.json({input_tokens:10});
 const streamOk=async()=>{
  inFlight++;
  await new Promise(r=>setTimeout(r,20));
  inFlight--;
  return sseResponse([
   {type:'response.output_text.delta',delta:'ok'},
   {type:'response.completed',response:{output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'ok',annotations:[]}]}],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}},
  ]);
 };
 const fetcher=async url=>url.includes('input_tokens')?countOk():streamOk();

 // Pre-occupy 3 Collab slots for actorA.
 assert.equal(COLLAB_ADMISSION_POLICY.outerChatReserve,1);
 const seenMax=[];
 const dbWithTrack={
  ...chatDb,
  beginChatRound:async args=>{
   seenMax.push(args.maxActive);
   return chatDb.beginChatRound(args);
  },
 };
 activeByActor.set(actorA.id,3);
 // 4th Collab call must receive 429 AI_TASK_BUSY (reserving the 4th slot for outer Chat).
 const collab4=await chatRoute(makePost('/api/v1/chat',baseChat(actorA),COOKIE),env,dbWithTrack,{fetcher,collabBudget:5000});
 assert.equal(collab4.status,429);
 const collab4Body=await collab4.json();
 assert.equal(collab4Body.error.code,'AI_TASK_BUSY');
 assert.equal(collab4Body.error.diagnostic.resource_state,'WAITING_RESOURCE');
 assert.equal(collab4Body.error.diagnostic.admission_schema_version,2);assert.equal(collab4Body.error.diagnostic.active_rounds,3);assert.equal(collab4Body.error.diagnostic.ready_tasks,2);
 assert.equal(seenMax[0],3);

 // Outer Chat for actorA STILL succeeds using the reserved 4th slot!
 const outerChat=await chatRoute(makePost('/api/v1/chat',baseChat(actorA),COOKIE),env,dbWithTrack,{fetcher});
 assert.equal(outerChat.status,200);
 await outerChat.text();
 assert.equal(seenMax[1],4);

 // Second actor B is completely isolated from actor A's saturated slots.
 const bRes=await chatRoute(makePost('/api/v1/chat',baseChat(actorB),COOKIE_B),env,dbWithTrack,{fetcher,collabBudget:5000});
 assert.equal(bRes.status,200);
 await bRes.text();
 activeByActor.set(actorA.id,0);

 // Browser runner queues concurrent retries when backend returns 429 AI_TASK_BUSY.
 const now=Date.now(),treeId=crypto.randomUUID(),roomId=crypto.randomUUID();
 const lim=resolveProfileFactors('INF');
 let st=tree.newTree({treeId,rootId:'main',actorId:actorA.id,values:lim,tokenBudget:50000,capabilities:['read'],deadline:now+60000,now});
 st.mode='AUTONOMOUS';st.originRoomId=roomId;st.profileLevel='INF';st.createdAt=now;
 st=tree.createTask(st,{expected:st.revision,agentId:'main',taskId:crypto.randomUUID(),prompt:'q',now}).state;
 const store=makeInMemoryTreeStore(st);
 const rt=createBrowserRuntime({store,actorId:actorA.id,treeId});
 const waits=[];
 let modelCalls=0;
 const api=async(input)=>{
  if(input.op==='inspect')return {tree:await store.read()};
  if(input.op==='claim')return rt.claim();
  if(input.op==='verify')return rt.verify(input.scope);
  if(input.op==='renew')return rt.renew(input.scope);
  if(input.op==='model'){
   modelCalls++;
   if(modelCalls===1){
    return new Response(JSON.stringify({error:{code:'AI_TASK_BUSY',diagnostic:{retry_after_ms:15}}}),{status:429,headers:{'Content-Type':'application/json'}});
   }
   await rt.beginModel(input.scope,input.body);
   await rt.markModelSubmitted(input.scope,input.body);
   await rt.finishModel(input.scope,input.body,'COMPLETE',{input_tokens:10,output_tokens:5,total_tokens:15});
   return sseResponse([{choices:[{delta:{content:'queued-ok'},finish_reason:'stop'}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}},'[DONE]']);
  }
  if(input.op==='complete')return rt.complete(input.scope,input);
  throw Error('unexpected '+input.op);
 };
 const runner=createBrowserCollabRunner({
  actorId:actorA.id,roomId,config:{model:'luna',modelId:'gpt-6-luna',key:'sk-fixture'},
  api,tool:async()=>({status:'SUCCESS'}),
  profileSnapshot:realProfileSnapshot,
  onEvent:e=>{if(e.type==='resourceWait')waits.push(e);},
 });
 const out=await runner.run(treeId);
 assert.equal(out.executionStatus,'SUCCEEDED');
 assert.equal(modelCalls,2);
 assert.ok(waits.some(w=>w.code==='AI_TASK_BUSY'));
});

// T10: Round 1 succeeds (6703), Round 2 preflight fails -> meter preserved & NOT_SUBMITTED; mid-stream drop -> UNKNOWN.
test('T10: cumulative meter preserves 6703 confirmed tokens across pre-submit rejection and mid-stream drop',async()=>{
 // Case A: pre-submit COLLAB_BUDGET_EXCEEDED
 let round=0;
 const checkpointsA=[];
 const linkerA=createChatLinker({
  request:async()=>{
   round++;
   if(round===1){
    return sseResponse([
     {choices:[{delta:{tool_calls:[{index:0,id:'c1',type:'function',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}}]},finish_reason:'tool_calls'}]},
     {usage:{prompt_tokens:6000,completion_tokens:703,total_tokens:6703},choices:[]},
     '[DONE]',
    ]);
   }
   return new Response(JSON.stringify({error:{code:'COLLAB_BUDGET_EXCEEDED',diagnostic:{denied_reason:'TREE_BUDGET_EXHAUSTED'}}}),{status:429,headers:{'Content-Type':'application/json'}});
  },
  tool:async()=>({status:'SUCCESS',result:{engine:'WPS'}}),
 });
 let errA=null;
 try{
  await linkerA.run({
   config:{model:'luna',modelId:'gpt-6-luna',key:'sk-fixture'},
   messages:[{role:'user',text:'test'}],runId:crypto.randomUUID(),
   signal:new AbortController().signal,emit:()=>{},checkpoint:async cp=>{checkpointsA.push(cp);},publish:async()=>{},getOutput:()=>'',
  });
 }catch(e){errA=e;}
 assert.equal(errA?.code,'COLLAB_BUDGET_EXCEEDED');
 const meterA=checkpointsA.at(-1)?.meter;
 assert.equal(meterA.totalTokens,6703);
 assert.equal(meterA.confirmedTotalTokens,6703);
 assert.equal(meterA.lastRoundUsageState,'NOT_SUBMITTED');
 assert.equal(meterA.hasUnknownUsage,false);

 // Case B: Round 2 mid-stream drop (STREAM_INTERRUPTED) keeps confirmedTotalTokens=6703, marks hasUnknownUsage=true.
 round=0;
 const checkpointsB=[];
 const linkerB=createChatLinker({
  request:async()=>{
   round++;
   if(round===1){
    return sseResponse([
     {choices:[{delta:{tool_calls:[{index:0,id:'c2',type:'function',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}}]},finish_reason:'tool_calls'}]},
     {usage:{prompt_tokens:6000,completion_tokens:703,total_tokens:6703},choices:[]},
     '[DONE]',
    ]);
   }
   return sseResponse([{choices:[{delta:{content:'partial'}}]}]); // no finish_reason, no [DONE]
  },
  tool:async()=>({status:'SUCCESS',result:{engine:'WPS'}}),
 });
 let errB=null;
 try{
  await linkerB.run({
   config:{model:'luna',modelId:'gpt-6-luna',key:'sk-fixture'},
   messages:[{role:'user',text:'test'}],runId:crypto.randomUUID(),
   signal:new AbortController().signal,emit:()=>{},checkpoint:async cp=>{checkpointsB.push(cp);},publish:async()=>{},getOutput:()=>'',
  });
 }catch(e){errB=e;}
 assert.ok(errB);
 const meterB=checkpointsB.at(-1)?.meter;
 assert.equal(meterB.confirmedTotalTokens,6703);
 assert.equal(meterB.hasUnknownUsage,true);
 assert.equal(meterB.lastRoundUsageState,'UNKNOWN');
});

// T12/T13/T14: top-up CAS, PARENT_PENDING_MODEL deferral, settled reclaim (incl. Root/Main), unknown NOT reclaimed.
test('T12/T13/T14: budget top-up preserves parent reserve, defers on PARENT_PENDING_MODEL, reclaims settled children idempotently, and never reclaims unknown reserves',async()=>{
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),roomId=crypto.randomUUID();
 const now=Date.now();
 const lim=resolveProfileFactors('L2');
 let s=tree.newTree({treeId,rootId:'main',actorId,values:lim,tokenBudget:20000,capabilities:['read','write'],deadline:now+60000,now});
 s.mode='AUTONOMOUS';s.originRoomId=roomId;s.profileLevel='L2';s.createdAt=now;
 s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'settled-child',capabilities:['read'],budget:8000,now}).state;
 s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'unknown-child',capabilities:['read'],budget:4000,now}).state;
 s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'active-child',capabilities:['read'],budget:3000,now}).state;
 // Root has 20000 - 8000 - 4000 - 3000 = 5000 unallocated.
 s=tree.createTask(s,{expected:s.revision,agentId:'main',taskId:'t-main',prompt:'root',now}).state;
 s=tree.createTask(s,{expected:s.revision,agentId:'settled-child',taskId:'t-settled',prompt:'done',now}).state;
 s=tree.createTask(s,{expected:s.revision,agentId:'unknown-child',taskId:'t-unk',prompt:'unk',now}).state;
 s=tree.createTask(s,{expected:s.revision,agentId:'active-child',taskId:'t-active',prompt:'work',now}).state;
 // Mark settled-child SUCCEEDED with 1500 used (6500 unused).
 s.tasks.find(t=>t.id==='t-settled').state='SUCCEEDED';
 s.agents.find(a=>a.id==='settled-child').used=1500;
 // Mark unknown-child FAILED with UNKNOWN_OUTCOME (must NOT be reclaimed!).
 const tUnk=s.tasks.find(t=>t.id==='t-unk');
 tUnk.state='FAILED';tUnk.errorCode='UNKNOWN_OUTCOME';tUnk.reconciliationRequired=true;
 // Mark main RUNNING with pendingModel PREPARED -> sibling top-up gets PARENT_PENDING_MODEL.
 const tMain=s.tasks.find(t=>t.id==='t-main');
 tMain.state='RUNNING';tMain.fence=1;tMain.expiresAt=now+60000;tMain.modelRunId=crypto.randomUUID();tMain.modelRound=0;
 tMain.pendingModel={requestId:crypto.randomUUID(),round:1,phase:'PREPARED'};
 // Mark active-child RUNNING with pendingModel PREPARED.
 const tAct=s.tasks.find(t=>t.id==='t-active');
 tAct.state='RUNNING';tAct.fence=1;tAct.expiresAt=now+60000;tAct.modelRunId=crypto.randomUUID();tAct.modelRound=0;
 tAct.pendingModel={requestId:crypto.randomUUID(),round:1,phase:'PREPARED'};

 const store=makeInMemoryTreeStore(s);
 const rt=createBrowserRuntime({store,actorId,treeId});
 const activeScope={taskId:'t-active',agentId:'active-child',fence:1,generation:1};
 const activeReq={requestId:tAct.pendingModel.requestId,round:1,taskId:tAct.modelRunId,roomId:treeId,profileLevel:'L2'};
 let diag1=null;
 await rt.topUpPreparedModel(activeScope,activeReq,{inputTokens:3500,outputCap:2000,onDiagnostic:d=>{diag1=d;}});
 assert.equal(diag1.defer_reason,'PARENT_PENDING_MODEL');
 assert.equal(diag1.denied_reason,'PARENT_PENDING_MODEL');
 // Settled-child WAS reclaimed (6500), unknown-child was NOT (still 4000!).
 let after1=await store.read();
 assert.equal(after1.agents.find(a=>a.id==='settled-child').budget,1500);
 assert.equal(after1.agents.find(a=>a.id==='unknown-child').budget,4000);
 assert.equal(after1.agents.find(a=>a.id==='main').budget,20000); // conserved

 // Replaying reclaim on settled-child returns replayed=true, reclaimed=0.
 const rep=tree.reclaimUnusedBudget(after1,{expected:after1.revision,childAgentId:'settled-child',operationId:'reclaim-op-1',now});
 assert.equal(rep.reclaimed,0);

 // Clear main's pendingModel and verify active-child can now borrow while preserving parent reserve.
 delete after1.tasks.find(t=>t.id==='t-main').pendingModel;
 const store2=makeInMemoryTreeStore(after1);
 const rt2=createBrowserRuntime({store:store2,actorId,treeId});
 let diag2=null;
 const eff=await rt2.topUpPreparedModel(activeScope,activeReq,{inputTokens:3500,outputCap:2000,onDiagnostic:d=>{diag2=d;}});
 assert.ok(eff>=3500+CHAT_POLICY.minOutputTokens);
 assert.ok(diag2.granted_extra>0);
 assert.equal(diag2.parent_reserve,3500+CHAT_POLICY.minOutputTokens);
 const after2=await store2.read();
 assert.equal(after2.tokenBudget,20000);
 assert.equal(after2.agents.find(a=>a.id==='main').budget,20000);
 assert.equal(after2.agents.find(a=>a.id==='unknown-child').budget,4000);

 // When parent has pendingModel AND free < need, topUpPreparedModel must fail fast (never defer and re-count).
 const sTight=structuredClone(after2);
 const tMainTight=sTight.tasks.find(t=>t.id==='t-main');
 tMainTight.pendingModel={requestId:crypto.randomUUID(),round:1,phase:'PREPARED'};
 const storeTight=makeInMemoryTreeStore(sTight);
 const rtTight=createBrowserRuntime({store:storeTight,actorId,treeId});
 let diagTight=null;
 await rtTight.topUpPreparedModel(activeScope,activeReq,{inputTokens:25000,outputCap:2000,onDiagnostic:d=>{diagTight=d;}});
 assert.equal(diagTight.defer_reason,undefined);
 assert.ok(['UNCONFIRMED_CHILD_RESERVE','TREE_BUDGET_EXHAUSTED','PARENT_RESERVE_PROTECTED'].includes(diagTight.denied_reason));
});

// T15: runtime.create atomic idempotency across retries, conflicts, and actors.
test('T15: collabRoute runtime.create enforces idempotent replay, 409 conflict on changed params, and actor isolation',async()=>{
 const actorA={id:crypto.randomUUID(),kind:'member'};
 const actorB={id:crypto.randomUUID(),kind:'member'};
 const {db}=await makeMultiTreeDb(actorA,{otherActors:[actorB]});
 const roomId=crypto.randomUUID(),opId=crypto.randomUUID();
 const body={op:'create',actorId:actorA.id,mode:'AUTONOMOUS',originRoomId:roomId,prompt:'build',budget:10000,profileLevel:'INF',operationId:opId};

 const r1=await collabRoute(makePost('/api/v1/collab',body,COOKIE),{},db);
 assert.equal(r1.status,201);
 const j1=await r1.json();
 assert.equal(j1.replayed,false);

 // Same actor + same operationId + same params => HTTP 200 with original tree.id and replayed:true
 const r2=await collabRoute(makePost('/api/v1/collab',body,COOKIE),{},db);
 assert.equal(r2.status,200);
 const j2=await r2.json();
 assert.equal(j2.replayed,true);
 assert.equal(j2.tree.id,j1.tree.id);

 // Same actor + same operationId + different prompt => 409 IDEMPOTENCY_CONFLICT
 const r3=await collabRoute(makePost('/api/v1/collab',{...body,prompt:'different'},COOKIE),{},db);
 assert.equal(r3.status,409);
 assert.equal((await r3.json()).error,'IDEMPOTENCY_CONFLICT');

 // Different actor using same operationId => isolated, creates its own tree!
 const r4=await collabRoute(makePost('/api/v1/collab',{...body,actorId:actorB.id},COOKIE_B),{},db);
 assert.equal(r4.status,201);
 const j4=await r4.json();
 assert.notEqual(j4.tree.id,j1.tree.id);
});

// T16/T17: cooperative stop/cancel/terminate on RUNNING tasks, post-commit settlement, reconcile, stale fence rejection.
test('T16/T17: cooperative stop/cancel/terminate returns HTTP 200, settles post-commit READY slots, isolates unknown outcomes, and reports accurate collect()',async()=>{
 const actor={id:crypto.randomUUID(),kind:'member'};
 const {db,trees,settledCalls}=await makeMultiTreeDb(actor);
 const roomId=crypto.randomUUID();
 const created=await (await collabRoute(makePost('/api/v1/collab',{op:'create',actorId:actor.id,mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:30000,profileLevel:'INF'},COOKIE),{},db)).json();
 const treeId=created.tree.id;
 const rt=createBrowserRuntime({store:db.collabRuntime({verifiedActorId:actor.id,treeId}),actorId:actor.id,treeId});
 const claimed=await rt.claim();
 const rootTaskId=claimed.scope.taskId;
 const modelReq={requestId:crypto.randomUUID(),round:1,taskId:claimed.scope.modelRunId,roomId:treeId,profileLevel:'INF'};
 await rt.beginModel(claimed.scope,modelReq);
 await rt.markModelSubmitted(claimed.scope,modelReq);
 await rt.finishModel(claimed.scope,modelReq,'READY',{input_tokens:20,output_tokens:10,total_tokens:30});

 // Spawn a child task (QUEUED) so we can verify cancel+reconcile keeps tree live for STALE_FENCING_TOKEN check.
 const spawned=await (await collabRoute(makePost('/api/v1/collab',{op:'spawn',actorId:actor.id,treeId,prompt:'child',budget:5000},COOKIE),{},db)).json();

 // Cooperative cancel on RUNNING task returns HTTP 200 (never 409 dead-end).
 const cancelRes=await collabRoute(makePost('/api/v1/collab',{op:'cancel',actorId:actor.id,treeId,taskId:rootTaskId,reason:'USER_ABORT'},COOKIE),{},db);
 assert.equal(cancelRes.status,200);
 const cancelJson=await cancelRes.json();
 assert.equal(cancelJson.cancelRequested,true);
 assert.equal(cancelJson.reconciliationRequired,true);
 assert.deepEqual(cancelJson.runningTasks,[rootTaskId]);

 // Reconcile unsubmitted RUNNING task while tree is STILL live -> CONFIRMED_CANCELLED with POST-COMMIT fence/generation in settleCollabReadyChatWork!
 const recRes=await collabRoute(makePost('/api/v1/collab',{op:'reconcile',actorId:actor.id,treeId,taskId:rootTaskId,confirmedStopped:true},COOKIE),{},db);
 assert.equal(recRes.status,200);
 const recJson=await recRes.json();
 assert.equal(recJson.reconciliationStatus,'CONFIRMED_CANCELLED');
 assert.equal(recJson.outcome,'CANCELLED');
 assert.equal(settledCalls.length,1);
 assert.equal(settledCalls[0].scope.fence,recJson.fence);
 assert.equal(settledCalls[0].scope.generation,recJson.generation);
 assert.equal(settledCalls[0].targetState,'CANCELLED');

 // Stale fence renew on live tree must fail with STALE_FENCING_TOKEN.
 await assert.rejects(()=>rt.renew(claimed.scope),{code:'STALE_FENCING_TOKEN'});

 // Cooperative stop cancels remaining QUEUED child and stops tree cleanly.
 const stopRes=await collabRoute(makePost('/api/v1/collab',{op:'stop',actorId:actor.id,treeId},COOKIE),{},db);
 assert.equal(stopRes.status,200);
 const stopJson=await stopRes.json();
 assert.equal(stopJson.cancelRequested,true);
 assert.equal(stopJson.stopped,true);
 assert.ok(stopJson.cancelled.includes(spawned.taskId));

 // Submitted unknown task reconciles to UNKNOWN_OUTCOME_ISOLATED and shows in collect().unconfirmedTaskIds.
 const c2=await (await collabRoute(makePost('/api/v1/collab',{op:'create',actorId:actor.id,mode:'AUTONOMOUS',originRoomId:roomId,prompt:'unk',budget:10000,profileLevel:'INF'},COOKIE),{},db)).json();
 const rt2=createBrowserRuntime({store:db.collabRuntime({verifiedActorId:actor.id,treeId:c2.tree.id}),actorId:actor.id,treeId:c2.tree.id});
 const cl2=await rt2.claim();
 const mr2={requestId:crypto.randomUUID(),round:1,taskId:cl2.scope.modelRunId,roomId:c2.tree.id,profileLevel:'INF'};
 await rt2.beginModel(cl2.scope,mr2);
 await rt2.markModelSubmitted(cl2.scope,mr2);
 const rec2=await (await collabRoute(makePost('/api/v1/collab',{op:'reconcile',actorId:actor.id,treeId:c2.tree.id,taskId:cl2.scope.taskId,confirmedStopped:true},COOKIE),{},db)).json();
 assert.equal(rec2.reconciliationStatus,'UNKNOWN_OUTCOME_ISOLATED');
 assert.equal(rec2.outcome,'FAILED');

 const coord=createAutonomousCollabCoordinator({store:db.collabRuntime({verifiedActorId:actor.id,treeId:c2.tree.id}),executor:null});
 const col=await coord.collect({callerAgentId:cl2.scope.agentId,taskIds:[cl2.scope.taskId]});
 assert.deepEqual(col.unconfirmedTaskIds,[cl2.scope.taskId]);
 assert.equal(col.collabCompleted,false);
 assert.equal(col.executionStatus,'RECONCILIATION_REQUIRED');
 assert.equal(col.tasks[cl2.scope.taskId].reconciliationStatus,'UNKNOWN_OUTCOME_ISOLATED');
 assert.ok(trees.has(c2.tree.id));
});

// T18: renewable work horizon advances on progress (>14 min), stops on cancelRequested while finishModel settles.
test('T18: renewable work horizon advances past 14 min on progress, stops advancing on cancelRequested, and allows in-flight finishModel',async()=>{
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),roomId=crypto.randomUUID();
 let now=1_700_000_000_000;
 const clock=()=>now;
 const lim=resolveProfileFactors('INF');
 let s=tree.newTree({treeId,rootId:'main',actorId,values:lim,tokenBudget:10000,capabilities:['read'],deadline:now+12*60*1000,now});
 s.mode='AUTONOMOUS';s.originRoomId=roomId;s.profileLevel='INF';s.createdAt=now;s.renewableTime=true;
 s=tree.createTask(s,{expected:s.revision,agentId:'main',taskId:'t1',prompt:'long',now}).state;
 const store=makeInMemoryTreeStore(s);
 const rt=createBrowserRuntime({store,actorId,treeId,clock});
 const c1=await rt.claim();
 const d0=c1.workDeadline;
 const stepMs=Math.max(1000,Math.floor(lim.leaseSeconds*500));
 // Heartbeat-only renewals within horizon MUST NOT extend workDeadline.
 now+=stepMs;
 await rt.renew(c1.scope);
 assert.equal((await store.read()).deadline,d0,'heartbeat-only must not extend workDeadline');
 // Advance >14 min via periodic valid progress events (INF window is 12 min, lease is 60s).
 let d1=d0,mrLast=null;
 for(let round=1;round<=10;round++){
  for(let k=0;k<3;k++){now+=stepMs;await rt.renew(c1.scope);}
  const mr={requestId:crypto.randomUUID(),round,taskId:c1.scope.modelRunId,roomId:treeId,profileLevel:'INF'};
  await rt.beginModel(c1.scope,mr);
  await rt.markModelSubmitted(c1.scope,mr);
  mrLast=mr;
  if(round<10){
   await rt.finishModel(c1.scope,mr,'READY',{input_tokens:10,output_tokens:5,total_tokens:15});
  }
  d1=(await store.read()).deadline;
 }
 assert.ok(d1>d0,'Progress event must extend deadline');
 assert.ok(now-s.createdAt>14*60*1000,'Elapsed runtime with progress must exceed 14 minutes');
 assert.ok(d1-s.createdAt>14*60*1000,'Work horizon must exceed legacy 14-minute cap');

 // Request cancel while model is in-flight; deadline must NOT advance during finishModel, yet finishModel succeeds!
 const cur=await store.read();
 const stopped=tree.requestStopTree(cur,{expected:cur.revision,now,reason:'USER_STOPPED'});
 await store.commit(cur.revision,stopped.state,stopped.event);
 now+=Math.min(30*1000,stepMs);
 await rt.finishModel(c1.scope,mrLast,'READY',{input_tokens:30,output_tokens:20,total_tokens:50});
 const after=await store.read();
 assert.equal(after.deadline,d1,'cancelRequested must prevent deadline advance');
 assert.equal(after.agents[0].used,9*15+50);

 // Heartbeat-only tree without progress MUST expire at its original deadline.
 const t2=crypto.randomUUID();
 let s2=tree.newTree({treeId:t2,rootId:'main',actorId,values:lim,tokenBudget:10000,capabilities:['read'],deadline:now+15*60*1000,now});
 s2.mode='AUTONOMOUS';s2.originRoomId=roomId;s2.profileLevel='INF';s2.createdAt=now;s2.renewableTime=true;
 s2=tree.createTask(s2,{expected:s2.revision,agentId:'main',taskId:'t2',prompt:'idle',now}).state;
 const store2=makeInMemoryTreeStore(s2);
 const rt2=createBrowserRuntime({store:store2,actorId,treeId:t2,clock});
 const c2=await rt2.claim();
 const idleDeadline=c2.workDeadline;
 now=idleDeadline+1;
 await assert.rejects(()=>rt2.renew(c2.scope),{code:'COLLAB_TASK_EXPIRED'});
});

// T19/T20: safe diagnostics on MODE_NOT_IMPLEMENTED / PLUGIN_INVALID_ARGUMENTS, compact/scoped/revisioned command.list, repeat dedup.
test('T19/T20: parser emits safe diagnostics without raw values, command.list is revisioned/scoped/compact, and linker suppresses duplicate catalog queries',async()=>{
 assert.throws(()=>parse('wps collab runtime create --prompt "secret-value" --budget 1000 --bogus leaked'),err=>{
  assert.equal(err.code,'INVALID_ARGUMENT');
  assert.equal(err.diagnostic.reason_code,'INVALID_FLAG');
  assert.ok(!JSON.stringify(err.diagnostic).includes('leaked'));
  assert.ok(!JSON.stringify(err.diagnostic).includes('secret-value'));
  return true;
 });
 assert.throws(()=>parse('wps unknownfoo bar'),err=>{
  assert.equal(err.code,'UNKNOWN_COMMAND');
  assert.ok(err.diagnostic?.command_path);
  return true;
 });
 assert.throws(()=>parsePluginCommand('imagine generate --unknown-flag supersecret'),err=>{
  assert.equal(err.code,'PLUGIN_INVALID_ARGUMENTS');
  assert.equal(err.diagnostic.reason_code,'UNKNOWN_FLAG');
  assert.ok(!JSON.stringify(err.diagnostic).includes('supersecret'));
  return true;
 });

 // Scoped compact command.list
 const wps=createWps({permissions:{get:async()=>({R:'A',W:'A',X:'A',D:'A'})},mounts:{list:async()=>[],capability:async()=>{throw Error('unused');}}});
 const compactOut=await wps.execute(
  {action:'command.list',command:'wps direct command list',args:{}},
  {guard:()=>{},settings:{limitMiB:8},catalogCompact:true,policyRevision:7,chatAgent:{treeId:'tr-1',capabilities:['read']}}
 );
 assert.equal(compactOut.compact,true);
 assert.ok(compactOut.catalogRevision.startsWith('cat-v1:7:agent:read:'));
 assert.ok(Array.isArray(compactOut.roots)&&compactOut.roots.length>0);
 assert.equal(compactOut.total,compactOut.commands.length);
 assert.ok(compactOut.commands.some(c=>c.command==='web search'));
 assert.ok(compactOut.commands.every(c=>typeof c.command==='string'&&c.usage===undefined&&c.description===undefined));
 assert.ok(!compactOut.commands.some(c=>c.command==='imagine generate'));
 assert.ok(!compactOut.commands.some(c=>c.command.startsWith('wps collab remote-')));
 assert.ok(!compactOut.commands.some(c=>c.command==='wps collab runtime create'));
 const detailOut=await wps.execute(
  {action:'command.list',command:'wps direct command list --root web --query search --limit 10 --offset 0',args:{root:'web',query:'search',limit:'10',offset:'0'}},
  {guard:()=>{},settings:{limitMiB:8},catalogCompact:true,policyRevision:7,chatAgent:{treeId:'tr-1',capabilities:['read']}}
 );
 assert.ok(!detailOut.compact);
 const webSearchDetail=detailOut.commands.find(c=>c.command==='web search');
 assert.ok(webSearchDetail&&typeof webSearchDetail.usage==='string'&&webSearchDetail.description);

 // Repeat identical command.list query dedup inside linker.mjs
 let toolCalls=0,round=0;
 const linker=createChatLinker({
  request:async body=>{
   round++;
   if(round<=2){
    return sseResponse([
     {choices:[{delta:{tool_calls:[{index:0,id:'cat-'+round,type:'function',function:{name:'wps',arguments:'{"command":"wps direct command list --root imagine"}'}}]},finish_reason:'tool_calls'}]},
     {usage:{prompt_tokens:10,completion_tokens:5},choices:[]},
     '[DONE]',
    ]);
   }
   const toolMsg=JSON.parse(body.messages.at(-1).content);
   assert.equal(toolMsg.unchanged,true);
   return sseResponse([{choices:[{delta:{content:'done'},finish_reason:'stop'}]},{usage:{prompt_tokens:10,completion_tokens:5}},'[DONE]']);
  },
  tool:async()=>{toolCalls++;return {status:'SUCCESS',result:{commands:[{command:'imagine generate'}],catalogRevision:'cat-v1:1:full:1'}};},
 });
 await linker.run({
  config:{model:'luna',modelId:'gpt-6-luna',key:'sk-fixture'},
  messages:[{role:'user',text:'list'}],runId:crypto.randomUUID(),
  signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>'',
 });
 assert.equal(toolCalls,1,'Identical command.list query must be deduplicated within a task');
});

// T21: cache tokens are an input subset (never double-counted), unknown usage stays null, zero key leak.
test('T21: cache tokens are not double-counted and missing usage stays null (never 0)',async()=>{
 const events=[];
 const linker=createChatLinker({
  request:async()=>sseResponse([
   {choices:[{delta:{content:'hello'},finish_reason:'stop'}]},
   {usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:60},completion_tokens:25,total_tokens:125}},
   '[DONE]',
  ]),
  tool:async()=>({status:'SUCCESS'}),
 });
 await linker.run({
  config:{model:'luna',modelId:'gpt-6-luna',key:'sk-top-secret-key'},
  messages:[{role:'user',text:'hi'}],runId:crypto.randomUUID(),
  signal:new AbortController().signal,emit:e=>events.push(e),publish:async()=>{},getOutput:()=>'',
 });
 const usageEvent=events.find(e=>e.type==='usage');
 assert.equal(usageEvent.usage.input,100);
 assert.equal(usageEvent.usage.output,25);
 assert.equal(usageEvent.usage.total,125);
 assert.equal(usageEvent.usage.cached,60);
 assert.ok(!JSON.stringify(events).includes('sk-top-secret-key'));

 // Missing usage must remain null, never 0.
 const checkpointsNoUsage=[];
 const linker2=createChatLinker({
  request:async()=>sseResponse([{choices:[{delta:{content:'hi'},finish_reason:'stop'}]},'[DONE]']),
  tool:async()=>({status:'SUCCESS'}),
 });
 await linker2.run({
  config:{model:'luna',modelId:'gpt-6-luna',key:'sk-top-secret-key'},
  messages:[{role:'user',text:'hi'}],runId:crypto.randomUUID(),
  signal:new AbortController().signal,emit:()=>{},checkpoint:async cp=>{checkpointsNoUsage.push(cp);},publish:async()=>{},getOutput:()=>'',
 });
 const meter2=checkpointsNoUsage.at(-1)?.meter;
 assert.equal(meter2.totalTokens,null);
 assert.equal(meter2.hasUnknownUsage,true);
});

// T23: Real PostgreSQL 16 DB022 verification (idempotent create, cross-mode lock, cancelRequested deadline guard, settle_ready_chat_work, zero worker table grants).
test('T23: PostgreSQL 16 DB022/DB023 repair migrations, round admission, idempotency, settlement, and Worker isolation',{skip:!process.env.O2_TEST_PG_URL},async()=>{
 const {Client}=await import('pg');
 const admin=new Client({connectionString:process.env.O2_TEST_PG_URL});
 const fixture='pr120_ci_'+crypto.randomUUID().replaceAll('-','');
 await admin.connect();
 let a=null,b=null,created=false;
 try{
  await admin.query('CREATE DATABASE '+fixture);
  created=true;
  const conn=new URL(process.env.O2_TEST_PG_URL);
  conn.pathname='/'+fixture;
  a=new Client({connectionString:conn.href});
  b=new Client({connectionString:conn.href});
  await Promise.all([a.connect(),b.connect()]);
  await withAuditFixtureLock(sql=>admin.query(sql),async()=>{
   const sql001=fs.readFileSync(path.join(rootDir,'db/001_google.sql'),'utf8');
   await a.query(sql001);
   await a.query(sql001);
  });
  for(const p of ['002_google_audit.sql','003_management.sql','004_visitor_device.sql','005_agent_session.sql','006_mcp_oauth.sql','008_chat_quota.sql','009_ai_profile.sql','016_collab_runtime.sql','017_collab_storage.sql','018_collab_readonly_access.sql','019_lps.sql','020_collab_lps_vnext.sql','021_collab_renewable_time.sql','022_collab_repair.sql','023_chat_round_admission.sql','024_lps_command_authority.sql','025_lps_full_authority.sql']){
   const sql=fs.readFileSync(path.join(rootDir,'db',p),'utf8');
   await a.query(sql);
   await a.query(sql); // idempotency check
  }
  const actorA=crypto.randomUUID(),actorB=crypto.randomUUID();
  const sessA='a'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','').slice(0,31);
  const sessB='b'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','').slice(0,31);
  await a.query("INSERT INTO cluster_o2_google.accounts(id,google_sub,display_name) VALUES($1::uuid,$1::uuid::text,'a'),($2::uuid,$2::uuid::text,'b')",[actorA,actorB]);
  await a.query("INSERT INTO cluster_o2_google.sessions VALUES($1,$2,now()+interval '30 minutes'),($3,$4,now()+interval '30 minutes')",[sessA,actorA,sessB,actorB]);

  await b.query('SET ROLE cluster_o2_google_worker');
  assert.equal((await b.query('SELECT cluster_o2_collab_runtime.renewable_time_version() AS v')).rows[0].v,1);
  assert.equal((await b.query('SELECT cluster_o2_collab_runtime.repair_version() AS v')).rows[0].v,1);

  // Zero direct table grants to Worker or PUBLIC.
  await assert.rejects(b.query('SELECT * FROM cluster_o2_collab_runtime.runtime_state'),/permission denied/);
  await assert.rejects(b.query('SELECT * FROM cluster_o2_collab_runtime.runtime_receipt'),/permission denied/);
  await assert.rejects(b.query('SELECT * FROM cluster_o2_chat.ai_tasks'),/permission denied/);

  // DB023: READY continuation rows do not occupy provider capacity, and
  // resumed rounds cannot bypass the same actor-wide cap. An interrupted
  // model past its enforced timeout is quarantined, never silently retried.
  const admissionActor=crypto.randomUUID(),otherActor=crypto.randomUUID(),admissionRoom=crypto.randomUUID();
  const snapshot={effectiveLimits:{rounds:8,tools:8,requestBytes:65536,taskMs:28800000,modelMs:30000}};
  const ids=Array.from({length:8},()=>crypto.randomUUID());
  const requestIds=Array.from({length:8},()=>crypto.randomUUID());
  const beginSql='SELECT cluster_o2_chat.begin_ai_round($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12) AS result';
  const begin=async(client,actor,task,request,round=1,maxActive=3,prior=null,tools=0)=>(await client.query(beginSql,[actor,task,admissionRoom,request,round,JSON.stringify(snapshot),prior,tools,100,10,10000,maxActive])).rows[0].result;
  const finish=async(task,request,outcome='READY',calls=1,next='continuation')=>(await b.query('SELECT cluster_o2_chat.finish_ai_round($1,$2,$3,1,$4,$5,$6,$7::jsonb,$8) AS done',[admissionActor,task,request,outcome,calls,next,JSON.stringify({total_tokens:7}),7])).rows[0].done;
  for(let i=0;i<3;i++){assert.equal((await begin(b,admissionActor,ids[i],requestIds[i])).decision,'OK');assert.equal(await finish(ids[i],requestIds[i]),true);}
  // All three READY rows exist under actor cap 3. New child must proceed.
  for(let i=3;i<6;i++)assert.equal((await begin(b,admissionActor,ids[i],requestIds[i])).decision,'OK');
  let denied=await begin(b,admissionActor,ids[6],requestIds[6]);
  assert.deepEqual(denied,{decision:'AI_TASK_BUSY',admissionVersion:2,activeRounds:3,readyTasks:3,recoveredUnknown:0});
  const continuationId=crypto.randomUUID();
  assert.equal((await begin(b,admissionActor,ids[0],continuationId,2,3,'continuation',1)).decision,'AI_TASK_BUSY');
  // Another actor is not affected, and the fourth outer slot is reserved.
  assert.equal((await begin(b,otherActor,crypto.randomUUID(),crypto.randomUUID())).decision,'OK');
  assert.equal((await begin(b,admissionActor,ids[6],requestIds[6],1,4)).decision,'OK');
  const freshDenied=await begin(b,admissionActor,ids[7],requestIds[7],1,4);
  assert.equal(freshDenied.decision,'AI_TASK_BUSY');assert.equal(freshDenied.activeRounds,4);
  // A lost provider response from a round older than its authoritative
  // model deadline + grace: preserve quota hold, mark unknown, do not replay.
  await a.query("UPDATE cluster_o2_chat.ai_rounds SET started_at=clock_timestamp()-interval '2 minutes' WHERE actor=$1 AND task=$2",[admissionActor,ids[3]]);
  const recovered=await begin(b,admissionActor,ids[7],requestIds[7],1,4);
  assert.equal(recovered.decision,'OK');assert.equal(recovered.recoveredUnknown,1);
  assert.equal((await a.query("SELECT state FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND id=$2",[admissionActor,ids[3]])).rows[0].state,'UNKNOWN_OUTCOME');
  assert.equal((await a.query("SELECT state FROM cluster_o2_chat.ai_rounds WHERE actor=$1 AND task=$2",[admissionActor,ids[3]])).rows[0].state,'UNKNOWN_OUTCOME');
  assert.equal((await a.query("SELECT actual FROM cluster_o2_chat.requests WHERE actor=$1 AND id=$2",[admissionActor,requestIds[3]])).rows[0].actual,null);
  assert.equal((await begin(b,admissionActor,ids[3],crypto.randomUUID(),2,4,'continuation',1)).decision,'UNKNOWN_OUTCOME');
  for(let i=4;i<8;i++)assert.equal(await finish(ids[i],requestIds[i],'COMPLETE',0,null),true);
  assert.equal((await begin(b,admissionActor,ids[0],continuationId,2,3,'continuation',1)).decision,'OK');
  // At latest round record, ensure no cross-actor interference; direct reads
  // remain restricted. All writes took the same SQL admission path.
  assert.equal((await a.query("SELECT count(*)::int AS n FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND state='IN_FLIGHT'",[otherActor])).rows[0].n,1);
  const raceActor=crypto.randomUUID();
  const raced=await Promise.all(Array.from({length:6},(_,i)=>begin(i%2===0?a:b,raceActor,crypto.randomUUID(),crypto.randomUUID())));
  assert.equal(raced.filter(x=>x.decision==='OK').length,3);
  assert.equal(raced.filter(x=>x.decision==='AI_TASK_BUSY').length,3);
  assert.equal((await a.query("SELECT count(*)::int AS n FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND state='IN_FLIGHT'",[raceActor])).rows[0].n,3);


  // Atomic create idempotency across different tree_id, same opId, conflict, and cross-actor isolation.
  const opId=crypto.randomUUID(),tree1=crypto.randomUUID(),tree2=crypto.randomUUID(),tree3=crypto.randomUUID(),room=crypto.randomUUID();
  const q=(sql,args)=>b.query(sql,args).then(r=>r.rows);
  const mkStore=(sess,actor,tid)=>createSessionRuntimeStore({query:q,sessionHash:sess,verifiedActorId:actor,treeId:tid,encryptionKey:'e'.repeat(64)});
  const s1=mkStore(sessA,actorA,tree1);
  const s2=mkStore(sessA,actorA,tree2);
  const sB=mkStore(sessB,actorB,tree3);
  const fp=['fp',actorA,'AUTONOMOUS',room,'hello',10000,'INF'];
  await createReadOnlyRuntime({store:s1,actorId:actorA,treeId:tree1,model:async()=>assert.fail('unused')})
   .create({prompt:'hello',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true,operationId:opId,createFingerprint:fp});
  // Replay with SAME tree_id -> REPLAYED
  const raw1=await s1.read();
  assert.equal(await s1.commit(-1,raw1,{type:'TREE_CREATED'},opId,fp),'REPLAYED');
  // Replay with DIFFERENT tree_id -> REPLAYED:<tree1>
  const replayOther=await s2.commit(-1,{...raw1,id:tree2},{type:'TREE_CREATED'},opId,fp);
  assert.equal(replayOther,'REPLAYED:'+tree1);
  // Same opId + different fingerprint -> IDEMPOTENCY_CONFLICT
  assert.equal(await s2.commit(-1,{...raw1,id:tree2},{type:'TREE_CREATED'},opId,[...fp,'changed']),'IDEMPOTENCY_CONFLICT');
  // Different actor with same opId -> COMMITTED cleanly
  await createReadOnlyRuntime({store:sB,actorId:actorB,treeId:tree3,model:async()=>assert.fail('unused')})
   .create({prompt:'hello',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true,operationId:opId,createFingerprint:['fp',actorB]});

  // cancelRequested blocks deadline advance in SQL.
  const rt=createBrowserRuntime({store:s1,actorId:actorA,treeId:tree1});
  const cl=await rt.claim();
  const mr={requestId:crypto.randomUUID(),round:1,taskId:cl.scope.modelRunId,roomId:tree1,profileLevel:'INF'};
  await rt.beginModel(cl.scope,mr);
  await rt.markModelSubmitted(cl.scope,mr);
  await rt.finishModel(cl.scope,mr,'READY',{input_tokens:10,output_tokens:5,total_tokens:15});
  const cur=await s1.read();
  const stopRes=tree.requestStopTree(cur,{expected:cur.revision,now:Date.now(),reason:'USER_STOPPED'});
  assert.equal(await s1.commit(cur.revision,stopRes.state,stopRes.event),'COMMITTED');
  const afterStop=await s1.read();
  const forged=structuredClone(afterStop);
  forged.revision++;forged.deadline+=60000;
  forged.timeProgress={seq:(afterStop.timeProgress?.seq||0)+1,event:'TASK_WAITING',at:Date.now(),taskId:cl.scope.taskId};
  assert.equal(await s1.commit(afterStop.revision,forged,{type:'TASK_WAITING'}),'COLLAB_INVALID_RUNTIME');

  // settle_ready_chat_work: refuses IN_FLIGHT ai_rounds, refuses SUBMITTED pendingModel, recycles READY row cleanly!
  await a.query("INSERT INTO cluster_o2_chat.ai_tasks(actor,id,room,snapshot,expires_at,state,rounds) VALUES($1,$2,$3,'{}',now()+interval '5 minutes','READY',1)",[actorA,cl.scope.modelRunId,tree1]);
  await a.query("INSERT INTO cluster_o2_chat.ai_rounds(actor,task,round,request,request_bytes,state) VALUES($1,$2,2,$3,128,'IN_FLIGHT')",[actorA,cl.scope.modelRunId,crypto.randomUUID()]);
  const settleSql='SELECT cluster_o2_collab_runtime.settle_ready_chat_work($1,$2,$3,$4,$5,$6,$7,$8,$9) AS ok';
  const settleArgs=[sessA,tree1,cl.scope.taskId,cl.scope.agentId,cl.scope.fence,cl.scope.generation,cl.scope.modelRunId,1,'CANCELLED'];
  // Refused while ai_rounds is IN_FLIGHT
  assert.equal((await b.query(settleSql,settleArgs)).rows[0].ok,false);
  // Settle ai_rounds; now settle_ready_chat_work succeeds and transitions ai_tasks to CANCELLED!
  await a.query("UPDATE cluster_o2_chat.ai_rounds SET state='COMPLETE' WHERE actor=$1 AND task=$2",[actorA,cl.scope.modelRunId]);
  assert.equal((await b.query(settleSql,settleArgs)).rows[0].ok,true);
  assert.equal((await a.query('SELECT state FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND id=$2',[actorA,cl.scope.modelRunId])).rows[0].state,'CANCELLED');
  // Calling again returns false (already CANCELLED, never re-mutates).
  assert.equal((await b.query(settleSql,settleArgs)).rows[0].ok,false);

  // Verify SUBMITTED pendingModel is refused by settle_ready_chat_work.
  const tSub=crypto.randomUUID(),sSub=mkStore(sessA,actorA,tSub);
  await createReadOnlyRuntime({store:sSub,actorId:actorA,treeId:tSub,model:async()=>assert.fail('unused')})
   .create({prompt:'sub',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true});
  const rtSub=createBrowserRuntime({store:sSub,actorId:actorA,treeId:tSub});
  const clSub=await rtSub.claim();
  const mrSub={requestId:crypto.randomUUID(),round:1,taskId:clSub.scope.modelRunId,roomId:tSub,profileLevel:'INF'};
  await rtSub.beginModel(clSub.scope,mrSub);
  await rtSub.markModelSubmitted(clSub.scope,mrSub);
  await a.query("INSERT INTO cluster_o2_chat.ai_tasks(actor,id,room,snapshot,expires_at,state,rounds) VALUES($1,$2,$3,'{}',now()+interval '5 minutes','READY',1)",[actorA,clSub.scope.modelRunId,tSub]);
  assert.equal((await b.query(settleSql,[sessA,tSub,clSub.scope.taskId,clSub.scope.agentId,clSub.scope.fence,clSub.scope.generation,clSub.scope.modelRunId,1,'CANCELLED'])).rows[0].ok,false);
  assert.equal((await a.query('SELECT state FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND id=$2',[actorA,clSub.scope.modelRunId])).rows[0].state,'READY');
 }finally{
  await Promise.allSettled([a?.end(),b?.end()]);
  if(created)await admin.query('DROP DATABASE IF EXISTS '+fixture).catch(()=>{});
  await admin.end();
 }
});
