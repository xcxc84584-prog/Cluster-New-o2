// Unified Main / Subagent execution core (PRD 01, 05, 11).
// Reuses createChatLinker verbatim so Main and Subagent share identical model
// invocation, SSE streaming, tool loop, retry suppression, usage metering, and
// checkpointing. Only identity (scope), parent/child lineage, and isolated
// task context differ. All permissions remain strictly enforced by the caller.
import {isByok} from '../core/ai-profile.mjs';
import {createChatLinker} from '../chat/linker.mjs';
import {childTraceContext,linkAbortSignals} from '../core/execution-contract.mjs';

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
  const events=[];
  const combinedSignal=linkAbortSignals(signal)||new AbortController().signal;

  const seededMessages=Array.isArray(messages)?messages.map(m=>({...m})):[];
  if(!seededMessages.length&&typeof scope?.prompt==='string'){
   const parts=[scope.prompt];
   if(scope.modelRunId)parts.push('[Collab task identity] '+JSON.stringify({treeId:scope.treeId,agentId:scope.agentId,taskId:scope.taskId})+'\nUse wps collab agent spawn/dispatch/await/collect with this tree ID. Only use authorized tools; do not bypass the fenced transaction path.');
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
    runId,
    snapshot,
    resume,
    checkpoint,
    beforeToolRound,
    readAttachment,
    artifact,
    plugin,
    emit:event=>{
     if(event?.type==='delta'&&typeof event.text==='string')outputText+=event.text;
     if(event?.type==='usage'&&event.usage){
      const total=Number.isSafeInteger(event.usage.total)?event.usage.total:(Number.isSafeInteger(event.usage.input)&&Number.isSafeInteger(event.usage.output)?event.usage.input+event.usage.output:null);
      if(total!==null)reportedUsage=(reportedUsage??0)+total;
     }
     events.push(event);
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
    attributes:{used_tokens:reportedUsage,lps_receipts:lpsReceipts.length},
   });

   return Object.freeze({
    outcome:outcome?.paused?'WAITING':'SUCCEEDED',
    result:outputText,
    usedTokens:reportedUsage??0,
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
    usedTokens:reportedUsage??0,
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
export function createBrowserCollabRunner({actorId,roomId,config,api,tool,artifact,plugin,audit,onEvent,profileSnapshot,guard=()=>{}}){
 const fail=code=>Object.assign(Error(code),{code});
 const active=new Map();
 async function run(treeId,{signal=null}={}){
  if(active.has(treeId))return active.get(treeId);
  if(!config?.key||!isByok(config.model))throw fail('COLLAB_BYOK_REQUIRED');
  const promise=(async()=>{
   const initial=(await api({op:'inspect',treeId,originRoomId:roomId},signal)).tree;
   if(initial?.mode!=='AUTONOMOUS'||initial.originRoomId!==roomId)throw fail('COLLAB_AUTHORITY_REQUIRED');
   const outcomes=[];
   async function execute(claim){
    const {scope,previous,context,heartbeatSeconds}=claim;
    if(scope.treeId!==treeId)throw fail('COLLAB_AUTHORITY_REQUIRED');
    const controller=new AbortController(),combined=linkAbortSignals(signal,controller.signal);
    const lease={taskId:scope.taskId,agentId:scope.agentId,fence:scope.fence,generation:scope.generation};
    const verify=async()=>{guard();combined.throwIfAborted();await api({op:'verify',treeId,scope:lease},combined);combined.throwIfAborted();guard();};
    let renewing=false;
    const timer=setInterval(async()=>{
     if(renewing||combined.aborted)return;renewing=true;
     try{await api({op:'renew',treeId,scope:lease},combined)}catch{controller.abort()}finally{renewing=false}
    },Math.max(1000,heartbeatSeconds*1000));
    try{
     const turnConfig={...config,profileLevel:scope.profileLevel};
     const snapshot=profileSnapshot({taskId:scope.modelRunId,roomId:treeId,actorId,modelId:config.modelId,modelMode:config.model,profileLevel:scope.profileLevel});
     const executor=createUnifiedAgentExecutor({
      request:async(body,sig)=>{await verify();return api({op:'model',treeId,scope:lease,body},sig,true)},
      tool:async(command,sig,progress,extra)=>{await verify();return tool(command,sig,progress,{...extra,chatAgent:{...extra.chatAgent,actorId,treeId,lease,verify},chatRuntime:null})},
      artifact:artifact?async options=>{await verify();return artifact(options)}:null,
      plugin:plugin?async options=>{await verify();return plugin(options)}:null,audit,
     });
     const turn=await executor.executeAgentTurn({scope,config:turnConfig,snapshot,previous,params:context?{delegatedContext:context}:null,signal:combined,onEvent});
     if(combined.aborted||turn.errorCode?.includes('UNKNOWN_OUTCOME')||turn.errorCode==='STALE_FENCING_TOKEN')throw fail('COLLAB_RECONCILIATION_REQUIRED');
     await verify();
     const outcome=turn.outcome==='WAITING'&&turn.waitFor?.length?'WAITING':turn.outcome==='SUCCEEDED'?'SUCCEEDED':'FAILED';
     return api({op:'complete',treeId,scope:lease,outcome,result:new TextEncoder().encode(JSON.stringify(turn.result||'')).length<=16384?(turn.result||''):'[Result exceeds bounded collaboration result storage]',waitFor:turn.waitFor||[],errorCode:turn.errorCode||null,lpsTaskIds:[...new Set(turn.lpsReceipts.map(r=>r.task_id).filter(Boolean))]},combined);
    }finally{clearInterval(timer);controller.abort()}
   }
   // Parallel slots are claimed atomically on the server. No whole-tree
   // snapshot is submitted by the browser; the parent WAITING lease is freed.
   for(let wave=0;wave<64;wave++){
    guard();signal?.throwIfAborted();
    const batch=[];
    for(let i=0;i<Math.max(1,initial.limits.maxConcurrentAgents);i++){
     try{batch.push(await api({op:'claim',treeId,originRoomId:roomId},signal))}
     catch(e){if(!['COLLAB_NO_READY_TASK','COLLAB_SLOT_LIMIT'].includes(e.code))throw e;break}
    }
    if(!batch.length)break;
    const completed=await Promise.allSettled(batch.map(execute));
    for(const entry of completed){if(entry.status==='rejected')throw entry.reason;outcomes.push(entry.value)}
   }
   return {runtimeEnabled:true,tree:(await api({op:'inspect',treeId,originRoomId:roomId},signal)).tree,outcomes};
  })();
  active.set(treeId,promise);
  try{return await promise}finally{active.delete(treeId)}
 }
 return Object.freeze({run});
}
