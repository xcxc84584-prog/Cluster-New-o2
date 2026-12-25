// Autonomous Collab orchestrator implementing spawn -> dispatch -> await -> collect,
// parallel multi-task execution, cancellation, cascading termination, and recovery
// over the atomic CAS tree state machine (PRD 01-10, 20, 26).
import * as tree from '../runtime/tree.mjs';
import {resolveProfileFactors} from './factor.mjs';
import {createTraceContext,childTraceContext,linkAbortSignals,sanitizeCollabBudgetDiagnostic} from '../core/execution-contract.mjs';

const fail=code=>Object.assign(Error(code),{code});
const TERMINAL=new Set(['SUCCEEDED','FAILED','CANCELLED']);

export function createAutonomousCollabCoordinator({
 store,
 executor,
 lpsGateway=null,
 logger=null,
 clock=Date.now,
 defaultProfile='L3',
 maxRetries=16,
 validateMutation=null,
}){
 if(!store?.read||!store?.commit)throw fail('COLLAB_RUNTIME_PORT_REQUIRED');
 const activeControllers=new Map(); // `${treeId}:${taskId}` -> {controller, fence, agentId}
 const waiters=new Map(); // `${treeId}:${taskId}` -> Set<resolve>
 const activeLpsTasks=new Map(); // `${agentId}:${taskId}` -> Set<remoteTaskId>
 let draining=null;

 function notifyTask(treeId,taskId){
  const key=treeId+':'+taskId;
  const set=waiters.get(key);
  if(!set)return;
  waiters.delete(key);
  for(const fn of set)try{fn();}catch{}
 }

 async function mutate(fn){
  for(let i=0;i<maxRetries;i++){
   const state=await store.read();
   if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
   const now=clock();
   validateMutation?.(state,now);
   const next=fn(state,now);
   if(!next?.event)return {state:next?.state??state,event:null,replayed:Boolean(next?.replayed),extra:next};
   const status=await store.commit(state.revision,next.state,next.event);
   if(status==='COMMITTED'||status==='REPLAYED')return {...next,commitStatus:status};
   if(status!=='STATE_CONFLICT')throw fail(status);
   logger?.record({
    plugin_id:'collab',
    event_type:'COLLAB_CAS_CONFLICT',
    category:'COMMIT',
    tier:'COMMIT',
    status:'RETRY',
    tree_id:state.id,
    trace_id:state.traceId||state.id,
    message:'CAS conflict encountered; retrying transition.',
    attributes:{attempt:i+1,revision:state.revision},
   });
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }

 async function createTree({
  treeId=crypto.randomUUID(),
  rootId='main',
  actorId,
  profileLevel=defaultProfile,
  tokenBudget=null,
  capabilities=[],
  factorCeilings={},
  deadlineMs=15*60*1000,
  traceId=null,
 }={}){
  const limits=resolveProfileFactors(profileLevel,factorCeilings);
  const budget=tokenBudget??limits.treeTokenBudget;
  const now=clock();
  const s=tree.newTree({
   treeId,
   rootId,
   actorId,
   values:limits,
   tokenBudget:budget,
   capabilities,
   deadline:now+deadlineMs,
   now,
   traceId:traceId||treeId,
  });
  s.mode='AUTONOMOUS';
  s.profileLevel=profileLevel;
  s.createdAt=now;
  const status=await store.commit(-1,s,{type:'TREE_CREATED'});
  if(status!=='COMMITTED'&&status!=='REPLAYED')throw fail(status);
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_TREE_CREATED',
   category:'COMMIT',
   tier:'COMMIT',
   status:'SUCCESS',
   actor_id:actorId,
   tree_id:treeId,
   trace_id:s.traceId,
   agent_id:rootId,
   message:'Autonomous collaboration tree created.',
   attributes:{profile_level:profileLevel,max_subagents:limits.maxSubagents,token_budget:budget},
  });
  return s;
 }

 async function spawn({
  callerAgentId='main',
  callerTaskId=null,
  agentId=crypto.randomUUID(),
  taskId=crypto.randomUUID(),
  prompt,
  budget,
  capabilities=null,
  depends=[],
  priority=0,
  context=null,
  resources=null,
  params=null,
  operationId=null,
  autoTerminate=false,
  parentTrace=null,
 }={}){
  if(typeof prompt!=='string'||!prompt.trim())throw fail('COLLAB_INVALID_TASK');
  const res=await mutate((state,now)=>{
   const parent=state.agents.find(a=>a.id===callerAgentId);
   if(!parent)throw fail('COLLAB_AGENT_NOT_FOUND');
   const caps=Array.isArray(capabilities)?capabilities:[...parent.capabilities];
   let outAgent=agentId,outTask=taskId,replayed=false;
   const next=tree.mutateBatch(state,state.revision,s=>{
    const d=tree.delegateInPlace(s,{
     parentId:callerAgentId,
     childId:agentId,
     capabilities:caps,
     budget,
     now,
     operationId:operationId?operationId+':agent':null,
     autoTerminate,
    });
    outAgent=d.agentId;
    replayed=d.replayed;
    const t=tree.createTaskInPlace(s,{
     agentId:outAgent,
     taskId,
     depends,
     priority,
     now,
     prompt,
     context,
     resources,
     params,
     parentTaskId:callerTaskId,
     operationId:operationId?operationId+':task':null,
    });
    outTask=t.taskId;
    if(d.replayed&&t.replayed)return {event:null};
    return {event:{type:'AGENT_CREATED',agentId:outAgent,parentId:callerAgentId,taskId:outTask}};
   });
   return {...next,agentId:outAgent,taskId:outTask,replayed};
  });
  const trace=childTraceContext(parentTrace,{
   traceId:res.state.traceId||res.state.id,
   actorId:res.state.actorId,
   treeId:res.state.id,
   agentId:res.agentId??res.extra?.agentId??agentId,
   parentAgentId:callerAgentId,
   taskId:res.taskId??res.extra?.taskId??taskId,
   operationId:operationId??taskId,
  });
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_AGENT_SPAWN',
   category:'COMMIT',
   tier:'COMMIT',
   status:res.extra?.replayed?'REPLAYED':'SUCCESS',
   trace,
   message:'Subagent spawned and initial task queued.',
   attributes:{budget,live_subagents:tree.countLiveSubagents(res.state),total_spawned:res.state.totalSpawnedSubagents||0,max_subagents:tree.maxSubagentsOf(res.state)},
  });
  return Object.freeze({
   treeId:res.state.id,
   agentId:res.agentId??res.extra?.agentId??agentId,
   taskId:res.taskId??res.extra?.taskId??taskId,
   allocatedBudget:res.state.agents.find(a=>a.id===(res.agentId??res.extra?.agentId??agentId))?.budget??null,
   liveSubagents:tree.countLiveSubagents(res.state),
   totalSpawnedSubagents:res.state.totalSpawnedSubagents||0,
   replayed:Boolean(res.replayed??res.extra?.replayed),
   trace,
  });
 }

 async function dispatch({
  callerAgentId='main',
  callerTaskId=null,
  targetAgentId,
  taskId=crypto.randomUUID(),
  prompt,
  depends=[],
  priority=0,
  context=null,
  resources=null,
  params=null,
  operationId=null,
  parentTrace=null,
 }={}){
  if(typeof prompt!=='string'||!prompt.trim())throw fail('COLLAB_INVALID_TASK');
  const res=await mutate((state,now)=>{
   const target=state.agents.find(a=>a.id===targetAgentId);
   if(!target)throw fail('COLLAB_AGENT_NOT_FOUND');
   if(callerAgentId!==target.id&&target.parent!==callerAgentId)throw fail('COLLAB_DELEGATION_DENIED');
   return tree.createTask(state,{
    expected:state.revision,
    agentId:targetAgentId,
    taskId,
    depends,
    priority,
    now,
    prompt,
    context,
    resources,
    params,
    parentTaskId:callerTaskId,
    operationId,
   });
  });
  const outTask=res.taskId??res.extra?.taskId??taskId;
  const trace=childTraceContext(parentTrace,{
   traceId:res.state.traceId||res.state.id,
   actorId:res.state.actorId,
   treeId:res.state.id,
   agentId:targetAgentId,
   parentAgentId:callerAgentId,
   taskId:outTask,
   operationId:operationId??outTask,
  });
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_TASK_DISPATCH',
   category:'COMMIT',
   tier:'COMMIT',
   status:res.replayed?'REPLAYED':'SUCCESS',
   trace,
   message:'Task dispatched to agent.',
   attributes:{depends,priority},
  });
  return Object.freeze({treeId:res.state.id,agentId:targetAgentId,taskId:outTask,replayed:Boolean(res.replayed),trace});
 }

 async function collect({callerAgentId=null,taskIds=[]}={}){
  const state=await store.read();
  if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
  const out=Object.create(null);
  let allDone=true,waitingResourceCount=0;const counts=Object.create(null),missingTaskIds=[],remainingTaskIds=[],unconfirmedTaskIds=[];
  for(const tid of taskIds){
   const t=state.tasks.find(x=>x.id===tid);
   if(!t){allDone=false;missingTaskIds.push(tid);continue;}
   const agent=state.agents.find(a=>a.id===t.agentId);
   if(callerAgentId&&agent&&agent.id!==callerAgentId&&agent.parent!==callerAgentId)throw fail('COLLAB_DELEGATION_DENIED');
   const unconfirmed=t.reconciliationRequired===true||t.errorCode==='UNKNOWN_OUTCOME'||t.modelOutcome==='UNKNOWN_OUTCOME'||(Array.isArray(t.imageReceipts)&&(TERMINAL.has(t.state)||t.expiresAt<=clock())&&t.imageReceipts.some(r=>r.phase==='SUBMITTED'));
   if(unconfirmed)unconfirmedTaskIds.push(tid);
   if(t.resourceWait)waitingResourceCount++;
   out[tid]=Object.freeze({
    taskId:t.id,
    agentId:t.agentId,
    state:t.state,
    cancelRequested:Boolean(t.cancelRequested),
    reconciliationRequired:Boolean(t.reconciliationRequired),
    reconciliationStatus:t.reconciliationStatus??null,
    resourceWait:t.resourceWait??null,
    result:t.result??null,
    errorCode:t.errorCode??null,
    ...(t.lastModelReceipt?.budgetDiagnostic?{budgetDiagnostic:sanitizeCollabBudgetDiagnostic(t.lastModelReceipt.budgetDiagnostic)}:{}),
    usedTokens:t.usedTokens??0,
    lpsReceipts:t.lpsReceipts??[],
    imageReceipts:(t.imageReceipts??[]).map(r=>({operationId:r.requestId,count:r.count,state:r.phase,reportedTokens:r.reportedTokens})),
    finishedAt:t.finishedAt??null,
   });
   counts[t.state]=(counts[t.state]||0)+1;
   if(!TERMINAL.has(t.state)){allDone=false;remainingTaskIds.push(tid);}
  }
  const treeState=state.stopped?'STOPPED':state.cancelRequested?'CANCEL_REQUESTED':unconfirmedTaskIds.length?'RECONCILIATION_REQUIRED':'ACTIVE';
  const executionStatus=!taskIds.length?'EMPTY':unconfirmedTaskIds.length?'RECONCILIATION_REQUIRED':!allDone?(waitingResourceCount?'WAITING_RESOURCE':'WAITING'):counts.SUCCEEDED===taskIds.length?'SUCCEEDED':counts.SUCCEEDED?'PARTIAL_SUCCESS':'FAILED';
  return Object.freeze({allDone,collabCompleted:allDone&&!unconfirmedTaskIds.length,treeState,executionStatus,counts,missingTaskIds,remainingTaskIds,unconfirmedTaskIds,waitingResourceCount,tasks:out,liveSubagents:tree.countLiveSubagents(state),totalSpawnedSubagents:state.totalSpawnedSubagents||0});
 }

 async function runOneTask({signal=null}={}){
  if(typeof executor?.executeAgentTurn!=='function')throw fail('COLLAB_EXECUTOR_REQUIRED');
  const claimed=await mutate((state,now)=>tree.claimReady(state,{expected:state.revision,now}));
  const state=claimed.state;
  const {taskId,agentId,fence,attempt}=claimed.event;
  const task=state.tasks.find(t=>t.id===taskId);
  const agent=state.agents.find(a=>a.id===agentId);
  const reserved=state.agents.filter(a=>a.parent===agentId).reduce((n,a)=>n+a.budget,0);
  const budget=Math.max(0,agent.budget-agent.used-reserved);
  const controller=new AbortController();
  const key=state.id+':'+taskId;
  activeControllers.set(key,{controller,fence,agentId});
  const combined=linkAbortSignals(signal,controller.signal);

  let renewing=false,lost=false;
  const renew=async()=>{
   if(renewing||controller.signal.aborted)return;
   renewing=true;
   try{
    if(typeof store.renew==='function')await store.renew({taskId,agentId,fence,generation:agent.generation});
    else await mutate((s,now)=>tree.heartbeat(s,{expected:s.revision,taskId,fence,now}));
   }catch{lost=true;controller.abort();}
   finally{renewing=false;}
  };
  const hbMs=Math.max(1000,(state.limits.heartbeatSeconds||15)*1000);
  const timer=setInterval(()=>void renew(),hbMs);
  const trace=createTraceContext({
   traceId:state.traceId||state.id,
   actorId:state.actorId,
   treeId:state.id,
   agentId,
   parentAgentId:agent.parent,
   taskId,
   operationId:taskId,
  });

  try{
   const previous=attempt>1?{
    result:task.result??null,
    children:(task.terminalChildDependencies||[]).map(cid=>{
     const ct=state.tasks.find(x=>x.id===cid);
     return ct?{taskId:cid,agentId:ct.agentId,state:ct.state,result:ct.result??null,errorCode:ct.errorCode??null}:null;
    }).filter(Boolean),
   }:null;

   const turn=await executor.executeAgentTurn({
    scope:{...trace,actorId:state.actorId,treeId:state.id,agentId,parentAgentId:agent.parent,taskId,fence,generation:agent.generation,round:attempt,prompt:task.prompt,capabilities:[...agent.capabilities],budget,traceId:trace.trace_id},
    config:{profileLevel:state.profileLevel||defaultProfile},
    resources:task.resources??null,
    params:task.params??null,
    previous,
    signal:combined,
    parentTrace:trace,
   });

   if(lost||controller.signal.aborted){
    notifyTask(state.id,taskId);
    return {taskId,agentId,state:'CANCELLED'};
   }

   if(turn.outcome==='WAITING'&&Array.isArray(turn.waitFor)&&turn.waitFor.length){
    const waitRes=await mutate((s,now)=>{
     const next=tree.releaseAttempt(s,{expected:s.revision,taskId,fence,now,outcome:'WAITING',usedTokens:Math.min(budget,turn.usedTokens||0),waitFor:turn.waitFor,waitForTerminalChildren:true});
     const t=next.state.tasks.find(x=>x.id===taskId);
     if(turn.result!==undefined)t.result=turn.result;
     t.usedTokens=(t.usedTokens??0)+(turn.usedTokens||0);
     return next;
    });
    return {taskId,agentId,state:'WAITING',revision:waitRes.state.revision};
   }

   const finalOutcome=turn.outcome==='SUCCEEDED'?'SUCCEEDED':'FAILED';
   const used=Math.min(budget,Number.isSafeInteger(turn.usedTokens)&&turn.usedTokens>=0?turn.usedTokens:0);
   await mutate((s,now)=>{
    const cur=s.tasks.find(x=>x.id===taskId);
    if(!cur||cur.state!=='RUNNING'||cur.fence!==fence)return {state:s,event:null};
    const next=tree.releaseAttempt(s,{expected:s.revision,taskId,fence,now,outcome:finalOutcome,usedTokens:used});
    const t=next.state.tasks.find(x=>x.id===taskId);
    t.result=turn.result??null;
    t.usedTokens=(t.usedTokens??0)+used;
    t.finishedAt=now;
    if(turn.errorCode)t.errorCode=turn.errorCode;
    if(turn.lpsReceipts?.length)t.lpsReceipts=[...turn.lpsReceipts];
    return next;
   });
   logger?.record({
    plugin_id:'collab',
    event_type:'COLLAB_TASK_TERMINAL',
    category:'TERMINAL',
    tier:'TERMINAL',
    status:finalOutcome,
    error_code:turn.errorCode??null,
    trace,
    message:'Collab task reached terminal state.',
    attributes:{used_tokens:used,lps_receipts:turn.lpsReceipts?.length||0},
   });
   notifyTask(state.id,taskId);
   return {taskId,agentId,state:finalOutcome,result:turn.result,usedTokens:used};
  }finally{
   clearInterval(timer);
   activeControllers.delete(key);
  }
 }

 async function runUntilIdle({signal=null,maxWaves=64}={}){
  if(draining)return draining;
  draining=(async()=>{
   const completed=[];
   try{
    for(let wave=0;wave<maxWaves;wave++){
     if(signal?.aborted)break;
     const state=await store.read();
     if(!state||clock()>=state.deadline)break;
     const parallel=Math.max(1,state.limits.maxConcurrentAgents||1);
     const batch=await Promise.allSettled(Array.from({length:parallel},()=>runOneTask({signal})));
     let progressed=false;
     for(const item of batch){
      if(item.status==='fulfilled'){progressed=true;completed.push(item.value);}
      else if(!['COLLAB_NO_READY_TASK','COLLAB_SLOT_LIMIT'].includes(item.reason?.code))throw item.reason;
     }
     if(!progressed)break;
    }
    return completed;
   }finally{draining=null;}
  })();
  return draining;
 }

 async function awaitTasks({
  callerAgentId=null,
  callerTaskId=null,
  callerFence=null,
  taskIds=[],
  timeoutMs=60000,
  signal=null,
  autoRun=true,
 }={}){
  if(!Array.isArray(taskIds)||!taskIds.length)throw fail('COLLAB_INVALID_TASK');
  const state0=await store.read();
  if(!state0)throw fail('COLLAB_TREE_NOT_FOUND');

  // If called from inside an active parent task lease, persist WAITING state so
  // the parent releases its concurrency slot while children run (PRD 04).
  if(callerTaskId&&callerFence){
   await mutate((s,now)=>{
    const t=s.tasks.find(x=>x.id===callerTaskId);
    if(!t||t.state!=='RUNNING'||t.fence!==callerFence)return {state:s,event:null};
    const allDone=taskIds.every(tid=>TERMINAL.has(s.tasks.find(x=>x.id===tid)?.state));
    if(allDone)return {state:s,event:null};
    return tree.releaseAttempt(s,{expected:s.revision,taskId:callerTaskId,fence:callerFence,now,outcome:'WAITING',waitFor:taskIds,waitForTerminalChildren:true});
   });
  }

  const deadline=clock()+timeoutMs;
  while(clock()<deadline){
   if(signal?.aborted)throw fail('CANCELLED');
   const snap=await collect({callerAgentId,taskIds});
   if(snap.allDone)return Object.freeze({status:'COMPLETED',...snap});
   if(autoRun&&!draining&&typeof executor?.executeAgentTurn==='function'){
    await runUntilIdle({signal});
    const after=await collect({callerAgentId,taskIds});
    if(after.allDone)return Object.freeze({status:'COMPLETED',...after});
   }
   const waitMs=Math.min(250,Math.max(10,deadline-clock()));
   await new Promise(resolve=>{
    const keys=taskIds.map(tid=>state0.id+':'+tid);
    const done=()=>{clearTimeout(t);for(const k of keys)waiters.get(k)?.delete(done);resolve();};
    for(const k of keys){
     let set=waiters.get(k);
     if(!set){set=new Set();waiters.set(k,set);}
     set.add(done);
    }
    const t=setTimeout(done,waitMs);
   });
  }
  const finalSnap=await collect({callerAgentId,taskIds});
  return Object.freeze({status:finalSnap.allDone?'COMPLETED':'TIMEOUT',...finalSnap});
 }

 async function cancel({taskId,reason='CANCELLED'}={}){
  const state=await store.read();
  if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
  const active=activeControllers.get(state.id+':'+taskId);
  if(active){
   active.controller.abort(fail(reason));
   const lpsSet=activeLpsTasks.get(active.agentId+':'+taskId);
   if(lpsSet&&lpsGateway?.cancelTask){
    for(const rid of lpsSet)await lpsGateway.cancelTask({taskId:rid}).catch(()=>{});
    activeLpsTasks.delete(active.agentId+':'+taskId);
   }
  }
  const res=await mutate((s,now)=>tree.cancelTask(s,{expected:s.revision,taskId,now,reason}));
  for(const cid of res.cancelled||res.extra?.cancelled||[taskId])notifyTask(state.id,cid);
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_TASK_TERMINAL',
   category:'TERMINAL',
   tier:'TERMINAL',
   status:'CANCELLED',
   error_code:reason,
   tree_id:state.id,
   trace_id:state.traceId||state.id,
   task_id:taskId,
   message:'Collab task cancelled.',
   attributes:{cascaded:res.cancelled||[]},
  });
  return res;
 }

 async function terminate({agentId}={}){
  const state=await store.read();
  if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
  // Abort all active in-flight controllers under this subtree first.
  const subtree=new Set([agentId]);
  let changed=true;
  while(changed){
   changed=false;
   for(const a of state.agents)if(subtree.has(a.parent)&&!subtree.has(a.id)){subtree.add(a.id);changed=true;}
  }
  for(const [k,info] of activeControllers.entries()){
   if(k.startsWith(state.id+':')&&subtree.has(info.agentId)){
    info.controller.abort(fail('COLLAB_AGENT_TERMINATED'));
   }
  }
  const res=await mutate((s,now)=>tree.terminate(s,{expected:s.revision,agentId,writerStopped:true,now}));
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_AGENT_TERMINATE',
   category:'TERMINAL',
   tier:'TERMINAL',
   status:'SUCCESS',
   tree_id:state.id,
   trace_id:state.traceId||state.id,
   agent_id:agentId,
   message:'Subagent subtree terminated and live slots released.',
   attributes:{affected:res.event?.affected||[agentId],live_subagents:tree.countLiveSubagents(res.state),total_spawned:res.state.totalSpawnedSubagents||0},
  });
  for(const t of res.state.tasks)if(TERMINAL.has(t.state))notifyTask(state.id,t.id);
  return res;
 }

 async function recover({signal=null}={}){
  const state=await store.read();
  if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
  const now=clock();
  let takenOver=0;
  for(const t of state.tasks){
   const key=state.id+':'+t.id;
   if(t.state==='RUNNING'&&t.expiresAt<=now&&!activeControllers.has(key)){
    await mutate((s,curNow)=>{
     const live=s.tasks.find(x=>x.id===t.id);
     if(!live||live.state!=='RUNNING'||live.expiresAt>curNow)return {state:s,event:null};
     return tree.takeOver(s,{expected:s.revision,taskId:t.id,now:curNow,lifeCheckMissed:true,writerStopped:true});
    });
    takenOver++;
   }
  }
  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_RECOVERY',
   category:'COMMIT',
   tier:'COMMIT',
   status:'SUCCESS',
   tree_id:state.id,
   trace_id:state.traceId||state.id,
   message:'Recovered durable Collab tree state.',
   attributes:{taken_over:takenOver},
  });
  const ran=typeof executor?.executeAgentTurn==='function'?await runUntilIdle({signal}):[];
  return Object.freeze({takenOver,completed:ran});
 }

 function registerLpsTask(agentId,collabTaskId,remoteTaskId){
  const key=agentId+':'+collabTaskId;
  let set=activeLpsTasks.get(key);
  if(!set){set=new Set();activeLpsTasks.set(key,set);}
  set.add(remoteTaskId);
 }

 return Object.freeze({
  createTree,
  spawn,
  dispatch,
  awaitTasks,
  collect,
  runOneTask,
  runUntilIdle,
  cancel,
  terminate,
  recover,
  registerLpsTask,
  read:()=>store.read(),
 });
}
