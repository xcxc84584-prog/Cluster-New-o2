// Personal-key transport only. Never proxy a submitted request after a network
// failure: provider execution may already have happened. No shared service key.
import {CHAT_POLICY,PROFILE_VERSION,PROFILE_ERRORS,isByok,validModelId,resolveProfile,byteSize} from '../core/ai-profile.mjs';
import {PDF_VISION_POLICY} from '../core/ai-main-core.mjs';
import {knownUnsupportedAttachmentModel} from './ai-io-processor/model-attachments.mjs';
import {cleanMessages,responseItems,inputItems,wpsTool,artifactTool,imagineTool,webTool,visionGuidance,validCallId,classifyProviderHttpError,classifyTerminalFailure} from './openai-responses-contract.mjs';
import {createProviderSseDecoder} from './provider-sse.mjs';
import {resolveNativeCapability,normalizeOpenAiNativeOutput} from '../web/native-search.mjs';

const encoder=new TextEncoder();
const fail=(code,status=422,diagnostic={stage:'PREFLIGHT',retryable:false})=>Response.json({error:{code,diagnostic}},{status});
const validCount=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const unknown={stage:'SSE_STREAM',submission_state:'UNKNOWN',retryable:false};
export const chooseModelTransport=(mode,policy,existing,resume=false)=>resume?(existing==='LOCAL_BYOK'?'LOCAL_BYOK':'CLOUD'):(isByok(mode)&&policy?.enabled===true?'LOCAL_BYOK':'CLOUD');

// Policy is supplied by the authenticated workspace bootstrap, not model
// output. Personal-key requests are bounded by MainCore and deployment caps.
export function createLocalByokTransport({policy,actorId,fetcher=globalThis.fetch}={}){
 return async function request(body,signal){
  if(!policy?.enabled)return fail('LOCAL_BYOK_UNAVAILABLE',503,{stage:'CONFIG',retryable:false,hint:'Local personal-key transport is unavailable; do not replay a submitted run via the Worker.'});
  if(!isByok(body?.model)||body.op!=='stream'||typeof body.key!=='string'||!body.key||body.key.trim()!==body.key||body.key.length>CHAT_POLICY.maxKeyLength||/[\r\n]/.test(body.key))return fail('API_KEY_INVALID');
  const model=body.model==='custom'?body.modelId:CHAT_POLICY.models[body.model];
  if(body.modelId&&body.modelId!==model)return fail('MODEL_MISMATCH',400);
  if(!validModelId(model)||body.profileVersion!==PROFILE_VERSION||!Number.isSafeInteger(body.round)||typeof body.tools!=='boolean')return fail('INVALID_REQUEST');
  let limits,payload,contexts,enabledTools,remainingTools,visionAvailable;
  try{
   const profile=resolveProfile(body.profileLevel);limits=profile.limits;
   if(byteSize(body)>limits.requestBytes)return fail(PROFILE_ERRORS.request,413);
   const cap=Object.hasOwn(policy.outputCaps||{},model)?policy.outputCaps[model]:CHAT_POLICY.unverifiedOutputCap;
   if(!Number.isSafeInteger(cap)||cap<CHAT_POLICY.minOutputTokens)return fail('INVALID_MODEL_CAP',503);
   visionAvailable=PDF_VISION_POLICY.levels.includes(profile.level)&&policy.visionModels?.includes(model);
   const image=body.pdfReviewImage;
   if(image!=null&&(!visionAvailable||Object.keys(image).length!==5||!validCallId(image.callId)||!/^art_[a-f0-9]{32}$/.test(image.artifactId)||!Number.isSafeInteger(image.page)||image.page<1||image.page>9999||!Number.isSafeInteger(image.revision)||image.revision<0||typeof image.jpeg!=='string'||image.jpeg.length>PDF_VISION_POLICY.maxBase64Chars||image.jpeg.length%4!==0||!/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(image.jpeg)))return fail('PDF_VISION_INVALID_IMAGE');
   const messages=cleanMessages(body.messages,true);
   if(messages.some(m=>Array.isArray(m.content))&&knownUnsupportedAttachmentModel(model))return fail('CHAT_MODEL_ATTACHMENT_UNSUPPORTED');
   contexts=(body.contexts||[]).map(responseItems);
   if(contexts.length!==body.round-1)return fail('INVALID_MESSAGES');
   const used=contexts.reduce((n,items)=>n+items.filter(i=>i.type==='function_call').length,0);
   if(messages.filter(m=>m.role!=='tool'&&!m.tool_calls?.length).length>limits.history)return fail(PROFILE_ERRORS.history,413);
   if(body.round<1||body.round>limits.rounds||used>limits.tools)return fail(PROFILE_ERRORS.budget,429);
   remainingTools=limits.tools-used;
   const tools=body.tools&&remainingTools>0&&body.round<limits.rounds;
   const native=tools&&policy.nativeWeb===true&&resolveNativeCapability({protocol:'openai_responses',model}).status!=='UNSUPPORTED';
   const input=inputItems(messages,contexts,image);
   const max=resolveProfile(profile.level,{provider:{outputTokens:cap}}).domains.ai.outputTokens;
   payload={model,input,stream:true,store:false,include:['reasoning.encrypted_content',...(native?['web_search_call.action.sources']:[])],max_output_tokens:max,
    ...(tools?{tools:[wpsTool,...(limits.artifactFileBytes?[visionAvailable?{...artifactTool,description:artifactTool.description+visionGuidance}:artifactTool]:[]),...(body.plugins?.imagine?[imagineTool]:[]),...(body.plugins?.web?[webTool]:[]),...(native?[{type:'web_search'}]:[])],parallel_tool_calls:false}:{})};
   enabledTools=new Set((payload.tools||[]).filter(x=>x.type==='function').map(x=>x.name));
   if(byteSize(payload)>limits.requestBytes)return fail(PROFILE_ERRORS.request,413);
  }catch(e){return fail(['CHAT_ATTACHMENT_FORMAT_UNSUPPORTED','CHAT_ATTACHMENT_BYTES_INVALID','CHAT_ATTACHMENT_LIMIT','CHAT_ATTACHMENT_BYOK_REQUIRED'].includes(e?.code)?e.code:'INVALID_MESSAGES');}
  const started=performance.now(),native=payload.tools?.some(t=>t.type==='web_search');
  const aborter=new AbortController(),modelSignal=signal?AbortSignal.any([signal,aborter.signal]):aborter.signal;
  let upstream;
  try{
   modelSignal.throwIfAborted();
   upstream=await fetcher('https://api.openai.com/v1/responses',{method:'POST',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+body.key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:modelSignal});
  }catch(e){if(signal?.aborted)throw signal.reason;return fail('STREAM_INTERRUPTED',503,unknown);}
  if(!upstream.ok){void upstream.body?.cancel().catch(()=>{});const c=classifyProviderHttpError(upstream.status);return fail(c.code,c.status,{stage:'PROVIDER_HTTP',retryable:upstream.status<500&&c.retryable,...(upstream.status>=500?{submission_state:'UNKNOWN'}:{}),hint:c.hint});}
  if(!upstream.body||!upstream.headers.get('content-type')?.includes('text/event-stream')){void upstream.body?.cancel().catch(()=>{});return fail('MODEL_RESPONSE_INVALID',502,unknown);}
  const reader=upstream.body.getReader(),ids=new Set();let terminal=null,parts=[],length=0,closed=false,settled=false,pendingRead=null,controller=null,flushed=false;
  const receipt=(status,error=null)=>{
   if(!native)return null;
   const result=terminal?.response?.output;let unidentified=0;
   if(Array.isArray(result))for(const item of result){if(item?.type==='web_search_call'){if(item.id)ids.add(item.id);else unidentified++;}}
   const count=Array.isArray(result)?ids.size+unidentified:ids.size||null;
   return {event_id:body.requestId,operation_id:body.requestId,task_id:body.taskId,actor_id:actorId,session_id:null,timestamp_utc:new Date().toISOString(),provider:'openai',model,logical_count:null,search_count:count,provider_requests:null,count_source:Array.isArray(result)?'PROVIDER_OUTPUT_OBSERVED':'PARTIAL_PROVIDER_OUTPUT',provider_search_count:count,provider_count_source:Array.isArray(result)?'PROVIDER_OUTPUT_OBSERVED':'PARTIAL_PROVIDER_OUTPUT',status,retry_count:0,duration_ms:Math.round(performance.now()-started),error_code:error,input_tokens:null,output_tokens:null};
  };
  const decoder=createProviderSseDecoder({maxEventBytes:CHAT_POLICY.maxProviderEventBytes,maxStreamBytes:CHAT_POLICY.maxProviderStreamBytes,onEvent:event=>{
   if(terminal)throw Object.assign(Error('MODEL_STREAM_INVALID_EVENT'),{code:'MODEL_STREAM_INVALID_EVENT'});
   if(['response.output_text.delta','response.refusal.delta'].includes(event.type)&&typeof event.delta==='string'){
    for(let i=0;i<event.delta.length;i+=CHAT_POLICY.modelStreamBatchChars){const part=event.delta.slice(i,i+CHAT_POLICY.modelStreamBatchChars);parts.push(part);length+=part.length;if(length>=CHAT_POLICY.modelStreamBatchChars)flush(controller);}
   }
   else if(['response.completed','response.incomplete','response.failed','error'].includes(event.type))terminal=event.type==='error'?{type:'response.failed',error:event.error||{code:event.code}}:event;
   else if(['response.output_item.added','response.output_item.done'].includes(event.type)&&event.item?.type==='web_search_call'&&typeof event.item.id==='string')ids.add(event.item.id);
  }});
  const emit=(c,data)=>c.enqueue(encoder.encode('data: '+JSON.stringify(data)+'\n\n'));
  const flush=c=>{if(parts.length){emit(c,{choices:[{delta:{content:parts.join('')}}]});parts=[];length=0;flushed=true;}};
  const onAbort=()=>{void reader.cancel(modelSignal.reason).catch(()=>{});};
  modelSignal.addEventListener('abort',onAbort,{once:true});
  if(modelSignal.aborted)onAbort();
  const cleanup=()=>{if(!closed){closed=true;modelSignal.removeEventListener('abort',onAbort);aborter.abort();void reader.cancel().catch(()=>{}).finally(()=>{try{reader.releaseLock()}catch{}});}};
  const sendError=(c,code,diagnostic=unknown)=>{const r=receipt('ERROR',code);if(r)emit(c,{networkSearchUsage:r});emit(c,{error:{code,diagnostic}});settled=true;c.close();cleanup();};
  const settle=c=>{
   const r=terminal?.response,u=r?.usage;
   const usage={input_tokens:validCount(u?.input_tokens),output_tokens:validCount(u?.output_tokens),cached_tokens:validCount(u?.input_tokens_details?.cached_tokens),reasoning_tokens:validCount(u?.output_tokens_details?.reasoning_tokens),total_tokens:validCount(u?.total_tokens)};
   if(usage.input_tokens!==null&&usage.output_tokens!==null)emit(c,{model:r?.model||model,usage:{prompt_tokens:usage.input_tokens,completion_tokens:usage.output_tokens,prompt_tokens_details:{cached_tokens:usage.cached_tokens},output_tokens_details:{reasoning_tokens:usage.reasoning_tokens},total_tokens:usage.total_tokens},choices:[]});
   if(terminal.type!=='response.completed'||r?.status!=='completed'){const e=classifyTerminalFailure({terminal,usage,budgetSource:'PROFILE'});return sendError(c,e.code,e.diagnostic);}
   if(usage.output_tokens!==null&&usage.output_tokens>payload.max_output_tokens)return sendError(c,PROFILE_ERRORS.budget,{stage:'BUDGET',retryable:false});
   let items,calls;
   try{
    if(!Array.isArray(r.output))throw Error();
    items=r.output.some(x=>x.type==='function_call')?responseItems(r.output):[];
    calls=items.filter(x=>x.type==='function_call');
    const previous=new Set(contexts.flat().filter(x=>x.type==='function_call').map(x=>x.call_id));
    if(calls.length>CHAT_POLICY.maxCallsPerResponse||new Set(calls.map(x=>x.call_id)).size!==calls.length||calls.some(x=>previous.has(x.call_id)))throw Error();
   }catch{return sendError(c,'INVALID_RESPONSE_ITEMS',{stage:'MODEL_TERMINAL',retryable:false});}
   if(calls.length>remainingTools||calls.some(x=>!enabledTools.has(x.name)))return sendError(c,PROFILE_ERRORS.tools,{stage:'BUDGET',retryable:false});
   const result=receipt('SUCCESS');if(result)emit(c,{networkSearchUsage:result});
   const search=normalizeOpenAiNativeOutput(r.output,{provider:'openai'});
   const tool_calls=calls.map((i,index)=>({index,id:i.call_id,type:'function',function:{name:i.name,arguments:i.arguments}}));
   emit(c,{model:r.model||model,choices:[{delta:tool_calls.length?{tool_calls}:{},finish_reason:tool_calls.length?'tool_calls':'stop'}],...(tool_calls.length?{providerItems:items}:{}),...(search.web_search_calls||search.citations.length||search.sources.length?{nativeWebSearch:{...search,cost_estimate:null,billing_unit:'search_call'}}:{})});
   c.enqueue(encoder.encode('data: [DONE]\n\n'));settled=true;c.close();cleanup();
  };
  return new Response(new ReadableStream({
   start(c){emit(c,{requestOutputLimit:payload.max_output_tokens,budgetSource:'PROFILE',pdfVisionAvailable:!!visionAvailable});},
   async pull(c){
    let timer=null,deadline=null;controller=c;flushed=false;
    try{
     while(!settled&&!closed){
      modelSignal.throwIfAborted();
      if(!pendingRead)pendingRead=reader.read();
      if(length&&!deadline)deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),CHAT_POLICY.modelStreamBatchMs);});
      const next=deadline?await Promise.race([pendingRead,deadline]):await pendingRead;
      if(closed)return;
      if(next===null){flush(c);return;}
      pendingRead=null;modelSignal.throwIfAborted();
      if(next.done){decoder.finish();flush(c);if(!terminal)sendError(c,'STREAM_INTERRUPTED');else settle(c);return;}
      decoder.push(next.value);
      if(terminal){flush(c);settle(c);return;}
      if(decoder.done){flush(c);sendError(c,'STREAM_INTERRUPTED');return;}
      if(flushed){flush(c);return;}
     }
    }catch(e){if(!closed){flush(c);sendError(c,typeof e?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'STREAM_INTERRUPTED');}}finally{controller=null;if(timer!==null)clearTimeout(timer);}
   },
   cancel(){cleanup();}
  }),{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}});
 };
}
