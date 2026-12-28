import {CHAT_POLICY,assertRequestSize} from "../../core/ai-profile.mjs";
import {createSseEventDecoder} from "../ai-transport.mjs";
const fail=(code,diagnostic=null)=>Object.assign(Error(code),{code,...(diagnostic?{diagnostic}:{})});
export async function* streamResponse(response,signal){
 if(!response.ok){let code='API_ERROR',diagnostic=null;try{const body=await response.json();code=(typeof body?.error==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(body.error)?body.error:body?.error?.code)||code;diagnostic=body?.error?.diagnostic??null}catch{}if(diagnostic?.network_search_usage){const {network_search_usage,...rest}=diagnostic;yield {networkSearchUsage:network_search_usage};diagnostic=rest;}throw fail(code,diagnostic)}
 if(!response.body)throw fail('EMPTY_STREAM');
 const reader=response.body.getReader();
 const decoder=createSseEventDecoder({maxEventBytes:CHAT_POLICY.maxProviderEventBytes});
 const abort=()=>{void reader.cancel(signal.reason).catch(()=>{})};
 signal?.addEventListener('abort',abort,{once:true});
 const remap=e=>{
  if(e?.code==='STREAM_MALFORMED')return fail('MODEL_STREAM_INVALID_JSON',e.diagnostic??{stage:'SSE_PARSE',retryable:false,hint:'Received malformed JSON in stream.'});
  if(e?.code==='STREAM_INTERRUPTED')return fail('STREAM_INTERRUPTED',e.diagnostic??{stage:'SSE_STREAM',retryable:false,submission_state:'UNKNOWN',hint:'Stream ended before completion marker.'});
  return e;
 };
 try{
  while(true){
   signal?.throwIfAborted();
   const chunk=await reader.read();
   signal?.throwIfAborted();
   if(chunk.done)break;
   let events;
   try{events=decoder.push(chunk.value);}catch(e){if(Array.isArray(e?.priorEvents))for(const event of e.priorEvents)yield event;throw remap(e);}
   for(const event of events)yield event;
   if(decoder.isDone)break;
  }
  if(!decoder.isDone){
   let tail;
   try{tail=decoder.finish({requireDone:true});}catch(e){if(Array.isArray(e?.priorEvents))for(const event of e.priorEvents)yield event;throw remap(e);}
   for(const event of tail)yield event;
  }
 }finally{signal?.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export const usageOf=u=>({input:u.prompt_tokens,output:u.completion_tokens,cached:u.prompt_tokens_details?.cached_tokens??null,reasoning:u.output_tokens_details?.reasoning_tokens??u.completion_tokens_details?.reasoning_tokens??null,total:u.total_tokens??null});
export async function requestModel(request,config,messages,tools,signal,contexts=[],snapshot=null,round=1,plugins=null){
 const body={op:'stream',requestId:crypto.randomUUID(),model:config.model,modelId:config.modelId,key:config.key,messages,contexts,tools:!!tools,...(tools&&plugins?{plugins}:{}),...(snapshot?{taskId:snapshot.taskId,roomId:snapshot.roomId,profileLevel:snapshot.profileLevel,profileVersion:snapshot.profileVersion,round}:{})};
 if(snapshot)assertRequestSize(body,snapshot.effectiveLimits.requestBytes);
 const response=await request(body,signal);
  let text='',calls=new Map(),finish=null,model=config.modelId,providerItems=null,nativeWebSearch=null;
 const events=streamResponse(response,signal);
 return {model,events,consume(event){
  if(event.model)model=event.model;if(Array.isArray(event.providerItems))providerItems=event.providerItems;
  if(event.nativeWebSearch&&typeof event.nativeWebSearch==='object')nativeWebSearch=event.nativeWebSearch;
  const choice=event.choices?.[0],delta=choice?.delta;
  if(choice?.finish_reason)finish=choice.finish_reason;
  for(const c of delta?.tool_calls||[]){if(!Number.isInteger(c.index)||c.index<0||c.index>=CHAT_POLICY.maxCallsPerResponse)throw fail('TOOL_LIMIT');const prev=calls.get(c.index)||{id:'',type:'function',function:{name:'',arguments:''}};if(c.id)prev.id+=c.id;if(c.function?.name)prev.function.name+=c.function.name;if(c.function?.arguments)prev.function.arguments+=c.function.arguments;if(prev.function.arguments.length>CHAT_POLICY.maxToolArgumentBytes)throw fail('TOOL_LIMIT');calls.set(c.index,prev)}
  const part=delta?.content||'';text+=part;
  const u=event.usage,usage=u&&[u.prompt_tokens,u.completion_tokens,u.prompt_tokens_details?.cached_tokens??0].every(n=>Number.isSafeInteger(n)&&n>=0)?usageOf(u):null;
  return {part,usage,metering:event.metering??null,model,snapshot:event.snapshot??null,budgetSource:event.budgetSource??null,requestOutputLimit:Number.isSafeInteger(event.requestOutputLimit)&&event.requestOutputLimit>=0?event.requestOutputLimit:null,nativeWebSearch:event.nativeWebSearch??null,networkSearchUsage:event.networkSearchUsage??null};
 },result(){if(!finish)throw fail('STREAM_INTERRUPTED',{stage:'SSE_STREAM',retryable:false,submission_state:'UNKNOWN',hint:'Missing terminal finish_reason.'});return {text,calls:[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v),finish,model,providerItems,nativeWebSearch}}};
}
