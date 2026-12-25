// Chat host integration for Imagine x Web Plugin V1.2 R2 (PRD-03, PRD-04, PRD-05, PRD-07, PRD-17).
// Binds plugin execution to actor, room, and live message targets; uses a bounded
// keyed concurrency scheduler (parallel reads, serialized same-resource writes),
// fail-closed authorization, actor-scoped persistence, and atomic batch image publishing.
import {createPluginGateway,parsePluginCommand} from '../plugin-core/gateway.mjs';
import {createKeyedScheduler} from '../plugin-core/concurrency.mjs';
import {createPluginTaskLedger,makeScopedIdempotencyKey} from '../plugin-core/task-ledger.mjs';
import {createImageRefStore,createImagineHandler,toChatImageAttachment,decodeModelServerImageBase64,preflightModelServerImage,imagineFailure} from '../imagine/adapter.mjs';
import {createModelServerStore} from '../web/providers.mjs';
import {createWebHandler} from '../web/engine.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {IMAGINE_WEB_POLICY,PROFILE_VERSION,DEFAULT_PROFILE} from '../core/ai-main-core.mjs';
import {IMAGINE_STREAM_TYPE,readImagineBinaryResponse,sanitizeStreamDiagnostic} from '../imagine/image-stream.mjs';

const IMAGE_OUTPUT_ACTIONS=new Set(['generate','edit','convert','resize','crop']);
const SERIALIZED_WEB_ACTIONS=new Set(['http.post','model_server.set','model_server.reset','model_server.import','model_server.calibrate']);

export function createChatPlugins({
 actorId,
 roomId,
 authorize=null,
 getPermissionVersion=()=>1,
 audit=()=>true,
 publish=null,
 publishBatch=null,
 storage=null,
 onInvalidate=null,
 providers={},
 maxConcurrent=4,
 maxQueue=32,
 refStore=createImageRefStore(),
 modelServerStore=null,
 taskLedger=null,
 onSearchUsage=async()=>{},
 now=Date.now,
}={}){
 const effectiveModelStore=modelServerStore||createModelServerStore({
  storage,
  namespace:`cluster:model-servers:v1:${actorId||'local'}`,
  onInvalidate,
  now,
 });
 const effectiveLedger=taskLedger||createPluginTaskLedger({
  storage,
  namespace:`cluster:plugin-tasks:v2:${actorId||'local'}`,
  now,
 });
 const scheduler=createKeyedScheduler({maxConcurrent,maxQueue});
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
  egressPolicy:providers.egressPolicy??'STRICT_FAIL_CLOSED',
  trustedProxyOrigin:providers.trustedProxyOrigin??null,
  allowUnpinnedFetch:providers.allowUnpinnedFetch??false,
  pinnedTransport:providers.pinnedTransport??false,
  modelServerStore:effectiveModelStore,
  probeProvider:providers.probe??null,
  testRunner:providers.testRunner??null,
  onSearchUsage,
  now,
 });
 const gateway=createPluginGateway({
  handlers:{imagine:imagineHandler,web:webHandler.handle},
  authorize:typeof authorize==='function'?authorize:null,
  getPermissionVersion,
  audit,
  quota:providers.quota??null,
  now,
 });

 function resolveSchedule(command){
  try{
   const {spec,params}=parsePluginCommand(command,gateway.registry);
   const isImagineMutation=spec.plugin==='imagine'&&IMAGE_OUTPUT_ACTIONS.has(spec.action);
   const isWebMutation=spec.plugin==='web'&&SERIALIZED_WEB_ACTIONS.has(spec.action);
   const serialize=isImagineMutation||isWebMutation;
   const targetId=params?.['source-ref']||params?.id||params?.url||'room';
   return {key:`${roomId||'room'}:${spec.plugin}:${targetId}`,serialize,plugin:spec.plugin,action:spec.action};
  }catch{
   return {key:`${roomId||'room'}:unknown`,serialize:false,plugin:'unknown',action:'run'};
  }
 }

 function run(options,target=null){
  const cmd=String(options?.command||'');
  const schedule=resolveSchedule(cmd);
  // One receipt per provider call without replacing the actual Chat Task ID.
  const receiptId=options?.callId&&options?.taskId?makeScopedIdempotencyKey({actorId:actorId||'local',command:JSON.stringify([roomId,options.taskId]),userKey:options.callId}):options?.taskId;

  const scopedIdem=options?.idempotencyKey
   ?makeScopedIdempotencyKey({actorId:actorId||'local',command:cmd,inputDigest:options?.inputDigest||'',userKey:options.idempotencyKey})
   :null;

  return scheduler.run({key:schedule.key,serialize:schedule.serialize},async()=>{
   if(options?.callId&&receiptId&&effectiveLedger.get(receiptId))throw createLocatedError('DUPLICATE_TOOL_CALL','modules/chat/plugin-host.mjs:run');
   await options?.verifyScope?.();
   const tracked=effectiveLedger.begin({
    taskId:receiptId,
    actorId:actorId||'local',
    plugin:schedule.plugin,
    action:schedule.action,
    executionScope:options?.executionScope||'SAME_DOCUMENT',
    hasDurableWorker:Boolean(options?.hasDurableWorker),
    idempotencyKey:scopedIdem,
    initialState:'RUNNING',
   });

   // Deduplicated retry of an already-completed task returns without re-publishing.
   if(tracked.deduplicated&&tracked.state==='DONE'){
    return Object.freeze({
     task_id:tracked.task_id,
     operation_id:tracked.operation_id,
     plugin:tracked.plugin,
     action:tracked.action,
     phase:'DONE',
     status:'SUCCESS',
     progress:null,
     result_ref:tracked.result_ref,
     summary:{deduplicated:true,published_refs:tracked.published_refs},
     usage:null,
     error_code:null,
     error:null,
     deduplicated:true,
    });
   }

   const activeTaskId=options?.taskId??tracked.task_id;
   try{
    let permissionGuard=()=>true;
    const result=await gateway.dispatch({
     source:options?.source||'chat',
     actorId,
     roomId,
     taskId:activeTaskId,
     callId:options?.callId??null,
     agentSession:options?.agentSession??null,
     permissionVersion:options?.permissionVersion,
     idempotencyKey:scopedIdem,
     command:options?.command,
     payload:options?.payload??null,
     signal:options?.signal??null,
     onProgress:options?.onProgress,
     onAuthorized:guard=>{permissionGuard=guard;},
     verifyExecution:options?.verifyScope,collabScope:options?.collabScope,
    });

    if(result.status==='SUCCESS'&&result.plugin==='imagine'&&IMAGE_OUTPUT_ACTIONS.has(result.action)&&target&&(typeof publishBatch==='function'||typeof publish==='function')){
     const imgs=Array.isArray(result.summary?.images)
      ?result.summary.images
      :(result.result_ref?[result.summary]:[]);
     const staged=[];
     const guard=()=>{permissionGuard();if(options?.signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/chat/plugin-host.mjs:publish','Publish cancelled');};
     for(const img of imgs){
      const id=img?.ref_id||result.result_ref;
      const bytes=id?refStore.getBytes(id):null;
      if(!bytes)throw createLocatedError('IMAGINE_BLOB_MISSING','modules/chat/plugin-host.mjs:publish');
      const attachment=toChatImageAttachment({id,name:img?.name||null,bytes,sourceRef:img?.source_ref??null,taskId:result.task_id});
      staged.push({id,attachment});
     }
     if(staged.length){
      effectiveLedger.update(tracked.task_id,{state:'PUBLISHING',stage:'PUBLISHING_TO_CHAT',result_ref:result.result_ref??null});
      if(typeof options?.onProgress==='function'){
       try{options.onProgress({task_id:activeTaskId,plugin:'imagine',action:result.action,phase:'PUBLISHING_TO_CHAT',state:'running',done:0,total:staged.length,unit:'image'});}catch{}
      }
      const publishedRefs=[];
      try{
       await options?.verifyScope?.();guard();
       if(typeof publishBatch==='function'){
        await publishBatch(target,staged.map(s=>s.attachment),guard);
        for(const s of staged)publishedRefs.push(s.id);
       }else{
        for(const s of staged){
         guard();
         await publish(target,s.attachment,guard);
         publishedRefs.push(s.id);
        }
       }
      }catch(pubErr){
       // Roll back unreferenced generated blobs for this failed publish (PRD-07).
       const stagedReceipts=staged.map(s=>({ref_id:s.id,mime:s.attachment?.type||null,size:s.attachment?.size??null,sha256:s.attachment?.sha256||null}));
       for(const s of staged)if(!publishedRefs.includes(s.id))refStore.delete(s.id);
       const errCode=pubErr?.code||'IMAGINE_PUBLISH_FAILED';
       effectiveLedger.update(tracked.task_id,{state:'FAILED',stage:'PUBLISHING_FAILED',published_refs:publishedRefs,error_code:errCode});
       throw createLocatedError(errCode,'modules/chat/plugin-host.mjs:publish',pubErr?.message||'Atomic image publish failed',null,{
        diagnostic:{code:errCode,error_code:errCode,stage:'PUBLISH',module:'modules/chat/plugin-host.mjs',provider_request_submitted:true,retryable:false,persistent_staging:false,images:stagedReceipts},
       });
      }
      if(typeof options?.onProgress==='function'){
       try{options.onProgress({task_id:activeTaskId,plugin:'imagine',action:result.action,phase:'PUBLISHING_TO_CHAT',state:'running',done:publishedRefs.length,total:staged.length,unit:'image'});}catch{}
      }
      effectiveLedger.update(tracked.task_id,{state:'DONE',stage:'DONE',result_ref:result.result_ref??null,published_refs:publishedRefs,error_code:null});
      const scope=options?.collabScope;
      try{await audit({plugin_id:'imagine',event_type:'IMAGINE_ATTACHMENT_PUBLISHED',task_id:activeTaskId,chain_id:'CHAT_V2',chain_run_id:activeTaskId,trace_id:scope?.treeId||activeTaskId,operation_id:result.operation_id,status:'SUCCESS',category:'EC',attributes:{room_id:roomId,tree_id:scope?.treeId??null,agent_id:scope?.agentId??null,collab_task_id:scope?.taskId??null,published_refs:publishedRefs,count:publishedRefs.length}})}catch{/* Existing artifact receipt is authoritative. */}
      return result;
     }
    }

    effectiveLedger.update(tracked.task_id,{
     state:result.status==='SUCCESS'?'DONE':result.status==='CANCELLED'?'CANCELLED':'FAILED',
     result_ref:result.result_ref??null,
     error_code:result.error_code??null,
    });
    return result;
   }catch(err){
    try{
     const cur=effectiveLedger.get(tracked.task_id);
     if(cur&&cur.state!=='FAILED'&&cur.state!=='CANCELLED'&&cur.state!=='DONE'){
      effectiveLedger.update(tracked.task_id,{state:err?.code==='PLUGIN_CANCELLED'?'CANCELLED':'FAILED',error_code:err?.code||'PLUGIN_EXECUTION_FAILED'});
     }
    }catch{}
    throw err;
   }
  });
 }

 return Object.freeze({
  run,
  refStore,
  modelServerStore:effectiveModelStore,
  taskLedger:effectiveLedger,
  getSchedulerStats:()=>scheduler.getStats(),
  getAuthStats:()=>gateway.getAuthStats(),
  getSingleflightStats:()=>webHandler.getSingleflightStats(),
  getWebCacheStats:()=>webHandler.getCacheStats(),
 });
}

/**
 * Same authenticated Worker request as the Chat model call. The only key source
 * is the originating room's existing bound ModelServer config; never read keys
 * from the model's command/payload. No key is persisted by the image adapter.
 */
export function createWorkerImagineProvider({request,collabRequest,getModelConfig=()=>({model:'none'})}={}){
 return Object.freeze({
  async generate({prompt,provider,model,size,format,quality,count,seed,signal,context}={}){
   signal?.throwIfAborted();
   const mc=getModelConfig()||{};
   const config=preflightModelServerImage({agentMode:mc.model,key:mc.key,provider,model,prompt,size,format,quality,count,seed});
   if(typeof request!=='function'||context?.source!=='chat'||!context.taskId||!context.operationId)
    throw imagineFailure('IMAGINE_PROVIDER_NOT_CONFIGURED','PROVIDER_RESOLUTION','createWorkerImagineProvider');
   const responseFailure=(code,reasonCode,extra={})=>imagineFailure(code,'PROVIDER_RESPONSE','createWorkerImagineProvider',{model:config.model,module:'modules/chat/plugin-host.mjs',reasonCode,...extra});
   let res,data;
   const scope=context.collabScope;
   if(scope&&typeof collabRequest!=='function')throw responseFailure('IMAGINE_PROVIDER_UNAVAILABLE','COLLAB_IMAGE_ROUTE_UNAVAILABLE',{providerSubmitted:false});
   const invoke=scope?(body,sig)=>collabRequest({op:'image',treeId:scope.treeId,scope:scope.lease,body},sig,true):request;
   try{
    res=await invoke({op:'image_generate',transport:'stream-v1',model:mc.model,...(mc.modelId?{modelId:mc.modelId}:{}),key:mc.key,
     provider:config.provider,imageModel:config.model,prompt:config.prompt,size:config.size,format:config.format,quality:config.quality,count:config.count,
     taskId:context.taskId,roomId:context.roomId,callId:context.callId||context.operationId,requestId:context.operationId,profileLevel:scope?.profileLevel||mc.profileLevel||DEFAULT_PROFILE,profileVersion:PROFILE_VERSION},signal);
    if(res.ok&&res.headers.get('content-type')?.includes(IMAGINE_STREAM_TYPE)){
     return await readImagineBinaryResponse(res,signal,{count:config.count,format:config.format});
    }
    data=await res.json();
   }catch(e){
    if(e?.diagnostic)throw e;
    if(signal?.aborted)throw imagineFailure('PLUGIN_CANCELLED','PROVIDER_RESPONSE','createWorkerImagineProvider');
    throw imagineFailure('IMAGINE_PROVIDER_UNAVAILABLE','PROVIDER_RESPONSE','createWorkerImagineProvider');
   }
   if(!res.ok){
    const raw=typeof data?.error==='string'?data.error:data?.error?.code;
    const code=raw==='PLUGIN_CANCELLED'?'PLUGIN_CANCELLED':/^(IMAGINE|COLLAB)_[A-Z_]+$/.test(raw||'')?raw:'IMAGINE_PROVIDER_UNAVAILABLE';
    const d=data?.error?.diagnostic;
    const err=imagineFailure(code,d?.stage||'PROVIDER_RESPONSE','createWorkerImagineProvider',{model:config.model,module:'modules/chat/plugin-host.mjs',reasonCode:d?.reason_code,providerSubmitted:d?.provider_request_submitted,httpStatus:res.status});
    const safeStream=sanitizeStreamDiagnostic(d);
    if(safeStream)Object.assign(err.diagnostic,safeStream);
    throw err;
   }
   signal?.throwIfAborted();
   if(!Array.isArray(data?.output?.images)||data.output.images.length!==config.count)
    throw responseFailure('IMAGINE_INVALID_RESPONSE','IMAGE_COUNT_MISMATCH',{providerSubmitted:true});
   let total=0;
   const images=data.output.images.map(i=>{
    total+=typeof i?.base64==='string'?i.base64.length:0;
    if(total>IMAGINE_WEB_POLICY.imagineWorkerResponseBytes)throw responseFailure('IMAGINE_INVALID_RESPONSE','RESPONSE_SIZE_LIMIT',{providerSubmitted:true});
    const item=decodeModelServerImageBase64(i?.base64);
    if(item.meta.mime!==i.mime||item.meta.format!==config.format||item.meta.sha256!==i.sha256)throw imagineFailure('IMAGINE_INVALID_RESPONSE','PROVIDER_RESPONSE','createWorkerImagineProvider');
    return item;
   });
   const u=data.output.usage,t=data.output.timing;
   return {images,usage:{tokens:Number.isSafeInteger(u?.tokens)&&u.tokens>=0?u.tokens:null,provider:'openai',model:config.model,...(Number.isFinite(u?.preflight_ms)?{preflight_ms:u.preflight_ms}:{})},
    timing:Object.fromEntries(['provider_ms','validate_ms','storage_ms'].filter(k=>Number.isFinite(t?.[k])&&t[k]>=0).map(k=>[k,t[k]]))};
  },
 });
}

/**
 * Trusted Worker native web search bridge delegating to authenticated `/api/v1/chat`.
 * Server API keys never leave the Worker; `shareable = false` prevents cross-request coalescing.
 */
export function createWorkerNativeWebProviders({request,getModelConfig=()=>({model:'web'}),onSearchUsage=async()=>{}}={}){
 const callOp=async(body,signal,track=false)=>{
  if(typeof request!=='function'){
   throw createLocatedError('WEB_SEARCH_PROVIDER_UNAVAILABLE','modules/chat/plugin-host.mjs:createWorkerNativeWebProviders','Worker chat request hook is unavailable');
  }
  const res=await request(body,signal);
  let data=null;
  try{data=await res.json();}catch{}
  if(!res.ok){
   const code=data?.error?.code||'WEB_SEARCH_PROVIDER_UNAVAILABLE';
   const err=createLocatedError(code,'modules/chat/plugin-host.mjs:createWorkerNativeWebProviders',data?.error?.diagnostic?.repair_hint||code);
   if(data?.error?.diagnostic){
    const {network_search_usage,...diagnostic}=data.error.diagnostic;
    if(network_search_usage){err.networkSearchUsage=network_search_usage;if(track)await onSearchUsage(network_search_usage);}
    err.diagnostic=diagnostic;
   }
   throw err;
  }
  if(track&&data?.output?.network_search_usage){
   const {network_search_usage,...output}=data.output;
   await onSearchUsage(network_search_usage);return output;
  }
  return data?.output;
 };
 const search=async function workerNativeWebSearch({query,provider,mode='system',traceId=null,operationId=null,modelServerStore=null,actorId=null,signal=null}={}){
  const mc=getModelConfig()||{};
  let customConfig=null;
  if(mode==='custom'&&modelServerStore&&typeof modelServerStore.inspect==='function'){
   try{customConfig=modelServerStore.inspect(actorId,provider||'openai-web-search')?.config||null;}catch{}
  }
  return callOp({
   op:'web_search',
   mode,
   query,
   model:mc.model||'web',
   ...(mc.modelId?{modelId:mc.modelId}:{}),
   ...(mc.key?{key:mc.key}:{}),
   ...(provider?{provider}:{}),
   ...(customConfig?{customConfig}:{}),
   ...(traceId?{taskId:traceId}:{}),
   ...(operationId?{requestId:operationId}:{}),
  },signal);
 };
 search.shareable=false;
 search.isNativeModelTool=true;
 const probe=async(config,signal)=>{
  const mc=getModelConfig()||{};
  try{
   const out=await callOp({
    op:'web_probe',
    mode:'custom',
    model:mc.model||'web',
    ...(mc.modelId?{modelId:mc.modelId}:{}),
    ...(mc.key?{key:mc.key}:{}),
    customConfig:config,
    confirmLiveProbe:true,
   },signal,true);
   return {ok:Boolean(out?.ok),evidence:out};
  }catch(e){
   return {ok:false,error_code:e?.code||'WEB_CALIBRATION_FAILED',retryable:Boolean(e?.diagnostic?.retryable),repair_hint:e?.diagnostic?.repair_hint};
  }
 };
 const testRunner=async({config,query,signal})=>{
  const mc=getModelConfig()||{};
  try{
   const out=await callOp({
    op:'web_search',
    mode:'custom',
    query,
    model:mc.model||'web',
    ...(mc.modelId?{modelId:mc.modelId}:{}),
    ...(mc.key?{key:mc.key}:{}),
    customConfig:config,
   },signal,true);
   return {ok:true,results:out?.results,citations:out?.citations,result_kind:out?.result_kind,usage:out?.usage};
  }catch(e){
   return {ok:false,error_code:e?.code||'WEB_TEST_FAILED',retryable:Boolean(e?.diagnostic?.retryable),repair_hint:e?.diagnostic?.repair_hint};
  }
 };
 return Object.freeze({search,probe,testRunner});
}
