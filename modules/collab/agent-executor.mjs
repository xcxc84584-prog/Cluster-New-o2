// Unified Main / Subagent execution core (PRD 01, 05, 11).
// Reuses createChatLinker verbatim so Main and Subagent share identical model
// invocation, SSE streaming, tool loop, retry suppression, usage metering, and
// checkpointing. Only identity (scope), parent/child lineage, and isolated
// task context differ. All permissions remain strictly enforced by the caller.
import {isByok} from '../core/ai-profile.mjs';
import {CHAT_POLICY,COLLAB_ADMISSION_POLICY,COLLAB_LIFECYCLE_POLICY} from '../core/ai-main-core.mjs';
import {parsePluginCommand} from '../plugin-core/gateway.mjs';
import {parseArtifactCommand} from '../artifact/cli.mjs';
import {createChatLinker} from '../chat/linker.mjs';
import {childTraceContext,linkAbortSignals,sanitizeCollabBudgetDiagnostic} from '../core/execution-contract.mjs';

export function assertScopedPluginOperation(scope,command,kind='plugin'){
 const capabilities=scope?.capabilities;
 if(!Array.isArray(capabilities))throw Object.assign(Error('COLLAB_DELEGATION_DENIED'),{code:'COLLAB_DELEGATION_DENIED'});
 let op;
 if(kind==='plugin')op=parsePluginCommand(command).spec.rwxd;
 else{
  const {command:spec}=parseArtifactCommand(command);
  op=['read','read-range','inspect','list','use','read-file','check','stream-read','review-page'].includes(spec.action)?'R':'W';
 }
 if(op.includes('R')&&!capabilities.includes('read')||/[WD]/.test(op)&&!capabilities.includes('write')||op.includes('X')&&!capabilities.includes('execute'))
  throw Object.assign(Error('COLLAB_DELEGATION_DENIED'),{code:'COLLAB_DELEGATION_DENIED'});
}
export function createUnifiedAgentExecutor({
 request,
 tool,
 artifact=null,
 plugin=null,
 audit=()=>true,
 logger=null,
}){
 if(typeof request!=='function'||typeof tool!=='function'){
  throw new TypeError('UNIFIED_EXECUTOR_PORTS_REQUIRED');
 }

 async function executeAgentTurn({
  scope,
  config,
  messages,
  snapshot=null,
  signal,
  previous=null,
  resources=null,
  params=null,
  parentTrace=null,
  resume=null,
  checkpoint=async()=>{},
  beforeToolRound=()=>true,
  readAttachment=null,
  hasLiveInjection=()=>false,
  drainLiveInjection=async()=>null,
  onEvent=()=>{},
 }={}){
  const runId=scope?.modelRunId||scope?.taskId||crypto.randomUUID();
  const trace=childTraceContext(parentTrace,{
   traceId:scope?.traceId||parentTrace?.trace_id||scope?.treeId||runId,
   actorId:scope?.actorId??null,
   treeId:scope?.treeId??null,
   agentId:scope?.agentId??null,
   parentAgentId:scope?.parentAgentId??null,
   taskId:scope?.taskId??runId,
   operationId:runId,
  });
  const lpsReceipts=[];
  let outputText='';
  let reportedUsage=null;
  let reportedMetering=null;
    const combinedSignal=linkAbortSignals(signal)||new AbortController().signal;

  const seededMessages=Array.isArray(messages)?messages.map(m=>({...m})):[];
  if(!seededMessages.length&&typeof scope?.prompt==='string'){
   const parts=[scope.prompt];
   if(scope.modelRunId)parts.push('[Collab task identity] '+JSON.stringify({treeId:scope.treeId,agentId:scope.agentId,taskId:scope.taskId})+'\nUse wps collab agent spawn/dispatch/await/collect with this tree ID. Prefer --budget auto for delegation; use agent await once for requested child results rather than polling. Only use authorized tools; do not bypass the fenced transaction path.');
   if(resources&&Object.keys(resources).length)parts.push('[Task Resources] '+JSON.stringify(resources));
   if(params&&Object.keys(params).length)parts.push('[Task Params] '+JSON.stringify(params));
   if(previous)parts.push('[Previous Context / Child Results] '+JSON.stringify(previous));
   seededMessages.push({role:'user',text:parts.join('\n\n')});
  }

  const scopedAudit=evt=>{
   const enriched={...evt,attributes:{...(evt?.attributes||{}),trace_id:trace.trace_id,span_id:trace.span_id,parent_span_id:trace.parent_span_id,tree_id:trace.tree_id,agent_id:trace.agent_id,parent_agent_id:trace.parent_agent_id}};
   logger?.record({
    plugin_id:evt?.plugin_id||'collab',
    event_type:evt?.event_type||'AGENT_EVENT',
    category:evt?.category||'EC',
    status:evt?.status||'INFO',
    error_code:evt?.error_code??null,
    duration_ms:evt?.duration_ms??null,
    message:evt?.message||evt?.event_type||'Agent event',
    trace,
    attributes:enriched.attributes,
   });
   return audit(enriched);
  };

  // Every tool call flows through the exact same authorized tool entry point
  // as Main Agent, carrying immutable agent identity + trace context.
  const scopedTool=async(command,toolSignal,onProgress)=>{
   const result=await tool(command,linkAbortSignals(combinedSignal,toolSignal),onProgress,{
    chatAgent:Object.freeze({
     actorId:scope?.actorId??null,
     treeId:scope?.treeId??null,
     agentId:scope?.agentId??null,
     parentAgentId:scope?.parentAgentId??null,
     taskId:scope?.taskId??runId,
     fence:scope?.fence??null,
     generation:scope?.generation??null,
     traceId:trace.trace_id,
     spanId:trace.span_id,
     capabilities:Array.isArray(scope?.capabilities)?Object.freeze([...scope.capabilities]):Object.freeze([]),
     profileLevel:config?.profileLevel??snapshot?.profileLevel??'L3',
    }),
   });
   if(result?.receipt?.task_id)lpsReceipts.push(result.receipt);
   else if(result?.result?.signature&&result?.result?.command){
    lpsReceipts.push({
     task_id:result.result.task_id||null,
     command:result.result.command,
     state:result.result.state||result.status,
     exit_code:result.result.exit_code??null,
     signature:result.result.signature,
    });
   }
   return result;
  };

  const linker=createChatLinker({
   request:(body,reqSig)=>request(body,linkAbortSignals(combinedSignal,reqSig),{trace,scope}),
   tool:scopedTool,
   audit:scopedAudit,
  });

  logger?.record({
   plugin_id:'collab',
   event_type:'COLLAB_AGENT_TURN_START',
   category:'EC',
   tier:'TRACE',
   status:'STARTED',
   trace,
   message:'Agent execution turn started via unified linker.',
   attributes:{role:scope?.parentAgentId?'SUBAGENT':'MAIN',round:scope?.round??1},
  });

  try{
   const outcome=await linker.run({
    messages:seededMessages,
    config,
    signal:combinedSignal,
    renewableScope:scope?.renewableTime===true,
    runId,
    snapshot,
    resume,
    checkpoint,
    beforeToolRound,
    readAttachment,
    artifact,
    plugin,
    hasLiveInjection,
    drainLiveInjection,
    emit:event=>{
     if(event?.type==='delta'&&typeof event.text==='string')outputText+=event.text;
     if(event?.type==='usage'&&event.usage){
      const total=Number.isSafeInteger(event.usage.total)?event.usage.total:(Number.isSafeInteger(event.usage.input)&&Number.isSafeInteger(event.usage.output)?event.usage.input+event.usage.output:null);
      if(total!==null)reportedUsage=(reportedUsage??0)+total;
      if(event.metering)reportedMetering=event.metering;
     }
     onEvent(event);
    },
    publish:async()=>{},
    getOutput:()=>outputText,
   });

   logger?.record({
    plugin_id:'collab',
    event_type:'COLLAB_AGENT_TURN_END',
    category:'EC',
    tier:'TRACE',
    status:outcome?.paused?'PAUSED':'SUCCESS',
    trace,
    message:'Agent execution turn finished.',
    attributes:{used_tokens:reportedUsage,lps_receipts:lpsReceipts.length,...(reportedMetering?{pricing_status:reportedMetering.pricingStatus,total_cost_usd:reportedMetering.totalCostUsd}:{})},
   });

   return Object.freeze({
    outcome:outcome?.paused?'WAITING':'SUCCEEDED',
    result:outputText,
    usedTokens:reportedUsage,
    ...(reportedMetering?{metering:reportedMetering}:{}),
    context:seededMessages.concat(outputText?[{role:'assistant',text:outputText}]:[]),
    lpsReceipts:Object.freeze(lpsReceipts),
    trace,
    paused:Boolean(outcome?.paused),
    waitFor:outcome?.waitFor??null,
   });
  }catch(error){
   const code=typeof error?.code==='string'?error.code:'AGENT_TURN_FAILED';
   logger?.record({
    plugin_id:'collab',
    event_type:'COLLAB_AGENT_TURN_END',
    category:'EC',
    tier:'TERMINAL',
    status:combinedSignal.aborted?'CANCELLED':'FAILED',
    error_code:code,
    trace,
    message:'Agent execution turn failed.',
    attributes:{used_tokens:reportedUsage,lps_receipts:lpsReceipts.length},
   });
   return Object.freeze({
    outcome:combinedSignal.aborted?'CANCELLED':'FAILED',
    result:outputText||null,
    errorCode:code,
    usedTokens:reportedUsage,
    context:seededMessages,
    lpsReceipts:Object.freeze(lpsReceipts),
    trace,
    paused:false,
   });
  }
 }

 return Object.freeze({executeAgentTurn});
}

// The browser is the only holder of the bound BYOK configuration and local
// mounts. The server claims/fences tasks and settles provider usage; no browser
// supplied model usage or arbitrary tree snapshot is accepted.
const actorSchedulers=new Map();
function getActorScheduler(actorId,limit=Math.max(1,CHAT_POLICY.taskActivePerActor-COLLAB_ADMISSION_POLICY.outerChatReserve)){
 let s=actorSchedulers.get(actorId);
 if(!s){
  s={active:0,limit,waiters:new Set(),notify(){for(const wake of [...this.waiters]){this.waiters.delete(wake);wake();}}};
  actorSchedulers.set(actorId,s);
 }
 s.limit=Math.max(1,limit);
 return s;
}
const waitMs=(ms,signal,scheduler=null)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(signal.reason||Object.assign(Error('CANCELLED'),{code:'CANCELLED'}));
 let done=false;
 const finish=err=>{
  if(done)return;done=true;clearTimeout(timer);
  signal?.removeEventListener('abort',onAbort);
  scheduler?.waiters.delete(onWake);
  if(err)reject(err);else resolve();
 };
 const onAbort=()=>finish(signal.reason||Object.assign(Error('CANCELLED'),{code:'CANCELLED'}));
 const onWake=()=>finish(null);
 const timer=setTimeout(()=>finish(null),Math.max(10,ms));
 signal?.addEventListener('abort',onAbort,{once:true});
 scheduler?.waiters.add(onWake);
});
const DEFERRABLE_ADMISSION=new Set(['AI_TASK_BUSY','AI_REQUEST_BUSY','PARENT_PENDING_MODEL']);

export function createBrowserCollabRunner({actorId,roomId,config,api,tool,artifact,plugin,audit,onEvent,profileSnapshot,lifecycleSignal=null,guard=()=>{}}){
 const fail=code=>Object.assign(Error(code),{code});
 const active=new Map(),background=new Map(),statuses=new Map(),taskControllers=new Map(),progressSignals=new Map(),requirementUpdates=new Map();
 const progressFor=treeId=>{let p=progressSignals.get(treeId);if(!p){p={revision:0,waiters:new Set(),notify(){this.revision++;for(const wake of [...this.waiters])wake();}};progressSignals.set(treeId,p);}return p;};
 const scheduler=getActorScheduler(actorId||'default');
 const recordStatus=(treeId,patch)=>{
  const prev=statuses.get(treeId)||{treeId,executionStatus:'IDLE',errorCode:null,waitingResource:0,cancelRequested:false,updatedAt:Date.now()};
  statuses.set(treeId,{...prev,...patch,updatedAt:Date.now()});
 };
 function activeTreeIds(){
  return [...active.keys()];
 }
 function notifyRequirementUpdate({batchId,summary='',createdAt=new Date().toISOString(),treeIds=null}={}){
  const safeBatch=typeof batchId==='string'&&batchId?batchId:crypto.randomUUID();
  const safeSummary=typeof summary==='string'?summary.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').trim().slice(0,1000):'';
  const targets=(Array.isArray(treeIds)&&treeIds.length?treeIds:activeTreeIds()).filter(id=>typeof id==='string'&&active.has(id));
  for(const treeId of targets){
   let list=requirementUpdates.get(treeId);
   if(!list){list=[];requirementUpdates.set(treeId,list);}
   if(!list.some(u=>u.batchId===safeBatch)){
    list.push({batchId:safeBatch,summary:safeSummary,createdAt,deliveredTasks:new Set()});
    if(list.length>8)list.splice(0,list.length-8);
   }
   progressFor(treeId).notify();
  }
  if(targets.length){
   try{audit?.({plugin_id:'collab',event_type:'COLLAB_LIVE_REQUIREMENT_SYNC',category:'EC',status:'SUCCESS',message:'Synced live Main Agent requirement update to active Collab trees.',attributes:{source:'modules/collab/agent-executor.mjs',batch_id:safeBatch,tree_ids:targets,active_count:targets.length}});}catch{}
  }
  return {notifiedTrees:targets};
 }
 function signalCancel(treeId,{taskId=null,agentId=null}={}){
  const entries=taskControllers.get(treeId);
  if(!entries)return 0;
  let aborted=0;
  for(const [tid,info] of entries){
   if((!taskId||tid===taskId)&&(!agentId||info.agentId===agentId)){
    info.cancelRequested=true;info.controller.abort(fail('COLLAB_CANCEL_REQUESTED'));aborted++;
   }
  }
  if(!taskId&&!agentId)recordStatus(treeId,{cancelRequested:true});
  scheduler.notify();
  return aborted;
 }
 function getStatus(treeId){return statuses.get(treeId)||null;}

 async function run(treeId,{signal=null,inspected=null}={}){
  if(active.has(treeId))return active.get(treeId);
  signal=linkAbortSignals(signal,lifecycleSignal);
  if(!config?.key||!isByok(config.model))throw fail('COLLAB_BYOK_REQUIRED');
  const promise=(async()=>{
   recordStatus(treeId,{executionStatus:'RUNNING',errorCode:null,cancelRequested:false});
   const initial=inspected??(await api({op:'inspect',treeId,originRoomId:roomId},signal)).tree;
   if(initial?.mode!=='AUTONOMOUS'||initial.originRoomId!==roomId)throw fail('COLLAB_AUTHORITY_REQUIRED');
   for(const t of initial.tasks||[]){
    if(!t?.id)continue;
    onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${t.id}:init:${t.state||'QUEUED'}`,treeId,taskId:t.id,operationId:null,parentTaskId:t.parentTaskId||null,state:t.state||'QUEUED',revision:1});
   }
   const outcomes=[];
   const treeControllers=new Map();
   taskControllers.set(treeId,treeControllers);
   async function execute(claim){
    const {scope,previous,context,heartbeatSeconds}=claim;
    if(scope.treeId!==treeId)throw fail('COLLAB_AUTHORITY_REQUIRED');
    onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:start:${scope.generation??0}`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:'RUNNING',revision:2});
    const controller=new AbortController(),combined=linkAbortSignals(signal,controller.signal);
    const taskEntry={controller,agentId:scope.agentId,cancelRequested:false};
    treeControllers.set(scope.taskId,taskEntry);
    const lease={taskId:scope.taskId,agentId:scope.agentId,fence:scope.fence,generation:scope.generation};
    const scopeMeta=Object.freeze({treeId,agentId:scope.agentId,parentAgentId:scope.parentAgentId,taskId:scope.taskId,modelRunId:scope.modelRunId,profileLevel:scope.profileLevel,lease:Object.freeze(lease)});
    const verify=async()=>{guard();combined.throwIfAborted();await api({op:'verify',treeId,scope:lease},combined);combined.throwIfAborted();guard();};
    let renewing=false,heartbeats=0,maybeSubmitted=false;
    const timer=setInterval(async()=>{
     if(renewing||combined.aborted)return;renewing=true;
     try{
      await api({op:'renew',treeId,scope:lease},combined);
      heartbeats++;
      if(heartbeats===1||heartbeats%5===0)audit?.({plugin_id:'collab',event_type:'COLLAB_LEASE_RENEWED',category:'EC',status:'SUCCESS',message:'Lease renewed.',attributes:{tree_id:treeId,agent_id:scope.agentId,task_id:scope.taskId,count:heartbeats}});
     }catch(e){
      audit?.({plugin_id:'collab',event_type:'COLLAB_LEASE_RENEW_FAILED',category:'EC',status:'ERROR',error_code:e?.code||'LEASE_RENEW_FAILED',message:'Lease renewal stopped.',attributes:{tree_id:treeId,agent_id:scope.agentId,task_id:scope.taskId}});
      controller.abort(e);
     }finally{renewing=false}
    },Math.max(1000,heartbeatSeconds*1000));
    const requestModelWithQueue=async(body,sig)=>{
     const startedWait=Date.now();
     for(let attempt=0;;attempt++){
      await verify();
      while(scheduler.active>=scheduler.limit){
       recordStatus(treeId,{waitingResource:(statuses.get(treeId)?.waitingResource||0)+1});
       onEvent?.({type:'resourceWait',treeId,taskId:scope.taskId,agentId:scope.agentId,code:'LOCAL_ACTOR_CAPACITY',attempt});
       // The local slot can be occupied by a valid long-running stream.
       // Wake on release (or a bounded fallback); the existing heartbeat and
       // verified task horizon, not a fixed two-minute queue timer, govern it.
       await waitMs(COLLAB_ADMISSION_POLICY.queueMaxMs,sig,scheduler);
       guard();sig.throwIfAborted();
       if(scheduler.active<scheduler.limit)await verify();
      }
      scheduler.active++;
      let deferredRetryMs=null,streamOwnsSlot=false,released=false;
      const release=()=>{if(released)return;released=true;scheduler.active=Math.max(0,scheduler.active-1);scheduler.notify();};
      try{
       maybeSubmitted=true;
       const res=await api({op:'model',treeId,scope:lease,body},sig,true);
       if(!res.ok&&res.status===429){
        let parsed=null;
        try{parsed=await res.clone().json();}catch{}
        const errCode=parsed?.error?.code;
        if(DEFERRABLE_ADMISSION.has(errCode)){
         maybeSubmitted=false;
         // DB023 distinguishes active rounds from durable READY rows. When
        // genuine execution capacity is occupied, continue while lease and
        // renewable work horizon remain valid; legacy/unknown contention
        // still has the existing bounded retry budget.
        const confirmedCapacity=errCode==='AI_TASK_BUSY'&&parsed?.error?.diagnostic?.admission_schema_version===2&&Number.isSafeInteger(parsed.error.diagnostic.active_rounds)&&parsed.error.diagnostic.active_rounds>0;
        if(!confirmedCapacity&&(Date.now()-startedWait>=COLLAB_ADMISSION_POLICY.maxWaitMs||attempt>=COLLAB_ADMISSION_POLICY.maxWaitAttempts)){
         if(errCode==='AI_TASK_BUSY'||errCode==='AI_REQUEST_BUSY'){
          const diagnostic=sanitizeCollabBudgetDiagnostic({...parsed?.error?.diagnostic,stage:'ADMISSION',queue_wait_ms:Date.now()-startedWait,attempts:attempt+1,provider_request_submitted:false});
          await res.body?.cancel().catch(()=>{});
          return Response.json({error:{code:errCode,diagnostic}},{status:429});
         }
         return res;
        }
         const base=Number.isSafeInteger(parsed?.error?.diagnostic?.retry_after_ms)?parsed.error.diagnostic.retry_after_ms:COLLAB_ADMISSION_POLICY.queueBaseMs;
         deferredRetryMs=Math.min(COLLAB_ADMISSION_POLICY.queueMaxMs,base*Math.pow(1.5,Math.min(attempt,6))+Math.random()*COLLAB_ADMISSION_POLICY.queueJitterMs);
         onEvent?.({type:'resourceWait',treeId,taskId:scope.taskId,agentId:scope.agentId,code:errCode,attempt:attempt+1,retryAfterMs:Math.round(deferredRetryMs)});
         recordStatus(treeId,{executionStatus:'WAITING_RESOURCE',waitingResource:(statuses.get(treeId)?.waitingResource||0)+1});
        }else{
         maybeSubmitted=false;
         return res;
        }
       }else{
        if(!res.ok)maybeSubmitted=false;
        // Headers arrive before model streaming completes. Keep the local
        // admission slot until EOF/cancel/error; the backend remains the
        // cross-tab authority. No buffering or replay of model bytes.
        if(res.ok&&res.body){
         const reader=res.body.getReader();
         const stream=new ReadableStream({
          async pull(c){
           try{const {done,value}=await reader.read();if(done){release();c.close();}else c.enqueue(value);}
           catch(e){release();c.error(e);}
          },
          async cancel(reason){try{await reader.cancel(reason);}finally{release();}}
         });
         const wrapped=new Response(stream,{status:res.status,statusText:res.statusText,headers:res.headers});
         streamOwnsSlot=true;
         return wrapped;
        }
        return res;
       }
      }finally{
       if(!streamOwnsSlot)release();
      }
      if(deferredRetryMs!==null){
       await waitMs(deferredRetryMs,sig,scheduler);
       continue;
      }
     }
    };
    try{
     const turnConfig={...config,profileLevel:scope.profileLevel};
     const snapshot=profileSnapshot({taskId:scope.modelRunId,roomId:treeId,actorId,modelId:config.modelId,modelMode:config.model,profileLevel:scope.profileLevel});
     const executor=createUnifiedAgentExecutor({
      request:requestModelWithQueue,
      tool:async(command,sig,progress,extra)=>{await verify();return tool(command,sig,progress,{...extra,chatAgent:{...extra.chatAgent,actorId,treeId,lease,verify},chatRuntime:null})},
      artifact:artifact?async options=>{await verify();assertScopedPluginOperation(scope,options.command,'artifact');return artifact({...options,verifyScope:verify,collabScope:scopeMeta})}:null,
      plugin:plugin?async options=>{await verify();assertScopedPluginOperation(scope,options.command);return plugin({...options,verifyScope:verify,collabScope:scopeMeta})}:null,audit,
     });
     const pendingUpdatesForTask=()=>((requirementUpdates.get(treeId)||[]).filter(u=>!u.deliveredTasks.has(scope.taskId)));
     const consumeUpdatesForTask=()=>{
      const pending=pendingUpdatesForTask();
      if(!pending.length)return null;
      for(const u of pending)u.deliveredTasks.add(scope.taskId);
      const text=['[Live Requirement Update from Main Agent — '+pending.length+' update(s)]',...pending.map((u,i)=>(pending.length>1?(i+1)+'. ':'')+u.summary)].join('\n');
      return {batchId:pending.at(-1).batchId,itemIds:pending.map(u=>u.batchId),userMessage:{role:'user',content:text,_liveBatch:true}};
     };
     const initialUpdates=consumeUpdatesForTask();
     const turnParams=context||initialUpdates?{...(context?{delegatedContext:context}:{}),...(initialUpdates?{liveRequirementUpdates:initialUpdates.userMessage.content}:{})}:null;
     const turn=await executor.executeAgentTurn({
      scope,config:turnConfig,snapshot,previous,params:turnParams,signal:combined,onEvent,
      hasLiveInjection:()=>pendingUpdatesForTask().length>0,
      drainLiveInjection:async()=>consumeUpdatesForTask(),
     });
     const cancelSignal=turn.errorCode==='COLLAB_CANCEL_REQUESTED'||taskEntry.cancelRequested||combined.aborted;
     if(cancelSignal){
      const cleanupSig=AbortSignal.timeout(10000);
      try{
       if(turn.errorCode?.includes('UNKNOWN_OUTCOME')||maybeSubmitted&&!turn.errorCode)throw fail('COLLAB_RECONCILIATION_REQUIRED');
       const res=await api({op:'complete',treeId,scope:lease,outcome:'CANCELLED',result:turn.result||'',errorCode:'CANCELLED',lpsTaskIds:[...new Set(turn.lpsReceipts.map(r=>r.task_id).filter(Boolean))]},cleanupSig);
       onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:done:CANCELLED`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:'CANCELLED',revision:3});
       return res;
      }catch(ce){
       if(ce?.code==='COLLAB_RECONCILIATION_REQUIRED'){
        onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:done:UNKNOWN_OUTCOME`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:'UNKNOWN_OUTCOME',revision:3});
        return await api({op:'reconcile',treeId,taskId:scope.taskId,confirmedStopped:true},cleanupSig).catch(()=>{throw ce;});
       }
       throw ce;
      }
     }
     if(turn.errorCode?.includes('UNKNOWN_OUTCOME')||turn.errorCode==='STALE_FENCING_TOKEN'){
      onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:done:UNKNOWN_OUTCOME`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:'UNKNOWN_OUTCOME',revision:3});
      throw fail('COLLAB_RECONCILIATION_REQUIRED');
     }
     await verify();
     const outcome=turn.outcome==='WAITING'&&turn.waitFor?.length?'WAITING':turn.outcome==='SUCCEEDED'?'SUCCEEDED':'FAILED';
     const res=await api({op:'complete',treeId,scope:lease,outcome,result:new TextEncoder().encode(JSON.stringify(turn.result||'')).length<=16384?(turn.result||''):'[Result exceeds bounded collaboration result storage]',waitFor:turn.waitFor||[],errorCode:turn.errorCode||null,lpsTaskIds:[...new Set(turn.lpsReceipts.map(r=>r.task_id).filter(Boolean))]},combined);
     onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:done:${outcome}`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:outcome==='WAITING'?'PAUSED':outcome,revision:outcome==='WAITING'?2:3});
     return res;
    }catch(err){
     if(err?.code==='COLLAB_RECONCILIATION_REQUIRED'){
      onEvent?.({type:'collabProgress',eventId:`collab:${treeId}:${scope.taskId}:err:UNKNOWN_OUTCOME`,treeId,taskId:scope.taskId,operationId:scope.modelRunId||null,parentTaskId:scope.parentTaskId||null,state:'UNKNOWN_OUTCOME',revision:3});
     }
     throw err;
    }finally{
     clearInterval(timer);controller.abort();treeControllers.delete(scope.taskId);scheduler.notify();progressFor(treeId).notify();
    }
   }
   // Parallel slots are claimed atomically on the server. No whole-tree
   // snapshot is submitted by the browser; the parent WAITING lease is freed.
   let schedulingError=null;
   try{
    for(let wave=0;;wave++){
     if(wave>0&&wave%COLLAB_LIFECYCLE_POLICY.schedulerYieldEvery===0)await new Promise(resolve=>setTimeout(resolve,0));
     guard();signal?.throwIfAborted();
     const batch=[];let waitingRetryMs=null;
     for(let i=0;i<Math.max(1,initial.limits.maxConcurrentAgents);i++){
      try{
       const claimed=await api({op:'claim',treeId,originRoomId:roomId},signal);
       // Start renewal/execution immediately; later claim failures cannot strand
       // previously claimed tasks. Promise.all always observes all launched work.
       batch.push({taskId:claimed.scope.taskId,work:execute(claimed).then(value=>({value}),error=>({error}))});
      }catch(e){
       if(e.code==='COLLAB_WAITING_RESOURCE'){waitingRetryMs=e.retryAfterMs??COLLAB_ADMISSION_POLICY.queueBaseMs;break;}
       if(e.code==='COLLAB_CANCEL_REQUESTED'){schedulingError=null;break;}
       if(!['COLLAB_NO_READY_TASK','COLLAB_SLOT_LIMIT'].includes(e.code))schedulingError=e.code||'COLLAB_STORAGE_UNAVAILABLE';
       break;
      }
     }
     if(!batch.length){
      if(waitingRetryMs!==null){await waitMs(waitingRetryMs,signal,scheduler);continue;}
      break;
     }
     const completed=await Promise.all(batch.map(async x=>({taskId:x.taskId,...await x.work})));
     for(const entry of completed){
      if(entry.error){
       if(entry.error.code==='COLLAB_CANCEL_REQUESTED')outcomes.push({taskId:entry.taskId,state:'CANCELLED',errorCode:'COLLAB_CANCEL_REQUESTED'});
       else{schedulingError=entry.error.code||'COLLAB_RECONCILIATION_REQUIRED';outcomes.push({taskId:entry.taskId,state:'UNCONFIRMED',errorCode:schedulingError});}
      }else outcomes.push(entry.value);
     }
     if(schedulingError)break;
    }
   }finally{
    taskControllers.delete(treeId);
   }
   const treeData=(await api({op:'inspect',treeId,originRoomId:roomId},signal?.aborted?AbortSignal.timeout(5000):signal)).tree;
   const counts=Object.create(null);
   for(const task of treeData.tasks)counts[task.state]=(counts[task.state]||0)+1;
   const terminal=(counts.SUCCEEDED||0)+(counts.FAILED||0)+(counts.CANCELLED||0);
   const unconfirmed=(treeData.tasks||[]).some(t=>t.reconciliationRequired===true||t.errorCode==='UNKNOWN_OUTCOME');
   const executionStatus=unconfirmed||schedulingError?'RECONCILIATION_REQUIRED':terminal!==treeData.tasks.length?'WAITING':counts.SUCCEEDED===treeData.tasks.length?'SUCCEEDED':counts.CANCELLED===treeData.tasks.length?'CANCELLED':counts.SUCCEEDED?'PARTIAL_SUCCESS':'FAILED';
   recordStatus(treeId,{executionStatus,counts,errorCode:schedulingError});
   return {runtimeEnabled:true,tree:treeData,outcomes,executionStatus,counts,errorCode:schedulingError};
  })();
  active.set(treeId,promise);
  try{return await promise}catch(e){recordStatus(treeId,{executionStatus:'FAILED',errorCode:e?.code||'COLLAB_FAILED'});throw e;}finally{active.delete(treeId);progressFor(treeId).notify()}
 }
 // A control command may launch the browser runner without waiting for all
 // child tasks. Its lifetime is the originating execution, not that command.
 async function start(treeId,{signal=null,inspected=null}={}){
  guard();signal?.throwIfAborted();lifecycleSignal?.throwIfAborted();
  if(!config?.key||!isByok(config.model))throw fail('COLLAB_BYOK_REQUIRED');
  if(active.has(treeId))return {runtimeEnabled:true,treeId,executionStatus:'RUNNING',accepted:true};
  const initial=inspected??(await api({op:'inspect',treeId,originRoomId:roomId},signal)).tree;
  if(initial?.mode!=='AUTONOMOUS'||initial.originRoomId!==roomId||initial.id!==treeId)throw fail('COLLAB_AUTHORITY_REQUIRED');
  const work=run(treeId,{signal:lifecycleSignal??signal,inspected:initial});
  const observed=work.then(value=>({value}),error=>({error}));
  background.set(treeId,observed);
  return {runtimeEnabled:true,treeId,executionStatus:'RUNNING',accepted:true,renewableTime:initial.renewableTime===true,workDeadline:initial.deadline};
 }
 // Browser-only outer control wait. Each requested task remains server-owned.
 // No model rounds while waiting; use local settlement pulses and a slow
 // fallback refresh for remote state changes. Respect caller cancellation and
 // permission guards and never restart a stopped/indeterminate tree in a loop.
 async function awaitTasks(treeId,{taskIds,signal=null,timeoutMs=null,collect,commandGuard=()=>{}}={}){
  if(!Array.isArray(taskIds)||!taskIds.length||typeof collect!=='function'||
     (timeoutMs!==null&&(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>CHAT_POLICY.maxTaskMs)))throw fail('COLLAB_INVALID_TASK');
  const combined=linkAbortSignals(signal,lifecycleSignal);
  const deadline=timeoutMs===null?Infinity:Date.now()+timeoutMs;
  const guardWait=()=>{combined?.throwIfAborted();guard();commandGuard();};
  const pulse=progressFor(treeId);
  guardWait();
  let snap=await collect(combined);
  guardWait();
  if(snap.allDone||snap.executionStatus==='RECONCILIATION_REQUIRED'||snap.treeState==='STOPPED')return {...snap,runnerStatus:getStatus(treeId)};
  await start(treeId,{signal:combined});
  for(;;){
   guardWait();
   const revision=pulse.revision;
   snap=await collect(combined);
   guardWait();
   if(snap.allDone||snap.executionStatus==='RECONCILIATION_REQUIRED'||snap.treeState==='STOPPED')
    return {...snap,runnerStatus:getStatus(treeId)};
   if(!active.has(treeId)){
    const status=getStatus(treeId);
    // Runner cannot confirm completion; never report success or poll a dead tree.
    return {...snap,executionStatus:status?.executionStatus==='RECONCILIATION_REQUIRED'?'RECONCILIATION_REQUIRED':'WAITING',runnerStatus:status};
   }
   const remaining=deadline-Date.now();
   if(remaining<=0)return {...snap,awaitTimedOut:true,runnerStatus:getStatus(treeId)};
   if(pulse.revision!==revision)continue;
   await waitMs(Math.min(remaining,COLLAB_LIFECYCLE_POLICY.awaitRefreshMs),combined,pulse);
  }
 }
 async function joinStarted(){
  const current=[...background.entries()];const results=await Promise.all(current.map(async ([treeId,work])=>({treeId,...await work})));
  for(const [treeId,work] of current)if(background.get(treeId)===work)background.delete(treeId);
  return results;
 }
 return Object.freeze({run,start,awaitTasks,joinStarted,signalCancel,getStatus,activeTreeIds,notifyRequirementUpdate});
}
