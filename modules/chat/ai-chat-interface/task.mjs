const fail=code=>Object.assign(Error(code),{code});
export async function* streamResponse(response,signal){
 if(!response.ok){let code='API_ERROR';try{code=(await response.json()).error.code}catch{}throw fail(code)}
 if(!response.body)throw fail('EMPTY_STREAM');
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',done=false;
 try{
  while(true){signal?.throwIfAborted();const chunk=await reader.read();if(chunk.done)break;
   buffer+=decoder.decode(chunk.value,{stream:true});if(buffer.length>2*1024*1024)throw fail('STREAM_LIMIT');
   let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);if(!line.startsWith('data:'))continue;const data=line.slice(5).trim();if(data==='[DONE]'){done=true;break}if(data){const event=JSON.parse(data);if(event.error)throw fail(event.error.code||'PROVIDER_ERROR');yield event}}
   if(done)break;
  }
  if(!done)throw fail('STREAM_INTERRUPTED');
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export const usageOf=u=>({input:u.prompt_tokens,output:u.completion_tokens,cached:u.prompt_tokens_details?.cached_tokens??null});
export async function requestModel(request,config,messages,tools,signal,contexts=[]){
 const response=await request({op:'stream',requestId:crypto.randomUUID(),model:config.model,modelId:config.modelId,key:config.key,messages,contexts,tools:!!tools},signal);
 let text='',calls=new Map(),finish=null,model=config.modelId,providerItems=null;
 const events=streamResponse(response,signal);
 return {model,events,consume(event){
  if(event.model)model=event.model;if(Array.isArray(event.providerItems))providerItems=event.providerItems;
  const choice=event.choices?.[0],delta=choice?.delta;
  if(choice?.finish_reason)finish=choice.finish_reason;
  for(const c of delta?.tool_calls||[]){if(!Number.isInteger(c.index)||c.index<0||c.index>=16)throw fail('TOOL_LIMIT');const prev=calls.get(c.index)||{id:'',type:'function',function:{name:'',arguments:''}};if(c.id)prev.id+=c.id;if(c.function?.name)prev.function.name+=c.function.name;if(c.function?.arguments)prev.function.arguments+=c.function.arguments;if(prev.function.arguments.length>1024*1024)throw fail('TOOL_LIMIT');calls.set(c.index,prev)}
  const part=delta?.content||'';text+=part;
  const u=event.usage,usage=u&&[u.prompt_tokens,u.completion_tokens,u.prompt_tokens_details?.cached_tokens??0].every(n=>Number.isSafeInteger(n)&&n>=0)?usageOf(u):null;
  return {part,usage,model};
 },result(){if(!finish)throw fail('STREAM_INTERRUPTED');return {text,calls:[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v),finish,model,providerItems}}};
}
