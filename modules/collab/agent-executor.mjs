// Unified Main / Subagent execution core (PRD 01, 05, 11).
// Reuses createChatLinker verbatim so Main and Subagent share identical model
// invocation, SSE streaming, tool loop, retry suppression, usage metering, and
// checkpointing. Only identity (scope), parent/child lineage, and isolated
// task context differ. All permissions remain strictly enforced by the caller.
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
  const runId=scope?.taskId||crypto.randomUUID();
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
   if(result?.result?.signature&&result?.result?.command){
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
