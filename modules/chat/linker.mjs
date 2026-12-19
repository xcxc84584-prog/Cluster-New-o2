import {processInput} from './ai-io-processor/input.mjs';
import {processOutput} from './ai-io-processor/output.mjs';
import {requestModel} from './ai-chat-interface/task.mjs';
import {invokeWPSTool} from './wps-linker.mjs';
export function createChatLinker({request,tool,audit=()=>true}){
 return Object.freeze({async run({messages,config,signal,runId,emit,publish,getOutput}){
  const source='modules/chat/linker.mjs',started=performance.now(),seen=new Set();
  const log=(task,status,error=null)=>audit({plugin_id:'chat',task_id:task,chain_id:'CHAT_V1',chain_run_id:runId,category:'EC',event_type:'CHAT_TASK',status,error_code:error,message:task+' '+status,attributes:{source},duration_ms:Math.round(performance.now()-started)});
  try{
   log('input','STARTED');const input=await processInput(messages,{runId});log('input','SUCCESS');
   const contexts=[];const history=input.map(m=>({role:m.role==='assistant'?'assistant':'user',content:m.text}));
   for(let round=0;round<12;round++){
    signal.throwIfAborted();log('model','STARTED');
    // The old per-room setting is intentionally ignored. The tool still runs only
    // through the validated, actor-scoped WPS host and its permission/approval gates.
    const response=await requestModel(request,config,history,true,signal,contexts);
    for await(const e of response.events){const {part,usage,model}=response.consume(e);if(part)emit({type:'delta',text:part});if(usage){emit({type:'usage',usage,model});audit({plugin_id:'ai-chat-interface',task_id:'provider.usage',chain_run_id:runId,category:'PERF',event_type:'MODEL_USAGE',status:'SUCCESS',message:'Provider usage received.',duration_ms:Math.round(performance.now()-started),attributes:{source:'modules/chat/ai-chat-interface/task.mjs',input_tokens:usage.input,output_tokens:usage.output,cached_tokens:usage.cached}})}}
    const result=response.result();log('model','SUCCESS');
    if(result.finish!=='tool_calls'){
     if(!['stop','length'].includes(result.finish))throw Object.assign(Error('MODEL_INCOMPLETE'),{code:'MODEL_INCOMPLETE'});await publish();await processOutput(getOutput(),{runId});log('output','SUCCESS');return;
    }
    if(!result.calls.length)throw Object.assign(Error('MODEL_INCOMPLETE'),{code:'MODEL_INCOMPLETE'});
    contexts.push(result.providerItems||[]);history.push({role:'assistant',content:result.text||null,tool_calls:result.calls});
    for(const call of result.calls){
     signal.throwIfAborted();if(!call.id||seen.has(call.id))throw Object.assign(Error('DUPLICATE_TOOL_CALL'),{code:'DUPLICATE_TOOL_CALL'});seen.add(call.id);
     const result=await invokeWPSTool(call,async(command,signal)=>{if(log('wps','STARTED')===false)throw Error('AUDIT_UNAVAILABLE');return tool(command,signal)},event=>{emit(event);if(event.data?.state!=='running')audit({plugin_id:'chat-wps-linker',task_id:'wps.invoke',chain_id:'CHAT_V1',chain_run_id:runId,operation_id:event.data.operationId||null,category:'EC',event_type:'WPS_TOOL_END',status:event.data.status||'ERROR',error_code:event.data.error||null,message:'WPS tool completed.',duration_ms:event.data.durationMs,attributes:{source:'modules/chat/wps-linker.mjs',operation:event.op}})},signal);
     history.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)});
    }
   }
   throw Object.assign(Error('TOOL_ROUND_LIMIT'),{code:'TOOL_ROUND_LIMIT'});
  }catch(e){log('chain',signal.aborted?'CANCELLED':'ERROR',e.code||'CHAT_FAILED');throw e}
 }});
}
