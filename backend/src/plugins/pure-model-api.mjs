import {PURE_MODEL_POLICY,validatePureModelRequest} from '../../../modules/chat/pure-model-contract.mjs';
import {createOpenAiResponsesAdapter,OPENAI_DEFAULT_ORIGIN,classifyProviderHttpError} from './ai-model-provider.mjs';
import {extractExactUsage} from './ai-metering.mjs';
import {systemEvent} from '../log-contract.mjs';

const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const expected=Symbol('pureModelError');
const fail=(code,status=502)=>{throw Object.assign(Error(code),{code,status,[expected]:true});};
const textEncoder=new TextEncoder();

async function boundedResponse(response,signal){
 if(!response.body)fail('MODEL_INVALID_RESPONSE');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let bytes=0,text='';
 // Abort also releases readers of mocked or non-cooperative streaming responses.
 const abort=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',abort,{once:true});
 try{
  while(true){
   signal.throwIfAborted();
   const {value,done}=await reader.read();
   signal.throwIfAborted();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>PURE_MODEL_POLICY.maxResponseBytes)fail('MODEL_RESPONSE_LIMIT',413);
   try{text+=decoder.decode(value,{stream:true});}catch{fail('MODEL_INVALID_RESPONSE');}
  }
  try{text+=decoder.decode();}catch{fail('MODEL_INVALID_RESPONSE');}
  try{return {data:JSON.parse(text),bytes};}catch{fail('MODEL_INVALID_RESPONSE');}
 }finally{
  signal.removeEventListener('abort',abort);
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}

function normalizeResult(data,modelId,bytes){
 if(data?.status==='failed'||data?.error)fail('MODEL_PROVIDER_FAILED');
 if(!data||!['completed','incomplete'].includes(data.status)||!Array.isArray(data.output))
  fail('MODEL_INVALID_RESPONSE');
 let text='';
 for(const item of data.output){
  // Reasoning summaries are not the caller-facing model answer; no tool calls.
  if(item?.type==='reasoning')continue;
  if(item?.type!=='message'||item.role!=='assistant'||!Array.isArray(item.content))fail('MODEL_UNEXPECTED_OUTPUT');
  for(const content of item.content){
   if(content?.type==='output_text'&&typeof content.text==='string')text+=content.text;
   else if(content?.type==='refusal'&&typeof content.refusal==='string')text+=content.refusal;
   else fail('MODEL_UNEXPECTED_OUTPUT');
  }
 }
 if(textEncoder.encode(text).length>PURE_MODEL_POLICY.maxTextBytes)fail('MODEL_RESPONSE_LIMIT',413);
 const allowedReasons=new Set(['max_output_tokens','content_filter']);
 const reason=data.status==='incomplete'?(allowedReasons.has(data.incomplete_details?.reason)?data.incomplete_details.reason:'incomplete'):null;
 return {
  providerId:'openai',modelId,responseModelId:typeof data.model==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(data.model)?data.model:null,
  text,status:data.status,finishReason:reason,usage:extractExactUsage(data.usage,bytes),
 };
}

// Dedicated synchronous BYOK path behind existing authenticated /chat ingress.
// No provider key fallback, runtime/task acceptance, storage or tool gateway.
export async function runPureModelRequest({request,body,actor,db,fetcher}){
 const trace=crypto.randomUUID();
 let submitted=false,config,timer;
 const controller=new AbortController();
 const abort=()=>controller.abort();
 request.signal.addEventListener('abort',abort,{once:true});
 const audit=(status,error,httpStatus)=>systemEvent(db,actor.id,'PURE_MODEL_REQUEST',status,{
  plugin:'chat-api',category:'HTTP',error,httpStatus,route:'/api/v1/chat',method:'POST',
  source:'backend/src/plugins/pure-model-api.mjs',trace,chainId:'PURE_MODEL_REQUEST',
  attributes:{provider:'openai',provider_request_submitted:submitted},
 });
 try{
  const {actorId,op,...payload}=body;
  try{config=validatePureModelRequest(payload);}catch(error){fail(error.code||'MODEL_INVALID_REQUEST',400);}
  if(request.signal.aborted)fail('MODEL_CANCELLED',499);
  timer=setTimeout(abort,PURE_MODEL_POLICY.timeoutMs);
  // Force the official origin: do not forward one-shot keys to any configured
  // shared gateway/proxy URL, even if the ordinary Chat route uses it.
  const adapter=createOpenAiResponsesAdapter({baseUrl:OPENAI_DEFAULT_ORIGIN,fetcher});
  const wire={model:config.modelId,input:config.messages,max_output_tokens:config.maxOutputTokens,store:false};
  const key=config.apiKey;
  config.apiKey=null;
  submitted=true;
  const response=await adapter.generateResponse({apiKey:key,payload:wire,signal:controller.signal});
  if(controller.signal.aborted)fail('MODEL_CANCELLED',499);
  if(!response.ok){
   void response.body?.cancel().catch(()=>{});
   if(response.status>=300&&response.status<400)fail('MODEL_REDIRECT_BLOCKED');
   const classified=classifyProviderHttpError(response.status);
   fail(classified.code,classified.status);
  }
  const {data,bytes}=await boundedResponse(response,controller.signal);
  const output=normalizeResult(data,config.modelId,bytes);
  await audit('SUCCESS',null,200);
  return Response.json({output},{headers});
 }catch(error){
  const code=controller.signal.aborted?(request.signal.aborted?'MODEL_CANCELLED':'MODEL_TIMEOUT'):error?.[expected]?error.code:'MODEL_REQUEST_FAILED';
  const status=controller.signal.aborted?(request.signal.aborted?499:504):error?.[expected]?error.status:502;
  // Never serialize raw provider response, exception, key or input; no automatic
  // retry even on timeout/transport failure because billing may be unknown.
  await audit('ERROR',code,status);
  return Response.json({error:{code,diagnostic:{retryable:false,submissionState:submitted?'UNKNOWN_OUTCOME':'NOT_SUBMITTED'}}},{status,headers});
 }finally{
  clearTimeout(timer);
  request.signal.removeEventListener('abort',abort);
  if(config)config.apiKey=null;
  // Body exists only in this invocation and is never written to repository/log.
  if(Object.hasOwn(body,'apiKey'))body.apiKey=null;
 }
}
