import {CHAT_POLICY,assertRequestSize} from "../../core/ai-profile.mjs";
const fail=(code,diagnostic=null)=>Object.assign(Error(code),{code,...(diagnostic?{diagnostic}:{})});
export async function* streamResponse(response,signal){
 if(!response.ok){let code='API_ERROR',diagnostic=null;try{const body=await response.json();code=(typeof body?.error==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(body.error)?body.error:body?.error?.code)||code;diagnostic=body?.error?.diagnostic??null}catch{}if(diagnostic?.network_search_usage){const {network_search_usage,...rest}=diagnostic;yield {networkSearchUsage:network_search_usage};diagnostic=rest;}throw fail(code,diagnostic)}
 if(!response.body)throw fail('EMPTY_STREAM');
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',done=false;
 const abort=()=>{void reader.cancel(signal.reason).catch(()=>{})};
 signal?.addEventListener('abort',abort,{once:true});
 const parseLine=raw=>{
  const line=raw.trim();
  if(!line.startsWith('data:'))return {done:false,event:null};
  const data=line.slice(5).trim();
  if(data==='[DONE]')return {done:true,event:null};
  if(!data)return {done:false,event:null};
  let event;
  try{event=JSON.parse(data)}catch{throw fail('MODEL_STREAM_INVALID_JSON',{stage:'SSE_PARSE',retryable:false,hint:'Received malformed JSON in stream.'})}
  if(event?.error)throw fail(event.error.code||'PROVIDER_ERROR',event.error.diagnostic??null);
  return {done:false,event};
 };
 try{
  while(true){signal?.throwIfAborted();const chunk=await reader.read();signal?.throwIfAborted();if(chunk.done)break;
   buffer+=decoder.decode(chunk.value,{stream:true});if(buffer.length>CHAT_POLICY.maxProviderEventBytes)throw fail('STREAM_LIMIT');
   let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const parsed=parseLine(line);if(parsed.done){done=true;break}if(parsed.event)yield parsed.event}
   if(done)break;
  }
  if(!done){
   buffer+=decoder.decode();
   if(buffer.trim()){
    const parsed=parseLine(buffer);
    if(parsed.done)done=true;
    else if(parsed.event)yield parsed.event;
   }
  }
  if(!done)throw fail('STREAM_INTERRUPTED',{stage:'SSE_STREAM',retryable:true,hint:'Stream ended before completion marker.'});
 }finally{signal?.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export const usageOf=u=>({input:u.prompt_tokens,output:u.completion_tokens,cached:u.prompt_tokens_details?.cached_tokens??null,reasoning:u.output_tokens_details?.reasoning_tokens??null,total:u.total_tokens??null});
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
  return {part,usage,model,snapshot:event.snapshot??null,budgetSource:event.budgetSource??null,requestOutputLimit:Number.isSafeInteger(event.requestOutputLimit)&&event.requestOutputLimit>=0?event.requestOutputLimit:null,nativeWebSearch:event.nativeWebSearch??null,networkSearchUsage:event.networkSearchUsage??null};
 },result(){if(!finish)throw fail('STREAM_INTERRUPTED',{stage:'SSE_STREAM',retryable:true,hint:'Missing terminal finish_reason.'});return {text,calls:[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v),finish,model,providerItems,nativeWebSearch}}};
}
