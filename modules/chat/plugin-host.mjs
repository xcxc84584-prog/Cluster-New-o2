// Chat host integration for Imagine x Web Plugin V1.2 (PRD-09, PRD-13, PRD-14, PRD-34).
// Binds plugin execution to actor, room, and live message targets; converts
// generated/edited images directly into viewable Chat attachments without
// embedding Base64 inside tool return JSON.
import {createPluginGateway} from '../plugin-core/gateway.mjs';
import {createPluginTaskLedger} from '../plugin-core/task-ledger.mjs';
import {createImageRefStore,createImagineHandler,toChatImageAttachment} from '../imagine/adapter.mjs';
import {createModelServerStore} from '../web/providers.mjs';
import {createWebHandler} from '../web/engine.mjs';

const IMAGE_OUTPUT_ACTIONS=new Set(['generate','edit','convert','resize','crop']);

export function createChatPlugins({
 actorId,
 roomId,
 authorize=async()=>true,
 audit=()=>true,
 publish=null,
 providers={},
 refStore=createImageRefStore(),
 modelServerStore=createModelServerStore(),
 taskLedger=createPluginTaskLedger(),
 now=Date.now,
}={}){
 let context=null,serial=Promise.resolve();
 const imagineHandler=createImagineHandler({
  provider:providers.imagine??null,
  processor:providers.processor,
  refStore,
  resolveSource:providers.resolveSource??null,
 });
 const webHandler=createWebHandler({
  searchProvider:providers.search??null,
  fetcher:providers.fetcher,
  resolveHost:providers.resolveHost??null,
  modelServerStore,
  probeProvider:providers.probe??null,
  testRunner:providers.testRunner??null,
  now,
 });
 const gateway=createPluginGateway({
  handlers:{imagine:imagineHandler,web:webHandler.handle},
  authorize,
  audit,
  quota:providers.quota??null,
  now,
 });

 function run(options,target=null){
  const job=serial.then(async()=>{
   context={target};
   const taskKey=options?.idempotencyKey??null;
   const tracked=taskLedger.begin({
    taskId:options?.taskId,
    plugin:String(options?.command||'').startsWith('web ')?'web':'imagine',
    action:String(options?.command||'').split(' ')[1]||'run',
    executionScope:options?.executionScope||'SAME_DOCUMENT',
    idempotencyKey:taskKey,
   });
   try{
    const result=await gateway.dispatch({
     source:options?.source||'chat',
     actorId,
     roomId,
     taskId:options?.taskId??tracked.task_id,
     agentSession:options?.agentSession??null,
     command:options?.command,
     payload:options?.payload??null,
     signal:options?.signal??null,
     onProgress:options?.onProgress,
    });
    if(result.status==='SUCCESS'&&result.plugin==='imagine'&&IMAGE_OUTPUT_ACTIONS.has(result.action)&&context?.target&&typeof publish==='function'){
     const imgs=Array.isArray(result.summary?.images)
      ?result.summary.images
      :(result.result_ref?[result.summary]:[]);
     const publishedRefs=[];
     const guard=()=>{if(options?.signal?.aborted)throw Object.assign(new Error('PLUGIN_CANCELLED'),{code:'PLUGIN_CANCELLED'});};
     for(const img of imgs){
      const id=img?.ref_id||result.result_ref;
      const bytes=id?refStore.getBytes(id):null;
      if(!bytes)continue;
      const attachment=toChatImageAttachment({id,name:img?.name||null,bytes,sourceRef:img?.source_ref??null,taskId:result.task_id});
      guard();
      await publish(context.target,attachment,guard);
      publishedRefs.push(id);
     }
     if(publishedRefs.length&&typeof options?.onProgress==='function'){
      try{options.onProgress({phase:'PUBLISHING_TO_CHAT',state:'running',done:publishedRefs.length,total:publishedRefs.length,unit:'image'});}catch{}
     }
    }
    taskLedger.update(tracked.task_id,{
     state:result.status==='SUCCESS'?'DONE':result.status==='CANCELLED'?'CANCELLED':'FAILED',
     result_ref:result.result_ref??null,
     error_code:result.error_code??null,
    });
    return result;
   }catch(err){
    taskLedger.update(tracked.task_id,{state:'FAILED',error_code:err?.code||'PLUGIN_EXECUTION_FAILED'});
    throw err;
   }finally{
    context=null;
   }
  });
  serial=job.catch(()=>{});
  return job;
 }

 return Object.freeze({run,refStore,modelServerStore,taskLedger});
}
