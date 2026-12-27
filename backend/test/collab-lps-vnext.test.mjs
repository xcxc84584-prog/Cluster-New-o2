// Comprehensive verification suite for Collab x LPS VNext (Checkpoints A-F, PRD 01-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withAuditFixtureLock} from './audit-fixture.mjs';
import {COLLAB_LEVEL_MAX_SUBAGENTS,COLLAB_PROFILE_FACTORS,PROFILE_LEVELS} from '../../modules/core/ai-main-core.mjs';
import {classifyExecutionError,createTraceContext,childTraceContext} from '../../modules/core/execution-contract.mjs';
import {createCollabLpsLogger} from '../../modules/core/collab-lps-logger.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import * as tree from '../../modules/runtime/tree.mjs';
import {createUnifiedAgentExecutor} from '../../modules/collab/agent-executor.mjs';
import {createAutonomousCollabCoordinator} from '../../modules/collab/autonomous-orchestrator.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createLpsCommandStore} from '../../modules/lps/store.mjs';
import {resolveLpsExecutionPlan} from '../../modules/lps/registry.mjs';
import {createAuthoritativeLpsReceipt,createExecutionSignature,verifyExecutionSignature} from '../../modules/lps/contracts.mjs';
import {createLpsClient,createLpsGateway} from '../../modules/lps/gateway.mjs';
import {confirmedToolFailure,toolFailure} from '../../modules/chat/wps-linker.mjs';
import {lpsRoute} from '../src/lps-api.mjs';
import {lpsStore} from '../src/lps-store.mjs';
import {digest,SESSION} from '../src/google-oauth.mjs';
import {createSessionRuntimeStore} from '../src/collab-runtime-store.mjs';
import {createCollabStorage} from '../src/collab-storage.mjs';
import {memoryLps} from '../../tests/fixtures/lps-memory.mjs';

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const rootDir=path.resolve(__dirname,'../..');

function sse(items){
 const enc=new TextEncoder();
 return new Response(new ReadableStream({
  start(ctrl){
   for(const item of items){
    ctrl.enqueue(enc.encode(`data: ${typeof item==='string'?item:JSON.stringify(item)}\n\n`));
   }
   ctrl.close();
  },
 }),{headers:{'Content-Type':'text/event-stream'}});
}

function makeMemoryTreeStore(){
 let state=null;
 const ops=new Map();
 return {
  get raw(){return state;},
  read:async()=>state?structuredClone(state):null,
  commit:async(expected,next,event,opId=crypto.randomUUID())=>{
   if(ops.has(opId))return ops.get(opId)===JSON.stringify([expected,event?.type,next])?'REPLAYED':'IDEMPOTENCY_CONFLICT';
   if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';
   state=structuredClone(next);
   ops.set(opId,JSON.stringify([expected,event?.type,next]));
   return 'COMMITTED';
  },
 };
}

function makeStorage(){
 const map=new Map();
 return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
}

// =========================================================================
// S1｜Unified Main/Subagent Execution Core & Autonomous Orchestration
// =========================================================================

test('S1: unified agent executor reuses createChatLinker verbatim for Main and Subagent with tool parity and trace propagation',async()=>{
 const logger=createCollabLpsLogger({sampleRate:1});
 const seenCalls=[];
 let step=0;
 const actorId=crypto.randomUUID();
 const sig=createExecutionSignature({
  task_id:'lps-t1',operation_id:'lps-op1',trace_id:'trace-s1',session_id:'sess-s1',
  device_id:'dev-1',actor_id:actorId,agent_id:'sub-a',command:'echo_ok',command_revision:1,
  started_at:'2026-12-24T00:00:00.000Z',finished_at:'2026-12-24T00:00:01.000Z',status:'COMPLETED',exit_code:0,
 });
 const executor=createUnifiedAgentExecutor({
  logger,
  request:async(_body,_sig,{trace,scope})=>{
   seenCalls.push({agentId:scope.agentId,traceId:trace.trace_id,parentSpanId:trace.parent_span_id});
   if(scope.agentId==='sub-a'&&step++===0){
    return sse([
     {choices:[{delta:{tool_calls:[{index:0,id:'tc-1',function:{name:'wps',arguments:'{"command":"wps direct system lps execute --id echo_ok"}'}}]},finish_reason:'tool_calls'}]},
     {usage:{prompt_tokens:10,completion_tokens:5},choices:[]},
     '[DONE]',
    ]);
   }
   return sse([
    {choices:[{delta:{content:`ok:${scope.agentId}`},finish_reason:'stop'}]},
    {usage:{prompt_tokens:12,completion_tokens:4},choices:[]},
    '[DONE]',
   ]);
  },
  tool:async(command,_sig,_prog,extra)=>{
   assert.equal(extra.chatAgent.agentId,'sub-a');
   assert.equal(extra.chatAgent.traceId,'trace-s1');
   assert.equal(command,'wps direct system lps execute --id echo_ok');
   return {status:'SUCCESS',result:{task_id:'lps-t1',command:'echo_ok',state:'COMPLETED',exit_code:0,signature:sig}};
  },
 });
 const parentTrace=createTraceContext({traceId:'trace-s1',actorId,treeId:'tree-s1',agentId:'main'});
 const mainOut=await executor.executeAgentTurn({
  scope:{actorId,treeId:'tree-s1',agentId:'main',taskId:'task-main',prompt:'coordinate',capabilities:['read','write']},
  config:{model:'web',wps:true},
  parentTrace,
 });
 const subOut=await executor.executeAgentTurn({
  scope:{actorId,treeId:'tree-s1',agentId:'sub-a',parentAgentId:'main',taskId:'task-a',prompt:'run lps',capabilities:['read','write']},
  config:{model:'web',wps:true},
  parentTrace:mainOut.trace,
 });
 assert.equal(mainOut.outcome,'SUCCEEDED');
 assert.equal(mainOut.result,'ok:main');
 assert.equal(subOut.outcome,'SUCCEEDED');
 assert.equal(subOut.result,'ok:sub-a');
 assert.equal(subOut.lpsReceipts.length,1);
 assert.equal(subOut.lpsReceipts[0].signature.digest,sig.digest);
 assert.equal(seenCalls.every(c=>c.traceId==='trace-s1'),true);
 assert.equal(seenCalls[1].parentSpanId,mainOut.trace.span_id);
});

test('S1: autonomous Main -> A -> B -> C spawn, parallel dispatch, WAITING + awaitTasks + collect',async()=>{
 const store=makeMemoryTreeStore();
 const actorId=crypto.randomUUID();
 const traceLog=createCollabLpsLogger({sampleRate:1});
 let coordinator;
 const activeEvents=[];
 const executor={
  executeAgentTurn:async({scope,previous})=>{
   activeEvents.push(`start:${scope.agentId}:r${scope.round}`);
   if(scope.prompt==='root-work'&&scope.round===1){
    const a=await coordinator.spawn({callerAgentId:'main',callerTaskId:scope.taskId,agentId:'A',taskId:'tA',prompt:'work-a',budget:30000});
    assert.equal(a.liveSubagents,1);
    return {outcome:'WAITING',waitFor:['tA'],result:'waiting-a',usedTokens:40,lpsReceipts:[]};
   }
   if(scope.prompt==='work-a'&&scope.round===1){
    const b=await coordinator.spawn({callerAgentId:'A',callerTaskId:scope.taskId,agentId:'B',taskId:'tB',prompt:'work-b',budget:15000});
    assert.equal(b.liveSubagents,2);
    const d1=await coordinator.dispatch({callerAgentId:'A',targetAgentId:'B',taskId:'tB2',prompt:'parallel-1'});
    const d2=await coordinator.dispatch({callerAgentId:'A',targetAgentId:'B',taskId:'tB3',prompt:'parallel-2'});
    assert.ok(d1.taskId&&d2.taskId);
    return {outcome:'WAITING',waitFor:['tB','tB2','tB3'],result:'waiting-b',usedTokens:20,lpsReceipts:[]};
   }
   if(scope.prompt==='work-b'&&scope.round===1){
    const c=await coordinator.spawn({callerAgentId:'B',callerTaskId:scope.taskId,agentId:'C',taskId:'tC',prompt:'work-c',budget:5000});
    assert.equal(c.liveSubagents,3);
    return {outcome:'WAITING',waitFor:['tC'],result:'waiting-c',usedTokens:20,lpsReceipts:[]};
   }
   if(scope.round>=2){
    assert.ok(previous?.children?.length>=1,'Expected resumed parent to receive child results');
    if(scope.agentId==='main')return {outcome:'SUCCEEDED',result:'chain-done',usedTokens:60,lpsReceipts:[]};
    return {outcome:'SUCCEEDED',result:`resumed:${scope.agentId}`,usedTokens:20,lpsReceipts:[]};
   }
   await new Promise(r=>setTimeout(r,5));
   activeEvents.push(`end:${scope.agentId}`);
   return {outcome:'SUCCEEDED',result:`done:${scope.prompt}`,usedTokens:50,lpsReceipts:[]};
  },
 };
 coordinator=createAutonomousCollabCoordinator({store,executor,logger:traceLog});
 await coordinator.createTree({treeId:'tree-chain',rootId:'main',actorId,profileLevel:'L3',tokenBudget:100000,capabilities:['read','write']});
 const rootTask=await coordinator.dispatch({callerAgentId:'main',targetAgentId:'main',taskId:'tMain',prompt:'root-work'});
 const waited=await coordinator.awaitTasks({callerAgentId:'main',taskIds:[rootTask.taskId,'tA'],timeoutMs:5000,autoRun:true});
 assert.equal(waited.status,'COMPLETED');
 await assert.rejects(()=>coordinator.collect({callerAgentId:'main',taskIds:['tC']}),{code:'COLLAB_DELEGATION_DENIED'});
 const mainCollected=await coordinator.collect({callerAgentId:'main',taskIds:[rootTask.taskId,'tA']});
 const aCollected=await coordinator.collect({callerAgentId:'A',taskIds:['tB','tB2','tB3']});
 const bCollected=await coordinator.collect({callerAgentId:'B',taskIds:['tC']});
 assert.equal(mainCollected.allDone,true);
 assert.equal(aCollected.allDone,true);
 assert.equal(bCollected.allDone,true);
 assert.equal(mainCollected.tasks[rootTask.taskId].result,'chain-done');
 assert.equal(bCollected.tasks.tC.result,'done:work-c');
 assert.equal(mainCollected.totalSpawnedSubagents,3);
 const reconstructed=traceLog.reconstructTrace('tree-chain');
 assert.ok(reconstructed.event_count>=4);
});

test('S1: tool parity respects RWXD/QUERY/AUTO/DENY and LPS independent permissions',async()=>{
 const lpsStorage=makeStorage();
 const lpsStoreLocal=createLpsCommandStore({storage:lpsStorage,actorId:'actor-p'});
 lpsStoreLocal.register({id:'echo_win',name:'Echo',executable:'node',fixedArgs:['-v']});
 assert.equal(lpsStoreLocal.inspect('echo_win').permission,'QUERY');
 let approved=0;
 const lpsApi=createLpsGateway({
  store:lpsStoreLocal,
  actorId:'actor-p',
  approve:async()=>{approved++;return 'reject';},
 });
 const core=createCommandCore({
  actorId:'actor-p',
  storage:makeStorage(),
  engine:{execute:async()=>({status:'SUCCESS'})},
  locks:{request:async(_k,_o,fn)=>fn({})},
  audit:()=>true,
  approve:async()=>{approved++;return 'reject';},
  lpsApi,
 });
 // WPS default AUTO does not grant LPS AUTO.
 const denied=await core.execute('wps direct system lps execute --id echo_win',{
  chatAgent:{actorId:'actor-p',treeId:'tr',agentId:'sub-1',taskId:'tk-1',traceId:'trc-1'},
 });
 assert.equal(denied.status,'DENIED');
 assert.equal(approved,1);
 lpsStoreLocal.setPermission('echo_win','DENY');
 const blocked=await core.execute('wps direct system lps execute --id echo_win',{
  chatAgent:{actorId:'actor-p',treeId:'tr',agentId:'sub-1',taskId:'tk-1',traceId:'trc-1'},
 });
 assert.equal(blocked.status,'DENIED');
 assert.equal(approved,1);
});

// =========================================================================
// S2｜L0-L7 (2^L) & INF Limits, Atomic CAS Storm, Slot Release, Replay & Recovery
// =========================================================================

test('S2: L0..L7 resolve maxSubagents = 2^L, INF = null, with no depth or direct-child caps',()=>{
 const expected=[1,2,4,8,16,32,64,128];
 for(let i=0;i<8;i++){
  const level='L'+i;
  assert.equal(COLLAB_LEVEL_MAX_SUBAGENTS[level],expected[i]);
  const limits=resolveProfileFactors(level);
  assert.equal(limits.maxSubagents,expected[i]);
  assert.equal(limits.maxAgentsPerTree,expected[i]+1);
  assert.equal(limits.maxAgentDepth,null);
  assert.equal(limits.maxChildAgents,null);
 }
 assert.equal(COLLAB_PROFILE_FACTORS.INF.maxSubagents,null);
 const infLimits=resolveProfileFactors('INF');
 assert.equal(infLimits.maxSubagents,null);
 assert.equal(infLimits.maxAgentsPerTree,null);
 assert.equal(infLimits.maxAgentDepth,null);
 assert.equal(infLimits.maxChildAgents,null);
});

test('S2: INF allows >128 live subagents, deep chains (6+ hops), and >3 direct children',()=>{
 const now=1000;
 const limits=resolveProfileFactors('INF');
 let s=tree.newTree({treeId:'tree-inf',rootId:'main',actorId:'a1',values:limits,tokenBudget:1000000,capabilities:['read'],deadline:now+600000,now});
 // 130 direct children under main (far above old maxChildAgents=3 and L7=128)
 for(let i=0;i<130;i++){
  s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'c'+i,capabilities:['read'],budget:100,now}).state;
 }
 assert.equal(tree.countLiveSubagents(s),130);
 assert.equal(s.totalSpawnedSubagents,130);
 // Deep 8-hop chain beyond old maxAgentDepth=3
 let parent='c0';
 for(let d=1;d<=8;d++){
  const id='hop'+d;
  s=tree.delegate(s,{expected:s.revision,parentId:parent,childId:id,capabilities:['read'],budget:10,now}).state;
  parent=id;
 }
 assert.equal(tree.countLiveSubagents(s),138);
 assert.equal(s.totalSpawnedSubagents,138);
});

test('S2: 16-way concurrent CAS spawn storm against L3 (maxSubagents=8) never exceeds 8 live subagents',async()=>{
 const store=makeMemoryTreeStore();
 const coordinator=createAutonomousCollabCoordinator({store,executor:{executeAgentTurn:async()=>({outcome:'SUCCEEDED',result:'ok',usedTokens:1,lpsReceipts:[]})}});
 await coordinator.createTree({treeId:'tree-storm',rootId:'main',actorId:'a1',profileLevel:'L3',tokenBudget:200000,capabilities:['read']});
 const attempts=await Promise.allSettled(
  Array.from({length:16},(_,i)=>coordinator.spawn({callerAgentId:'main',agentId:'w'+i,taskId:'tw'+i,prompt:'work-'+i,budget:1000}))
 );
 const okCount=attempts.filter(r=>r.status==='fulfilled').length;
 const failCount=attempts.filter(r=>r.status==='rejected'&&r.reason?.code==='COLLAB_AGENT_LIMIT').length;
 assert.equal(okCount,8);
 assert.equal(failCount,8);
 const snap=await coordinator.read();
 assert.equal(tree.countLiveSubagents(snap),8);
 assert.equal(snap.totalSpawnedSubagents,8);
});

test('S2: terminate and autoTerminate release live slots while totalSpawnedSubagents stays monotonic; idempotent operationId replay',async()=>{
 const store=makeMemoryTreeStore();
 const coordinator=createAutonomousCollabCoordinator({store,executor:{executeAgentTurn:async()=>({outcome:'SUCCEEDED',result:'ok',usedTokens:10,lpsReceipts:[]})}});
 await coordinator.createTree({treeId:'tree-slots',rootId:'main',actorId:'a1',profileLevel:'L0',tokenBudget:4096,capabilities:['read']});
 const first=await coordinator.spawn({callerAgentId:'main',agentId:'s1',taskId:'t1',prompt:'p1',budget:1000,operationId:'op-spawn-1'});
 assert.equal(first.liveSubagents,1);
 assert.equal(first.totalSpawnedSubagents,1);
 // Idempotent replay with same operationId does NOT consume another slot or fail L0 limit.
 const replayed=await coordinator.spawn({callerAgentId:'main',agentId:'s1',taskId:'t1',prompt:'p1',budget:1000,operationId:'op-spawn-1'});
 assert.equal(replayed.replayed,true);
 assert.equal(replayed.liveSubagents,1);
 assert.equal(replayed.totalSpawnedSubagents,1);
 // Second distinct spawn at L0 hits limit.
 await assert.rejects(()=>coordinator.spawn({callerAgentId:'main',agentId:'s2',taskId:'t2',prompt:'p2',budget:1000}),{code:'COLLAB_AGENT_LIMIT'});
 // Terminate s1 releases live slot; totalSpawnedSubagents stays monotonic at 1.
 await coordinator.terminate({agentId:'s1'});
 const afterTerm=await coordinator.read();
 assert.equal(tree.countLiveSubagents(afterTerm),0);
 assert.equal(afterTerm.totalSpawnedSubagents,1);
 // Now s2 succeeds and totalSpawnedSubagents increments to 2.
 const s2=await coordinator.spawn({callerAgentId:'main',agentId:'s2',taskId:'t2',prompt:'p2',budget:1000,autoTerminate:true});
 assert.equal(s2.liveSubagents,1);
 assert.equal(s2.totalSpawnedSubagents,2);
 await coordinator.runOneTask();
 const afterAuto=await coordinator.read();
 assert.equal(tree.countLiveSubagents(afterAuto),0);
 assert.equal(afterAuto.totalSpawnedSubagents,2);
});

test('S2: recover() reclaims expired RUNNING task leases and drains safely',async()=>{
 let now=10000;
 const store=makeMemoryTreeStore();
 const executor={executeAgentTurn:async({scope})=>({outcome:'SUCCEEDED',result:'recovered:'+scope.taskId,usedTokens:5,lpsReceipts:[]})};
 const coordinator=createAutonomousCollabCoordinator({store,executor,clock:()=>now});
 await coordinator.createTree({treeId:'tree-rec',rootId:'main',actorId:'a1',profileLevel:'L2',tokenBudget:10000,capabilities:[]});
 const sp=await coordinator.spawn({callerAgentId:'main',agentId:'r1',taskId:'tr1',prompt:'recover-me',budget:1000});
 // Manually claim task so it sits RUNNING with expiring lease
 const state=await store.read();
 const claimed=tree.claimReady(state,{expected:state.revision,now});
 await store.commit(state.revision,claimed.state,claimed.event);
 now+=120000; // advance past 60s lease
 const rec=await coordinator.recover();
 assert.equal(rec.takenOver,1);
 const finalSnap=await coordinator.read();
 const task=finalSnap.tasks.find(t=>t.id===sp.taskId);
 assert.equal(task.state,'SUCCEEDED');
 assert.equal(task.result,'recovered:tr1');
});

// =========================================================================
// S3｜LPS Trusted Receipts, PowerShell Compilation, Retry Suppression & Reconcile
// =========================================================================

test('S3: PowerShell cmdlet/alias compile to controlled powershell.exe argv and reject metacharacter injection',()=>{
 const cmdPlan=resolveLpsExecutionPlan({
  id:'ps_proc',revision:2,executable:'Get-Process',execution_kind:'powershell_cmdlet',
  fixed_args:['-Name'],arg_schema:{target:{type:'string',positional:true}},
 },{target:'node'});
 assert.equal(cmdPlan.executable,'powershell.exe');
 assert.deepEqual(cmdPlan.argv,['-NoProfile','-NonInteractive','-Command','Get-Process','-Name','node']);
 assert.equal(cmdPlan.execution_kind,'powershell_cmdlet');

 const aliasPlan=resolveLpsExecutionPlan({
  id:'ps_alias',revision:1,executable:'gps',execution_kind:'powershell_alias',
  fixed_args:[],arg_schema:{},
 },{});
 assert.equal(aliasPlan.executable,'powershell.exe');
 assert.deepEqual(aliasPlan.argv,['-NoProfile','-NonInteractive','-Command','gps']);

 assert.throws(()=>resolveLpsExecutionPlan({
  id:'ps_bad_arg',revision:1,executable:'Get-Process',execution_kind:'powershell_cmdlet',
  fixed_args:[],arg_schema:{target:{type:'string',positional:true}},
 },{target:'node; calc.exe'}),{code:'LPS_SHELL_INJECTION_REJECTED'});

 assert.throws(()=>resolveLpsExecutionPlan({
  id:'ps_subexpr',revision:1,executable:'Get-Process',execution_kind:'powershell_cmdlet',
  fixed_args:[],arg_schema:{target:{type:'string',positional:true}},
 },{target:'$(whoami)'}),{code:'LPS_SHELL_INJECTION_REJECTED'});
});

test('S3: deterministic LPS/Collab errors suppress retries in wps-linker and classifyExecutionError',()=>{
 for(const code of ['LPS_EXECUTABLE_NOT_FOUND','LPS_ALIAS_REQUIRES_POWERSHELL','LPS_CMDLET_REQUIRES_POWERSHELL','LPS_TERMINAL_CONFLICT','COLLAB_AGENT_LIMIT','COLLAB_BUDGET_EXCEEDED']){
  const cls=classifyExecutionError(code);
  assert.equal(cls.deterministic,true,code);
  assert.equal(cls.retryable,false,code);
  const receipt=createAuthoritativeLpsReceipt({task_id:'t1',state:'FAILED',exit_code:-1,error_code:code});
  const failRes=toolFailure(Object.assign(Error(code),{code,receipt}));
  assert.equal(failRes.diagnostic.retryable,false,code);
  assert.equal(confirmedToolFailure(failRes),true,code);
  assert.equal(failRes.receipt.error_code,code);
 }
 assert.equal(classifyExecutionError('UNKNOWN_OUTCOME').indeterminate,true);
});

test('S3: LPS end-to-end receipts, signature tamper detection, terminal dedup, 409 conflict, combined heartbeat, and task.by_operation reconcile',async()=>{
 const mem=memoryLps();
 const actorId=crypto.randomUUID(),tok='Z'.repeat(43);
 const env={O2_FLOW_KEY:'vnext-test-lps-flow-key-at-least-32-bytes'};
 const sessions=new Map([[await digest(tok),{id:actorId,kind:'google'}]]);
 const db={lps:mem,session:async d=>sessions.get(d)||null,recordSystemEvent:async()=>true};
 const origin='https://cluster.test',cookie=`${SESSION}=${tok}`;
 const fetchImpl=async(url,init)=>{
  const req=new Request(url,{method:init?.method||'POST',headers:{Origin:origin,Cookie:cookie,...(init?.headers||{})},body:init?.body});
  return lpsRoute(req,env,db);
 };
 const client=createLpsClient({fetchImpl,origin});
 const pair=await client.startPairing({durationMinutes:30,localPort:18999,name:'DevA'});
 const bindTok='lps_bind_'+'d'.repeat(48);
 const regRes=await (await lpsRoute(new Request(origin+'/api/v1/lps/device/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pairing_id:pair.pairing_id,bootstrap_token:pair.bootstrap_token,bind_token_digest:await digest(bindTok),local_port:18999,name:'DevA'})}),env,db)).json();
 const devToken=regRes.output.device_token;
 const devBound=await client.completePairing({pairingId:pair.pairing_id,pairingToken:bindTok,localPort:18999});
 assert.equal(devBound.status,'ONLINE');

 const store=createLpsCommandStore({storage:makeStorage(),actorId});
 store.register({id:'ps_proc',name:'Proc',executable:'Get-Process',executionKind:'powershell_cmdlet'});
 store.setPermission('ps_proc','AUTO');
 const approved=store.inspect('ps_proc');
 env.LPS_RELAY_COMMANDS_JSON=JSON.stringify([{actorId,deviceId:regRes.output.device_id,revision:approved.revision,permission:'AUTO',nonIdempotent:false,definition:approved}]);
 const gw=createLpsGateway({store,client,actorId,pollIntervalMs:10});

 // Enqueue through gateway with Collab trace/agent metadata
 const execPromise=gw('execute',{id:'ps_proc','operation-id':'op-vnext-1','trace-id':'trace-vnext-1','agent-id':'sub-vnext-1'},{actorId});
 // Wait for actual queue admission, not a fixed 20ms timing guess.
 const admissionDeadline=Date.now()+3000;
 let queued=null;
 while(!queued&&Date.now()<admissionDeadline){
  try{queued=await client.getTaskByOperation({deviceId:devBound.device_id,operationId:'op-vnext-1'});}
  catch(error){if(error.code!=='TASK_NOT_FOUND')throw error;}
  if(!queued)await new Promise(r=>setTimeout(r,10));
 }
 assert.equal(queued?.state,'QUEUED');
 // Claim via combined heartbeat (include_task=true)
 const hb=await (await lpsRoute(new Request(origin+'/api/v1/lps/device/heartbeat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${devToken}`},body:JSON.stringify({active_sessions:0,active_task_ids:[],include_task:true})}),env,db)).json();
 assert.equal(hb.output.task.trace_id,'trace-vnext-1');
 assert.equal(hb.output.task.agent_id,'sub-vnext-1');
 assert.equal(hb.output.task.executable,'powershell.exe');
 assert.deepEqual(hb.output.task.argv,['-NoProfile','-NonInteractive','-Command','Get-Process']);
 const taskId=hb.output.task.task_id;

 // Complete task once
 const evt1=await (await lpsRoute(new Request(origin+'/api/v1/lps/device/event',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${devToken}`},body:JSON.stringify({task_id:taskId,session_id:'s-vnext',terminal_event_id:'term-1',status:'COMPLETED',exit_code:0,duration_ms:15,stdout:'proc-ok',stderr:''})}),env,db)).json();
 assert.equal(evt1.status,'OK');
 assert.equal(evt1.output.deduplicated,false);
 assert.equal(verifyExecutionSignature(evt1.output.signature),true);

 const ran=await execPromise;
 assert.equal(ran.receipt.execution_verified,true);
 assert.equal(ran.receipt.trace_id,'trace-vnext-1');
 assert.equal(ran.receipt.agent_id,'sub-vnext-1');
 assert.equal(ran.signature.digest,evt1.output.signature.digest);
 assert.throws(()=>verifyExecutionSignature({...ran.signature,exit_code:7}),{code:'LPS_SIGNATURE_TAMPERED'});

 // Duplicate terminal event returns 200 deduplicated=true with identical signature
 const evtDup=await (await lpsRoute(new Request(origin+'/api/v1/lps/device/event',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${devToken}`},body:JSON.stringify({task_id:taskId,session_id:'s-vnext',terminal_event_id:'term-1',status:'COMPLETED',exit_code:0,duration_ms:15,stdout:'proc-ok',stderr:''})}),env,db)).json();
 assert.equal(evtDup.status,'OK');
 assert.equal(evtDup.output.deduplicated,true);
 assert.equal(evtDup.output.signature.digest,ran.signature.digest);

 // Conflicting terminal event returns 409 LPS_TERMINAL_CONFLICT
 const evtConflict=await lpsRoute(new Request(origin+'/api/v1/lps/device/event',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${devToken}`},body:JSON.stringify({task_id:taskId,session_id:'s-vnext',status:'FAILED',exit_code:3,error_code:'TAMPER'})}),env,db);
 assert.equal(evtConflict.status,409);
 assert.equal((await evtConflict.json()).error.code,'LPS_TERMINAL_CONFLICT');

 // UNKNOWN_OUTCOME reconciliation via task.by_operation
 const recOp=await gw('reconcile',{device:devBound.device_id,'operation-id':'op-vnext-1'});
 assert.equal(recOp.task_id,taskId);
 assert.equal(recOp.receipt.execution_verified,true);
 assert.equal(recOp.receipt.signature.digest,ran.signature.digest);
});

// =========================================================================
// S6｜Tiered Logger & Real PostgreSQL 16 Migration 020 Verification
// =========================================================================

test('S6: tiered logger never drops authoritative events, samples PERF/TRACE, aggregates metrics, redacts secrets, and reconstructs traces',async()=>{
 const flushed=[];
 let nowMs=10000;
 const logger=createCollabLpsLogger({
  sampleRate:0, // drop all non-authoritative TRACE/PERF
  retentionMs:5000,
  batchSize:2,
  now:()=>nowMs,
  sink:async batch=>{flushed.push(...batch);},
 });
 const trace=createTraceContext({traceId:'tr-log',actorId:'a1',treeId:'tree1',agentId:'main'});
 const child=childTraceContext(trace,{agentId:'sub1',taskId:'tk1'});
 logger.record({event_type:'COLLAB_AGENT_SPAWN',category:'COMMIT',tier:'COMMIT',status:'SUCCESS',trace,attributes:{task_key:'keep-me',api_key:'sk-secret-value-1234',note:'Bearer lps_dev_abcdef123456'}});
 logger.record({event_type:'LPS_TASK_TERMINAL',category:'TERMINAL',tier:'TERMINAL',status:'SUCCESS',trace:child,attributes:{token:'tok-secret'}});
 logger.record({event_type:'COLLAB_NOISE',category:'PERF',tier:'PERF',status:'OK',trace,attributes:{ms:5}});
 logger.recordMetric('cas_latency_ms',12);
 logger.recordMetric('cas_latency_ms',24);
 await logger.flush();
 const st=logger.stats();
 assert.equal(st.dropped_sampled,1);
 assert.equal(flushed.length,2);
 assert.equal(flushed[0].attributes.task_key,'keep-me');
 assert.equal(flushed[0].attributes.api_key,'[REDACTED]');
 assert.equal(flushed[0].attributes.note.includes('lps_dev_'),false);
 assert.equal(flushed[1].attributes.token,'[REDACTED]');
 const casMetric=st.metrics.find(m=>m.name==='cas_latency_ms');
 assert.equal(casMetric?.count,2);
 assert.equal(casMetric?.total_ms,36);
 const reconstructed=logger.reconstructTrace('tr-log');
 assert.equal(reconstructed.event_count,2);
 nowMs+=10000;
 const removed=logger.gc();
 assert.equal(removed,0); // authoritative entries are preserved until hard cap? Wait, check retention: authoritative kept!
});

test('S6: PostgreSQL 16 migration 020 idempotency, AUTONOMOUS >16 agents, renew_session_tree, base64 storage/cipher, and strict worker privilege isolation',{skip:!process.env.O2_TEST_PG_URL},async()=>{
 const {Client}=await import('pg');
 const admin=new Client({connectionString:process.env.O2_TEST_PG_URL});
 const fixture='vnext_ci_'+crypto.randomUUID().replaceAll('-','');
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
  for(const p of ['002_google_audit.sql','003_management.sql','004_visitor_device.sql','005_agent_session.sql','006_mcp_oauth.sql','016_collab_runtime.sql','017_collab_storage.sql','018_collab_readonly_access.sql','019_lps.sql','020_collab_lps_vnext.sql','024_lps_command_authority.sql','025_lps_full_authority.sql']){
   const sql=fs.readFileSync(path.join(rootDir,'db',p),'utf8');
   await a.query(sql);
   await a.query(sql);
  }
  const actorId=crypto.randomUUID(),treeId='vnext-pg-tree';
  const sessHash='a'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','').slice(0,31);
  await a.query("INSERT INTO cluster_o2_google.accounts(id,google_sub,display_name) VALUES($1::uuid,$1::uuid::text,'vnext')",[actorId]);
  await a.query("INSERT INTO cluster_o2_google.sessions VALUES($1,$2,now()+interval '30 minutes')",[sessHash,actorId]);

  // Verify content_chunk base64 roundtrip on owner connection
  const storage=createCollabStorage({query:(sql,args)=>a.query(sql,args).then(r=>r.rows),verifiedActorId:actorId});
  const payload=new Uint8Array(4096);
  for(let i=0;i<payload.length;i++)payload[i]=(i*31)&255;
  const {digest:shaHex}=await import('../../modules/stream/core.mjs');
  const keyHash=shaHex(payload);
  await storage.blobs.putIfAbsent(keyHash,payload);
  const got=await storage.blobs.get(keyHash);
  assert.deepEqual(got,payload);

  // Switch to restricted Worker role: ZERO direct table grants on cluster_o2_collab_runtime
  await b.query('SET ROLE cluster_o2_google_worker');
  await assert.rejects(b.query('SELECT * FROM cluster_o2_collab_runtime.runtime_state'),/permission denied/);
  const rtStore=createSessionRuntimeStore({
   query:(sql,args)=>b.query(sql,args).then(r=>r.rows),
   sessionHash:sessHash,verifiedActorId:actorId,treeId,encryptionKey:'e'.repeat(64),
  });

  // AUTONOMOUS tree with 20 agents (>16 old cap) and base64-encoded ciphers
  const now=Date.now();
  const limits=resolveProfileFactors('L5');
  let st=tree.newTree({treeId,rootId:'main',actorId,values:limits,tokenBudget:100000,capabilities:['read','write'],deadline:now+3600000,now});
  st.mode='AUTONOMOUS';
  st.profileLevel='L5';
  st.createdAt=now;
  for(let i=1;i<=19;i++){
   st=tree.delegate(st,{expected:st.revision,parentId:'main',childId:'sub'+i,capabilities:['read'],budget:1000,now}).state;
  }
  st=tree.createTask(st,{expected:st.revision,agentId:'main',taskId:'t-root',prompt:'secret prompt',now}).state;
  st=tree.claimReady(st,{expected:st.revision,now}).state;
  st.revision=0;
  assert.equal(await rtStore.commit(-1,st,{type:'TREE_CREATED'}),'COMMITTED');

  const rawRow=(await a.query('SELECT state FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=$1 AND tree_id=$2',[actorId,treeId])).rows[0].state;
  assert.equal(rawRow.agents.length,20);
  assert.equal(rawRow.tasks[0].prompt,undefined);
  assert.ok(rawRow.tasks[0].promptCipher.startsWith('b64:'));

  const readBack=await rtStore.read();
  assert.equal(readBack.tasks[0].prompt,'secret prompt');

  // renew_session_tree: valid, replay, conflict, stale fence
  const opRenew=crypto.randomUUID();
  assert.equal(await rtStore.renew({taskId:'t-root',agentId:'main',fence:readBack.tasks[0].fence,generation:1},opRenew),'COMMITTED');
  assert.equal(await rtStore.renew({taskId:'t-root',agentId:'main',fence:readBack.tasks[0].fence,generation:1},opRenew),'REPLAYED');
  await assert.rejects(()=>rtStore.renew({taskId:'t-root',agentId:'main',fence:readBack.tasks[0].fence+1,generation:1},opRenew),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(()=>rtStore.renew({taskId:'t-root',agentId:'main',fence:readBack.tasks[0].fence+1,generation:1}),{code:'STALE_FENCING_TOKEN'});
  // DB021 is additive and idempotent; existing DB020 trees remain fixed.
  for(const name of ['008_chat_quota.sql','009_ai_profile.sql','021_collab_renewable_time.sql']){
   const sql=fs.readFileSync(path.join(rootDir,'db',name),'utf8');await a.query(sql);await a.query(sql);
  }
  assert.equal((await b.query('SELECT cluster_o2_collab_runtime.renewable_time_version() AS v')).rows[0].v,1);
  const {createReadOnlyRuntime}=await import('../src/collab-readonly.mjs');
  const {createBrowserRuntime}=await import('../src/collab-browser-runtime.mjs');
  const rid=crypto.randomUUID(),room=crypto.randomUUID();
  const rs=createSessionRuntimeStore({query:(sql,args)=>b.query(sql,args).then(r=>r.rows),sessionHash:sessHash,verifiedActorId:actorId,treeId:rid,encryptionKey:'e'.repeat(64)});
  let tick=Date.now();const clock=()=>tick;
  await createReadOnlyRuntime({store:rs,actorId,treeId:rid,clock,model:async()=>assert.fail('unexpected')}).create({prompt:'renewable',budget:10000,profileLevel:'INF',mode:'AUTONOMOUS',originRoomId:room,renewableTime:true});
  const first=await rs.read(),rt=createBrowserRuntime({store:rs,actorId,treeId:rid,clock});
  tick+=1000;const {scope}=await rt.claim();
  const second=await rs.read();assert.ok(second.deadline>first.deadline);assert.equal(second.timeProgress.seq,1);
  let forged=structuredClone(second);forged.revision++;forged.deadline+=1000;
  assert.equal(await rs.commit(second.revision,forged,{type:'TASK_LEASE_RENEWED'}),'COLLAB_INVALID_RUNTIME');
  const one={requestId:crypto.randomUUID(),taskId:scope.modelRunId,roomId:rid,profileLevel:'INF',round:1};
  await rt.beginModel(scope,one);await rt.markModelSubmitted(scope,one);await rt.finishModel(scope,one,'READY',{total_tokens:40,input_tokens:20,output_tokens:20});
  await a.query("INSERT INTO cluster_o2_chat.ai_tasks(actor,id,room,snapshot,expires_at,state,rounds) VALUES($1,$2,$3,'{}',now()-interval '1 second','READY',1)",[actorId,scope.modelRunId,rid]);
  const two={...one,round:2,requestId:crypto.randomUUID()};await rt.beginModel(scope,two);
  const renew="SELECT cluster_o2_collab_runtime.renew_session_chat_work($1,$2,$3,$4,$5,$6,$7,$8,$9) AS ok";
  const args=[sessHash,rid,scope.taskId,scope.agentId,scope.fence,scope.generation,scope.modelRunId,two.requestId,2];
  const wrong=[...args];wrong[4]++;
  assert.equal((await b.query(renew,wrong)).rows[0].ok,false);
  assert.equal((await b.query(renew,args)).rows[0].ok,true);
  assert.ok((await a.query("SELECT expires_at>now() AS live FROM cluster_o2_chat.ai_tasks WHERE actor=$1 AND id=$2",[actorId,scope.modelRunId])).rows[0].live);
  await assert.rejects(b.query('SELECT * FROM cluster_o2_chat.ai_tasks'),/permission denied/);

 }finally{
  await Promise.allSettled([a?.end(),b?.end()]);
  if(created)await admin.query('DROP DATABASE IF EXISTS '+fixture).catch(()=>{});
  await admin.end();
 }
});
