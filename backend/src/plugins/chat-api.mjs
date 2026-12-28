import {wpsTool,artifactTool,imagineTool,webTool,visionGuidance,validCallId,cleanMessages,responseItems,inputItems} from '../../../modules/chat/openai-responses-contract.mjs';
export {imagineTool,webTool};
import {COLLAB_ADMISSION_POLICY,IMAGINE_WEB_POLICY,PDF_VISION_POLICY,STORAGE_POLICY} from '../../../modules/core/ai-main-core.mjs';
import {knownUnsupportedAttachmentModel} from '../../../modules/chat/ai-io-processor/model-attachments.mjs';
import {sessionToken,digest} from '../google-oauth.mjs';
import {systemEvent} from '../log-contract.mjs';
import {providerEvidenceFor} from '../observations.mjs';
import {CHAT_POLICY,PROFILE_VERSION,DEFAULT_PROFILE,PROFILE_ERRORS,MODEL_MODES,isByok,validModelId,resolveProfile,profileSnapshot,byteSize} from '../../../modules/core/ai-profile.mjs';
import {NATIVE_PROTOCOLS,DEFAULT_NATIVE_ENDPOINTS,resolveNativeCapability,executeNativeWebSearch,probeNativeWebSearch,normalizeOpenAiNativeOutput,sanitizeCitationUrl} from '../../../modules/web/native-search.mjs';
import {createRemoteImagineProvider,preflightModelServerImage,imagineFailure} from '../../../modules/imagine/adapter.mjs';
import {sanitizeCollabBudgetDiagnostic} from '../../../modules/core/execution-contract.mjs';
import {createImagineBinaryResponse,IMAGINE_STREAM_TYPE,sanitizeStreamDiagnostic} from '../../../modules/imagine/image-stream.mjs';
import {OPENAI_DEFAULT_ORIGIN,resolveAiGatewayBaseUrl,classifyTokenCountHttpError,classifyProviderHttpError,classifyTerminalFailure} from './ai-model-provider.mjs';
import {runPureModelRequest} from './pure-model-api.mjs';
import {createProviderSseDecoder} from '../../../modules/chat/provider-sse.mjs';
import {readAccountQuota} from './admin-system.mjs';
import {createChatRepository,sha256Hex} from './chat-repository.mjs';
import {databasePluginFor} from './database/index.mjs';
import {OFFICIAL_MODEL_RATES_DOCUMENT} from './model-rates-seed.mjs';
import {meterUsageRecord,serializeMetering} from '../../../modules/core/metering-engine.mjs';
import {sealTaskCredential} from './ai-credential.mjs';
import {getEffectiveChatConfig,recordChatProviderObservation} from './chat-admin-registration.mjs';
import {createCloudflareAgentsRuntimeAdapter,createGoogleCloudRunRuntimeAdapter,createRuntimeFailoverController} from './ai-runtime-provider.mjs';
import {validateTaskSubmitRequest,TERMINAL_TASK_STATES} from '../../../modules/chat/ai-task-contract.mjs';
export {classifyTokenCountHttpError,classifyProviderHttpError,classifyTerminalFailure};
const rateCache=new WeakMap();
const RATE_CACHE_TTL_MS=60_000;
async function getCachedRateTable(env,options,signal,requestedAt=null){
 const cached=rateCache.get(env);
 if(!requestedAt&&cached&&Date.now()-cached.at<RATE_CACHE_TTL_MS)return cached.doc;
 if(env?.CHAT_DB02_ENABLED==='1'){
  try{
   const plugin=(options?.databasePluginFactory||databasePluginFor)(env);
   const raw=await plugin.adminSystemStore()('rates-at',requestedAt?{at:requestedAt}:{},signal);
   if(raw&&Array.isArray(raw.rates)){
    const doc={currency:'USD',unit_tokens:1000000,revision:String(raw.revision??'0'),effectiveAt:raw.effectiveAt??null,source:raw.source??'admin',seedVersion:raw.seedVersion??null,rates:raw.rates};
    if(!requestedAt)rateCache.set(env,{at:Date.now(),doc});
    return doc;
   }
  }catch{/* unavailable authority: keep usage unpriced */}
  return null;
 }
 return OFFICIAL_MODEL_RATES_DOCUMENT;
}
const {defaultWebModel}=CHAT_POLICY;
// New canonical bindings, with backward-compatible aliases for existing deployments.
const webModel=env=>env.OPENAI_MODEL?.trim()||env.O2_CHAT_WEB_MODEL?.trim()||defaultWebModel;
const webKey=env=>env.OPENAI_API_KEY||env.O2_CHAT_WEB_KEY;
const validKey=key=>typeof key==='string'&&key.trim()===key&&key.length>0&&key.length<=CHAT_POLICY.maxKeyLength&&!/[\r\n]/.test(key);
const resolveOpenAiUpstream=env=>(resolveAiGatewayBaseUrl(env?.CHAT_AI_GATEWAY_URL,'openai')||OPENAI_DEFAULT_ORIGIN).replace(/\/+$/,'');
const {maxBodyBytes}=CHAT_POLICY;
const nativeWebInlineEnabled=(env,body)=>env.O2_NATIVE_WEB_SEARCH==='1'||(body.plugins?.nativeWebSearch===true&&env.O2_NATIVE_WEB_SEARCH!=='0');
const nativeWebHttpStatus=code=>{
 if(code==='WEB_PROVIDER_RATE_LIMITED'||code==='DAILY_QUOTA_EXCEEDED')return 429;
 if(code==='WEB_SEARCH_PROVIDER_UNAVAILABLE')return 503;
 if(code==='WEB_NATIVE_INVALID_RESPONSE')return 502;
 if(code==='WEB_INVALID_CONFIG'||code==='WEB_INVALID_URL'||code==='WEB_UNSAFE_PROTOCOL'||code==='WEB_SSRF_BLOCKED'||code==='WEB_URL_CREDENTIALS_FORBIDDEN')return 400;
 if(code==='PLUGIN_CANCELLED')return 499;
 return 422;
};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const err=(code,status=400,diagnostic=null)=>Response.json({error:{code,...(diagnostic?{diagnostic}:{})}},{status,headers});
const json=output=>Response.json({output},{headers});
const safeToken=v=>typeof v==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(v)?v:null;

export function parseOutputCaps(raw){
 if(raw===undefined||raw===null||raw==='')return {};
 if(typeof raw==='string'){
  let parsed;
  try{parsed=JSON.parse(raw)}catch{return null}
  return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;
 }
 return typeof raw==='object'&&!Array.isArray(raw)?raw:null;
}

async function readSafeProviderError(res){
 if(!res?.body||typeof res.body.getReader!=='function'){
  try{await res?.body?.cancel?.()}catch{}
  return null;
 }
 const reader=res.body.getReader(),decoder=new TextDecoder();
 let bytes=0,text='';
 try{
  while(bytes<8192){
   const {value,done}=await reader.read();
   if(done)break;
   const slice=value.byteLength+bytes>8192?value.subarray(0,8192-bytes):value;
   bytes+=slice.byteLength;
   text+=decoder.decode(slice,{stream:true});
   if(bytes>=8192)break;
  }
  text+=decoder.decode();
 }catch{return null;}
 finally{
  try{await reader.cancel()}catch{}
  try{reader.releaseLock()}catch{}
 }
 try{
  const parsed=JSON.parse(text);
  return safeToken(parsed?.error?.code||parsed?.error?.type||parsed?.code);
 }catch{return null;}
}

const visionModel=(env,model,level)=>PDF_VISION_POLICY.levels.includes(level)&&
 typeof env.AI_PDF_VISION_MODELS==='string'&&env.AI_PDF_VISION_MODELS.split(',').map(x=>x.trim()).includes(model);
// Bound aggregate retained chat JSON within this isolate, not just each request.
// This is local backpressure, not an account quota or a Worker-wide guarantee.
let retainedBytes=0,activeRequests=0,activeStreams=0;
const limitError=code=>Object.assign(Error(code),{code});
function requestLease(){
 if(activeRequests>=CHAT_POLICY.maxActiveChatRequests)return null;
 activeRequests++;let size=0,released=false,stream=false;
 return {
  add(bytes){
   const total=retainedBytes+bytes;
   // Reserve a small lane for control requests (especially cancel) when model
   // streams have occupied the normal request budget. Large JSON cannot use it.
   const control=size+bytes<=CHAT_POLICY.maxChatControlBytes&&total<=CHAT_POLICY.maxBufferedChatBytes+CHAT_POLICY.chatControlReserveBytes;
   if(released||(total>CHAT_POLICY.maxBufferedChatBytes&&!control))throw limitError(PROFILE_ERRORS.backpressure);
   retainedBytes+=bytes;size+=bytes;
  },
  markStream(){
   if(released||activeStreams>=CHAT_POLICY.maxActiveChatStreams||retainedBytes>CHAT_POLICY.maxBufferedChatBytes)return false;
   stream=true;activeStreams++;return true;
  },
  release(){if(!released){released=true;retainedBytes-=size;activeRequests--;if(stream)activeStreams--;}}
 };
}
async function boundedJson(request,lease){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))throw Error();
 if(Number(request.headers.get('content-length'))>maxBodyBytes)throw limitError(PROFILE_ERRORS.request);
 const reader=request.body?.getReader();if(!reader)throw Error();
 let size=0;const chunks=[],decoder=new TextDecoder('utf-8',{fatal:true});
 try{
  while(true){
   const {value,done}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>maxBodyBytes)throw limitError(PROFILE_ERRORS.request);
   lease.add(value.byteLength);chunks.push(decoder.decode(value,{stream:true}));
  }
  chunks.push(decoder.decode());const text=chunks.join('');chunks.length=0;
  return {body:JSON.parse(text),size};
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export async function chatRoute(request,env,db,options={}){
 // Reject obviously invalid requests without occupying scarce body capacity.
 if(request.method!=='POST')return err('METHOD_NOT_ALLOWED',405);
 if(request.headers.get('Origin')!==new URL(request.url).origin)return err('ACCESS_DENIED',403);
 const lease=requestLease();if(!lease)return err(PROFILE_ERRORS.backpressure,429);
 try{
  const response=await runChatRoute(request,env,db,options,lease);
  if(!response.body||!['text/event-stream',IMAGINE_STREAM_TYPE].some(type=>response.headers.get('content-type')?.includes(type))){
   lease.release();return response;
  }
  const reader=response.body.getReader();
  const body=new ReadableStream({
   async pull(controller){
    try{const {value,done}=await reader.read();if(done){lease.release();reader.releaseLock();controller.close()}else controller.enqueue(value)}
    catch(error){lease.release();controller.error(error);}
   },
   async cancel(reason){try{await reader.cancel(reason)}finally{lease.release();}}
  });
  return new Response(body,{status:response.status,headers:response.headers});
 }catch(error){lease.release();throw error;}
}
// Paid image requests use the current user's BYOK key only. Shared Web
// allowance is a text-token reservation contract and cannot safely authorize
// image billing; never fall back to a Worker/OpenAI server key.
const imageReceipts=new Map();
let activeImageRequests=0;
const imageHttpStatus=code=>{
 if(code==='IMAGINE_BUDGET_EXCEEDED'||code==='IMAGINE_QUOTA_EXCEEDED'||code==='IMAGINE_RATE_LIMITED')return 429;
 if(code==='PLUGIN_CANCELLED')return 499;
 if(code==='IMAGINE_PROVIDER_TIMEOUT')return 504;
 if(code==='IMAGINE_PROVIDER_UNAVAILABLE')return 503;
 if(code==='IMAGINE_DUPLICATE_REQUEST')return 409;
 if(code==='IMAGINE_INVALID_ARGUMENTS')return 400;
 if(code==='IMAGINE_INVALID_RESPONSE')return 502;
 return 422;
};
async function runModelServerImage({request,body,actor,sessionHash,db,env,fetcher,collabBudget,onCollabImageSubmitted,onCollabImageSettled}){
 const started=performance.now();
 const audit=(status,code=null,httpStatus=null,diagnostic=null)=>systemEvent(db,actor.id,'CHAT_PROVIDER_IMAGE_GENERATE',status,{
  task:uuid.test(body.taskId||'')?body.taskId:null,trace:uuid.test(body.taskId||'')?body.taskId:null,plugin:'chat-api',chainId:CHAT_POLICY.chainId,category:'HTTP',
  error:code,route:'/api/v1/chat',method:'POST',httpStatus,source:'backend/src/plugins/chat-api.mjs',
  ...(diagnostic?{attributes:{reason_code:diagnostic.reason_code??null,...(sanitizeStreamDiagnostic(diagnostic)||{}),provider_request_submitted:diagnostic.provider_request_submitted??null}}:{}),
 });
 let admitted=false,submitted=false;
 const fail=(code,stage='PREFLIGHT')=>{throw imagineFailure(code,stage,'runModelServerImage',{providerSubmitted:submitted});};
 try{
  const allowed=new Set(['op','actorId','model','modelId','key','provider','imageModel','prompt','size','format','quality','count','seed','taskId','roomId','callId','requestId','profileLevel','profileVersion','transport']);
  if((body.transport!==undefined&&body.transport!=='stream-v1')||Object.keys(body).some(k=>!allowed.has(k))||!uuid.test(body.taskId||'')||!uuid.test(body.roomId||'')||
   !/^[A-Za-z0-9_.:@-]{1,180}$/.test(body.callId||'')||!/^op_[a-f0-9]{32}$/.test(body.requestId||'')||
   body.profileVersion!==PROFILE_VERSION)fail('IMAGINE_INVALID_ARGUMENTS');
  if(collabBudget!==null||env.O2_IMAGINE_WEB==='0')fail('IMAGINE_BUDGET_EXCEEDED');
  const model=body.model==='custom'?body.modelId:CHAT_POLICY.models[body.model];
  if(isByok(body.model)&&(!validModelId(model)||(body.modelId&&body.modelId!==model)))fail('IMAGINE_INVALID_ARGUMENTS');
  // Validate the negotiated profile, but do not consume the text-token quota.
  resolveProfile(body.profileLevel??DEFAULT_PROFILE);
  const config=preflightModelServerImage({agentMode:body.model,key:body.key,provider:body.provider,model:body.imageModel,
   prompt:body.prompt,size:body.size,format:body.format,quality:body.quality,count:body.count,seed:body.seed});
  request.signal.throwIfAborted();
  // Bounded per-isolate receipts complement the browser's persisted call ledger.
  // They are deliberately not a durable distributed exactly-once guarantee.
  const now=Date.now();
  for(const [id,record] of imageReceipts)if(record.expires<=now)imageReceipts.delete(id);
  const scope=JSON.stringify([actor.id,sessionHash,body.taskId,body.roomId]);
  const receipt=JSON.stringify([scope,body.callId]);
  if(imageReceipts.has(receipt))fail('IMAGINE_DUPLICATE_REQUEST');
  if(activeImageRequests>=IMAGINE_WEB_POLICY.imagineWorkerConcurrent||imageReceipts.size>=IMAGINE_WEB_POLICY.imagineReceiptLimit)fail('IMAGINE_BUDGET_EXCEEDED');
  let attempted=0;
  for(const v of imageReceipts.values())if(v.scope===scope&&v.submitted!==false)attempted+=v.count;
  if(attempted+config.count>IMAGINE_WEB_POLICY.maxImagesPerTask)fail('IMAGINE_BUDGET_EXCEEDED');
  const entry={scope,count:config.count,submitted:false,expires:now+IMAGINE_WEB_POLICY.imagineReceiptTtlMs};
  imageReceipts.set(receipt,entry);activeImageRequests++;admitted=true;
  const preflight_ms=Math.max(0,performance.now()-started);
  const provider=createRemoteImagineProvider({endpoint:resolveOpenAiUpstream(env),apiKey:body.key,model:config.model,protocol:'openai_images',fetcher});
  const binaryTransport=body.transport==='stream-v1';
  const out=await provider.generate({...config,signal:request.signal,binaryTransport,onSubmitted:async()=>{
   await onCollabImageSubmitted?.();
   submitted=true;entry.submitted=true;
  }});
  await onCollabImageSettled?.(out.usage?.total_tokens??null);
  request.signal.throwIfAborted();
  await audit('SUCCESS',null,200,out.responseDiagnostic);
  const usage={tokens:out.usage?.total_tokens??null,provider:'openai',model:config.model,preflight_ms};
  if(binaryTransport){
   const response=createImagineBinaryResponse({...out,usage},{headers,signal:request.signal,onClose:()=>{activeImageRequests--}});
   admitted=false; // reservation follows the live response stream
   return response;
  }
  return json({images:out.images.map(i=>({base64:i.base64,mime:i.meta.mime,sha256:i.meta.sha256})),usage,timing:out.timing});
 }catch(e){
  const code=request.signal.aborted?'PLUGIN_CANCELLED':/^IMAGINE_[A-Z_]+$/.test(e?.code||'')?e.code:'IMAGINE_PROVIDER_UNAVAILABLE';
  const status=imageHttpStatus(code);
  const diag=e?.diagnostic??imagineFailure(code,'PROVIDER_REQUEST','runModelServerImage',{providerSubmitted:submitted}).diagnostic;
  if(diag.provider_request_submitted===undefined)diag.provider_request_submitted=submitted;
  await audit(code==='PLUGIN_CANCELLED'?'CANCELLED':'ERROR',code,diag?.http_status??status,diag);
  return err(code,status,diag);
 }finally{if(admitted)activeImageRequests--;}
}
function buildRuntimeController(env,cfg,options={}){
 if(options.runtimeController)return options.runtimeController;
 const cfAdapter=createCloudflareAgentsRuntimeAdapter(env);
 const gcpAdapter=createGoogleCloudRunRuntimeAdapter(env,options.fetcher?{fetcher:options.fetcher}:undefined);
 const preferGcp=cfg.runtimePrimary==='google-cloud-run'&&cfg.runtimeStandbyEnabled;
 const primary=preferGcp?gcpAdapter:cfAdapter;
 const standby=cfg.runtimeStandbyEnabled?(preferGcp?cfAdapter:gcpAdapter):null;
 return createRuntimeFailoverController({
  primary,
  standby,
  errorThreshold:cfg.failoverErrorThreshold,
  cooldownMs:cfg.failoverCooldownMs,
 });
}
// Bound the runtime acknowledgement independently of the submitting browser.
const DISPATCH_ACK_TIMEOUT_MS = 10000;
function dispatchAcceptedTask(env, cfg, options, actorId, task, policy) {
 const controller = buildRuntimeController(env, cfg, options);
 return controller.dispatch({actorId, taskId: task.taskId, roomId: task.roomId}, {
  ...policy, signal: AbortSignal.timeout(DISPATCH_ACK_TIMEOUT_MS),
 });
}
export async function recoverQueuedChatTasks(env, repo, readConfig) {
 const batch = await repo.takeDispatches();
 if (!batch.length) return;
 const cfg = await readConfig();
 const results = await Promise.allSettled(batch.map(task =>
  dispatchAcceptedTask(env, cfg, {}, task.actorId, task, {submissionState:'NOT_SUBMITTED'})
 ));
 const failed = results.filter(result => result.status === 'rejected').length;
 if (failed) console.warn(JSON.stringify({event:'CHAT_BG_RECOVERY_DISPATCH_FAILED',failed}));
}
const BG_OPS=new Set(['task.submit','task.status','task.events','task.stream','task.pause','task.resume','task.cancel','task.inject']);
async function handleBackgroundTaskOp({request,body,actor,env,db,repo,cfg,options,lease,sessionHash}){
 const op=body.op;
 const auditBg=(event,status,code=null,httpStatus=null)=>systemEvent(db,actor.id,event,status,{
  task:uuid.test(body.taskId||'')?body.taskId:null,trace:uuid.test(body.taskId||'')?body.taskId:null,
  plugin:'chat-api',chainId:CHAT_POLICY.chainId,category:'HTTP',error:code,route:'/api/v1/chat',method:'POST',httpStatus,source:'backend/src/plugins/chat-api.mjs',
 });
 if(!repo.isDecoupled&&!options.allowNonDecoupledBg)return err('CHAT_BG_DB02_REQUIRED',503,{stage:'STORAGE',retryable:false,hint:'Enable CHAT_DB02_ENABLED=1 with the current DB02 schema for background tasks.'});
 if(op==='task.submit'){
  const validated=validateTaskSubmitRequest({...body,idempotencyKey:body.idempotencyKey??body.requestId});
  if(!validated.ok)return err(validated.code,400,{stage:'REQUEST',retryable:false});
  if(!uuid.test(body.taskId||'')||!uuid.test(body.roomId||''))return err('INVALID_REQUEST',400);
  // Detached runtime is currently text-only. Do not silently drop a request's
  // local tool/attachment functionality or persist opaque plugin arguments.
  if(body.tools===true||body.contexts?.length||body.plugins&&Object.values(body.plugins).some(Boolean)||body.attachments?.length)return err('CHAT_FOREGROUND_REQUIRED',409,{stage:'CAPABILITY',retryable:false});
  const modelMode=body.model||'web';
  const isWeb=modelMode==='web';
  if(!isWeb&&!isByok(modelMode))return err('INVALID_MODEL',400);
  if(body.profileVersion!=null&&body.profileVersion!==PROFILE_VERSION)return err(PROFILE_ERRORS.version,409);
  let profile;try{profile=resolveProfile(body.profileLevel??DEFAULT_PROFILE);}catch{return err(PROFILE_ERRORS.invalid,400);}
  if(body.messages.length>profile.limits.history||body.messages.some(m=>!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.tool_calls||m.tool_call_id))return err('CHAT_FOREGROUND_REQUIRED',409,{stage:'CAPABILITY',retryable:false});
  const messages=body.messages.map(m=>({role:m.role,content:m.content}));
  if(byteSize(messages)>Math.min(profile.limits.requestBytes,60*1024))return err(PROFILE_ERRORS.request,413);
  const modelId=isWeb?webModel(env):modelMode==='custom'?body.modelId:CHAT_POLICY.models[modelMode];
  if(!validModelId(modelId))return err(isWeb?'WEB_MODEL_UNAVAILABLE':'INVALID_MODEL_OR_KEY',isWeb?503:400);
  // An explicit Web catalog ID is an expectation, not a routing override.
  // Reject stale/unknown selections before accepting or billing a task.
  if(isWeb&&body.modelId!=null&&body.modelId!=='web'&&body.modelId!==modelId)
   return err('MODEL_MISMATCH',409,{stage:'CONFIG',retryable:false,submissionState:'NOT_SUBMITTED'});
  let credentialRef=null;
  if(isByok(modelMode)){
   if(body.backgroundConsent!==true)return err('BYOK_BACKGROUND_CONSENT_REQUIRED',422,{stage:'CONSENT',retryable:false,hint:'Explicit consent is required to encrypt and store a BYOK key for background execution.'});
   if(!validKey(body.key))return err('INVALID_MODEL_OR_KEY',400);
   try{credentialRef=await sealTaskCredential(env,body.key,{actorId:actor.id,taskId:body.taskId});}
   catch(e){return err(e?.code||'CREDENTIAL_ENCRYPTION_UNAVAILABLE',503,{stage:'CREDENTIALS',retryable:false});}
  }else if(!validKey(webKey(env))){
   return err('WEB_MODEL_UNAVAILABLE',503,{stage:'CONFIG',retryable:false});
  }
  let quota=0;
  if(isWeb){try{const account=await readAccountQuota(repo,actor,cfg,request.signal);if(account.role==='blacklist')return err('ACCESS_DENIED',403);quota=account.limit;}catch{return err('CHAT_STORAGE_UNAVAILABLE',503)}}
  const requestHash=await sha256Hex(JSON.stringify({roomId:body.roomId,model:modelMode,modelId,messages,profileLevel:profile.level,profileVersion:PROFILE_VERSION}));
  const idempotencyKey=typeof body.idempotencyKey==='string'&&body.idempotencyKey.trim()?body.idempotencyKey.trim().slice(0,128):body.requestId;
  const effectiveLimits={...profile.limits,maxOutputTokens:Math.min(profile.limits.outputTokens,CHAT_POLICY.unverifiedOutputCap),maxActiveTasks:cfg.maxActiveTasks};
  const snapshot={
   ...profileSnapshot({taskId:body.taskId,actorId:actor.id,roomId:body.roomId,modelId,modelMode,profileLevel:profile.level}),
   messages,
   tools:false,
   authSessionHash:sessionHash,
   isWeb,
   dailyQuota:quota,
   accountKind:actor.kind||'user',
   quotaDefaults:{guestDailyTokenLimit:cfg.guestDailyTokenLimit,memberDailyTokenLimit:cfg.memberDailyTokenLimit},
   // Exact input + output reservation is calculated by the runtime before generation.
   reservedTokens:0,
   eventBatchSize:cfg.eventBatchSize,
   streamFlushIntervalMs:cfg.streamFlushIntervalMs,
   effectiveLimits,
  };
  let created;
  try{
   created=await repo.submitTask({
    actorId:actor.id,taskId:body.taskId,roomId:body.roomId,requestId:body.requestId,operationId:body.requestId,
    idempotencyKey,requestHash,runtimeId:cfg.runtimePrimary,snapshot,credentialRef,
    ttlMs:Math.min(cfg.hardTaskTtlMs,profile.limits.taskMs,CHAT_POLICY.maxTaskMs),
   },request.signal);
  }catch(e){
   if(e?.code==='CHAT_IDEMPOTENCY_CONFLICT'||e?.code==='DUPLICATE_REQUEST')return err(e.code,409,{stage:'ADMISSION',retryable:false});
   return err('CHAT_STORAGE_UNAVAILABLE',503,{stage:'STORAGE',retryable:true});
  }
  if(created?.reused){
   const existing=created.task;
   if(existing?.taskId!==body.taskId||existing?.roomId!==body.roomId)return err('CHAT_IDEMPOTENCY_CONFLICT',409,{stage:'ADMISSION',retryable:false});
   // A queued durable acceptance may have lost its initial dispatch acknowledgement.
   // Redispatch the same task only; runtime DB02 claim prevents duplicate execution.
   let dispatchState='NOT_REQUIRED';
   if(existing.state==='QUEUED'&&existing.submissionState==='NOT_SUBMITTED'){
    try{await dispatchAcceptedTask(env,cfg,options,actor.id,existing,{submissionState:'NOT_SUBMITTED'});dispatchState='ACKNOWLEDGED';}
    catch{ dispatchState='ACK_UNKNOWN'; }
   }
   // Admission already committed. Preserve the task identity instead of
   // returning a submission failure that can trigger a new paid task.
   return Response.json({status:'OK',output:{taskId:existing.taskId,roomId:existing.roomId,status:existing.state,reused:true,runtimeId:dispatchState==='ACK_UNKNOWN'?null:existing.runtimeId,dispatchState,lastEventSeq:existing.lastEventSeq,acceptedAt:existing.createdAt}},{status:202,headers});
  }
  try{
   const dispatched=await dispatchAcceptedTask(env,cfg,options,actor.id,body,{submissionState:'NOT_SUBMITTED'});
   await auditBg('CHAT_BG_TASK_SUBMIT','SUCCESS',null,202);
   return Response.json({status:'OK',output:{taskId:body.taskId,roomId:body.roomId,status:created.task?.state||'QUEUED',reused:false,runtimeId:dispatched.runtimeId,dispatchState:'ACKNOWLEDGED',switched:dispatched.switched===true,lastEventSeq:created.task?.lastEventSeq||'0',acceptedAt:created.task?.createdAt||Date.now()}},{status:202,headers});
  }catch(e){
   // Distinguish the durable acceptance from an ambiguous wake ACK.
   // The same task remains queryable and the v16 cron will wake it; do
   // not claim that model execution started (or invite a new submission).
   await auditBg('CHAT_BG_TASK_DISPATCH_PENDING','ERROR','RUNTIME_UNAVAILABLE',202);
   return Response.json({status:'OK',output:{taskId:body.taskId,roomId:body.roomId,status:created.task?.state||'QUEUED',reused:false,runtimeId:null,dispatchState:'ACK_UNKNOWN',lastEventSeq:created.task?.lastEventSeq||'0',acceptedAt:created.task?.createdAt||Date.now()}},{status:202,headers});
  }
 }
 if(!uuid.test(body.taskId||''))return err('INVALID_REQUEST',400);
 if(op==='task.status'){
  let task;try{task=await repo.readTask(actor.id,body.taskId,request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(!task)return err('CHAT_TASK_NOT_FOUND',404);
  if(body.roomId&&body.roomId!==task.roomId)return err('CHAT_TASK_NOT_FOUND',404);
  // Do not return internal fences, encrypted credential, session hash, full
  // private prompt snapshot or opaque checkpoints through the status endpoint.
  const {taskId,roomId,state,runtimeId,rounds,submissionState,errorCode,lastEventSeq,createdAt,updatedAt,terminalAt}=task;
  return json({taskId,roomId,state,runtimeId,rounds,submissionState,errorCode,lastEventSeq,createdAt,updatedAt,terminalAt});
 }
 if((op==='task.events'||op==='task.stream')&&body.roomId){
  let task;try{task=await repo.readTask(actor.id,body.taskId,request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(!task||task.roomId!==body.roomId)return err('CHAT_TASK_NOT_FOUND',404);
 }
 if(op==='task.events'){
  const afterSeq=Number.isSafeInteger(Number(body.afterSeq))&&Number(body.afterSeq)>=0?Number(body.afterSeq):0;
  const limit=Number.isSafeInteger(Number(body.limit))&&Number(body.limit)>=1?Math.min(500,Number(body.limit)):100;
  let page;try{page=await repo.readEvents({actorId:actor.id,taskId:body.taskId,afterSeq,limit},request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(!page)return err('CHAT_TASK_NOT_FOUND',404);
  return json(page);
 }
 if(op==='task.stream'){
  if(!lease.markStream())return err(PROFILE_ERRORS.backpressure,429);
  const startSeq=Number.isSafeInteger(Number(body.afterSeq))&&Number(body.afterSeq)>=0?Number(body.afterSeq):0;
  let first;try{first=await repo.readEvents({actorId:actor.id,taskId:body.taskId,afterSeq:startSeq,limit:100},request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(!first)return err('CHAT_TASK_NOT_FOUND',404);
  const enc=new TextEncoder();
  let cursor=startSeq,closed=false;
  // Disconnecting a subscriber stream ONLY closes this SSE connection; it MUST NEVER cancel the background task.
  const maxPolls=Number.isSafeInteger(options.taskStreamMaxPolls)?options.taskStreamMaxPolls:20;
  const pollDelayMs=Number.isSafeInteger(options.taskStreamPollMs)?options.taskStreamPollMs:250;
  const sse=new ReadableStream({
   async start(controller){
    try{
     let page=first,polls=0;
     while(!closed){
      for(const ev of page.events||[]){
       if(closed)break;
       controller.enqueue(enc.encode('id: '+String(ev.seq)+'\ndata: '+JSON.stringify(ev)+'\n\n'));
       if(Number(ev.seq)>cursor)cursor=Number(ev.seq);
      }
      if(closed||page.terminal&&!page.hasMore){
       controller.enqueue(enc.encode('data: [DONE]\n\n'));
       controller.close();
       return;
      }
      if(page.hasMore){
       page=await repo.readEvents({actorId:actor.id,taskId:body.taskId,afterSeq:cursor,limit:100});
       if(!page){controller.close();return;}
       continue;
      }
      if(++polls>=maxPolls){controller.close();return;}
      await new Promise(r=>setTimeout(r,pollDelayMs));
      if(closed)return;
      page=await repo.readEvents({actorId:actor.id,taskId:body.taskId,afterSeq:cursor,limit:100});
      if(!page){controller.close();return;}
     }
    }catch{try{controller.close();}catch{}}
   },
   cancel(){closed=true;}
  });
  return new Response(sse,{headers:{...headers,'Content-Type':'text/event-stream; charset=utf-8'}});
 }
 if(op==='task.cancel'){
  if(!uuid.test(body.roomId||''))return err('INVALID_REQUEST',400);
  let receipt;try{receipt=await repo.requestTaskCancellation(actor.id,body.taskId,body.roomId,request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(receipt.accepted&&!receipt.idempotent){
   try{
    const cf=createCloudflareAgentsRuntimeAdapter(env);
    const gcp=createGoogleCloudRunRuntimeAdapter(env,options.fetcher?{fetcher:options.fetcher}:undefined);
    await Promise.allSettled([cf.cancel({actorId:actor.id,taskId:body.taskId}),gcp.cancel({actorId:actor.id,taskId:body.taskId})]);
   }catch{}
   await auditBg('CHAT_BG_TASK_CANCEL','SUCCESS',null,200);
  }
  // A submitted request can remain CANCELLING until the execution authority
  // settles it. A dispatch acknowledgement is not a terminal receipt.
  return json({cancelled:receipt.state==='CANCELLED',cancellationRequested:receipt.accepted,state:receipt.state});
 }
 if(op==='task.pause'||op==='task.resume'||op==='task.inject'){
  let task;try{task=await repo.readTask(actor.id,body.taskId,request.signal);}catch{return err('CHAT_STORAGE_UNAVAILABLE',503);}
  if(!task||body.roomId&&task.roomId!==body.roomId)return err('CHAT_TASK_NOT_FOUND',404);
  if(TERMINAL_TASK_STATES.has(task.state))return err('CHAT_TASK_TERMINAL',409);
  if(op==='task.pause'){
   if(task.state==='PAUSED')return json({taskId:task.taskId,state:'PAUSED',idempotent:true});
   if(task.state!=='QUEUED'&&task.state!=='RUNNING')return err('CHAT_TASK_INVALID_STATE',409);
   return err('CHAT_BACKGROUND_PAUSE_UNSUPPORTED',409,{stage:'CAPABILITY',retryable:false});
  }
  if(op==='task.resume'){
   if(task.state==='UNKNOWN_OUTCOME'||task.submissionState!=='NOT_SUBMITTED')return err('FAILOVER_BLOCKED_UNKNOWN_OUTCOME',409);
   if(task.state!=='PAUSED'&&task.state!=='WAITING_FOREGROUND'&&task.state!=='QUEUED')return err('CHAT_TASK_INVALID_STATE',409);
   try{
    const d=await dispatchAcceptedTask(env,cfg,options,actor.id,task,{submissionState:task.submissionState,activeRuntimeId:task.runtimeId});
    return json({taskId:task.taskId,resumed:true,runtimeId:d.runtimeId});
   }catch(e){return err(e?.code||'RUNTIME_UNAVAILABLE',503);}
  }
  if(typeof body.text!=='string'||!body.text.trim()||byteSize(body.text)>8192)return err('INVALID_REQUEST',400);
  return err('CHAT_BACKGROUND_INJECT_UNSUPPORTED',409,{stage:'CAPABILITY',retryable:false});
 }
 return err('INVALID_REQUEST',400);
}
// A metric is optional, but once dispatched its database permit must be
// settled. Keep the bounded repository promise alive even if the stream
// consumer disconnects, and await it before sending the final result.
function retainWorkerWork(options,pending){
 if(typeof options.waitUntil==='function'){try{options.waitUntil(pending);}catch{/* still await on response path */}}
 return pending;
}
async function finishProviderObservation(env, options, observation) {
 await retainWorkerWork(options,recordChatProviderObservation(env,observation));
}
async function runChatRoute(request,env,db,options={},lease){
 const {fetcher=fetch,onCollabRoundSettled=null,onCollabModelSubmitted=null,onCollabBudgetRequired=null,onCollabImageSubmitted=null,onCollabImageSettled=null}=options;
 let collabBudget=options.collabBudget??null;
 if(request.method!=='POST')return err('METHOD_NOT_ALLOWED',405);
 if(request.headers.get('Origin')!==new URL(request.url).origin)return err('ACCESS_DENIED',403);
 if(!db)return err('AUTH_UNAVAILABLE',503);
 const token=sessionToken(request);if(!token)return err('AUTH_REQUIRED',401);
 let actor,body,bodyBytes;const sessionHash=await digest(token);
 try{actor=await db.session(sessionHash);}catch{return err('AUTH_UNAVAILABLE',503)}
 if(!actor)return err('AUTH_REQUIRED',401);
 try{({body,size:bodyBytes}=await boundedJson(request,lease));if(!body||typeof body!=='object'||Array.isArray(body))throw Error()}catch(e){return e?.code===PROFILE_ERRORS.request?err(e.code,413):e?.code===PROFILE_ERRORS.backpressure?err(e.code,429):err('INVALID_REQUEST',400)}
 // Bind a local chat snapshot to the same authenticated actor across tabs.
 if(typeof body.actorId!=='string'||body.actorId!==actor.id)return err('CHAT_ACTOR_MISMATCH',403);
 // Pure BYOK calls never create Chat tasks, repositories or Agent context.
 if(body.op==='model.request')return runPureModelRequest({request,body,actor,db,fetcher});
 const repo=options.chatRepository||createChatRepository(env,db,options.databasePluginFactory,{realtime:true});
 let cfg;try{cfg=await getEffectiveChatConfig(env,{catalogs:options.adminCatalogs,signal:request.signal,requireAuthoritative:body.op==='task.submit'||body.op==='stream'&&body.model==='web'});}catch{return err('CHAT_STORAGE_UNAVAILABLE',503,{stage:'CONFIG',retryable:true});}
 const upstream=resolveOpenAiUpstream(env);
 let quotaRead;const accountQuota=()=>quotaRead??=readAccountQuota(repo,actor,cfg,request.signal);
 if(BG_OPS.has(body.op)){
  const pending=handleBackgroundTaskOp({request,body,actor,env,db,repo,cfg,options,lease,sessionHash});
  // Register before the DB acknowledgement so a disconnect during handoff
  // cannot tear down the Worker while it is scheduling an accepted task.
  if(body.op==='task.submit'||body.op==='task.resume')return retainWorkerWork(options,pending);
  return pending;
 }
 if(body.op==='quota'){try{return json({...await accountQuota(),modelId:webModel(env),configured:validKey(webKey(env))&&validModelId(webModel(env))})}catch{return err('CHAT_STORAGE_UNAVAILABLE',503)}}
 if(body.op==='rates'){const table=await getCachedRateTable(env,options,request.signal);return table?json(table):err('CHAT_STORAGE_UNAVAILABLE',503);}
 if(body.op==='cancel'){
  if(!uuid.test(body.taskId||'')||!uuid.test(body.roomId||''))return err('INVALID_REQUEST');
  try{return json({cancelled:await repo.cancelChatTask(actor.id,body.taskId,body.roomId)})}catch{return err('CHAT_STORAGE_UNAVAILABLE',503)}
 }
 if(body.op==='image_generate')return runModelServerImage({request,body,actor,sessionHash,db,env,fetcher,collabBudget,onCollabImageSubmitted,onCollabImageSettled});
 if(body.op==='web_search'||body.op==='web_probe'){
  const traceId=uuid.test(body.taskId||'')?body.taskId:crypto.randomUUID();
  const operationId=uuid.test(body.requestId||'')?body.requestId:crypto.randomUUID();
  let agentConfig=null;
  // Meter only actual upstream submissions, not the browser/Worker hop,
  // preflight or internal router calls. An ambiguous POST still counts as
  // an observed submission, not as a confirmed provider-internal search.
  const webStarted=performance.now(),eventId=crypto.randomUUID();
  let submissions=0;
  const searchFetcher=(...args)=>{submissions++;return fetcher(...args)};
  const searchReceipt=(status,out=null,errorCode=null)=>({
   event_id:eventId,operation_id:operationId,task_id:traceId,actor_id:actor.id,
   session_id:null,timestamp_utc:new Date().toISOString(),
   provider:out?.provider||safeToken(body.customConfig?.provider||body.provider||agentConfig?.provider)||null,
   model:out?.model||safeToken(body.customConfig?.model||agentConfig?.model||body.modelId)||null,
   logical_count:1,search_count:submissions,provider_requests:submissions,
   count_source:'OBSERVED_HTTP_SUBMISSIONS',
   provider_search_count:out?.usage?.web_search_calls??null,
   provider_count_source:out?.usage?.web_search_calls==null?'UNRECORDED':out.protocol==='anthropic_messages'&&out.usage.billable_search_units!=null?'PROVIDER_REPORTED':'PROVIDER_OUTPUT_OBSERVED',
   status,retry_count:Math.max(0,submissions-1),duration_ms:Math.round(performance.now()-webStarted),
   error_code:errorCode,input_tokens:out?.usage?.input_tokens??null,output_tokens:out?.usage?.output_tokens??null,
  });
  const rejected=(code,status=400,diagnostic=null)=>err(code,status,{
   ...(diagnostic??{}),
   ...(body.op==='web_search'||body.op==='web_probe'&&body.dryRun!==true?{network_search_usage:searchReceipt('ERROR',null,code)}:{}),
  });
  if(collabBudget!==null)return rejected('COLLAB_BUDGET_EXCEEDED',429);
  if(env.O2_NATIVE_WEB_SEARCH==='0'){
   return rejected('WEB_SEARCH_PROVIDER_UNAVAILABLE',503,{stage:'FEATURE_FLAG',retryable:false,hint:'Native web search is disabled by O2_NATIVE_WEB_SEARCH=0.'});
  }
  const allowedWebFields=body.op==='web_search'
   ?new Set(['op','actorId','mode','query','provider','protocol','model','modelId','key','customConfig','taskId','requestId'])
   :new Set(['op','actorId','mode','provider','protocol','model','modelId','key','customConfig','dryRun','confirmLiveProbe','taskId','requestId']);
  if(Object.keys(body).some(k=>!allowedWebFields.has(k)))return rejected('INVALID_REQUEST',400);
  const mode=body.mode??'system';
  if(mode!=='system'&&mode!=='custom')return rejected('WEB_INVALID_CONFIG',400,{stage:'MODE_RESOLVE',retryable:false});
  if(body.key!==undefined&&body.key!==null&&!validKey(body.key))return rejected('INVALID_MODEL_OR_KEY',400);
  const usingServerKey=!body.key;
  if(usingServerKey&&!(body.op==='web_probe'&&body.dryRun===true)){
   let account;try{account=await accountQuota();}catch{return rejected('CHAT_STORAGE_UNAVAILABLE',503);}
   if(account.role==='blacklist')return rejected('ACCESS_DENIED',403);
   if(account.available<CHAT_POLICY.minOutputTokens){
    await systemEvent(db,actor.id,'CHAT_PROVIDER_'+body.op.toUpperCase(),'ERROR',{task:traceId,trace:traceId,chainId:CHAT_POLICY.chainId,plugin:'chat-api',category:'HTTP',error:'DAILY_QUOTA_EXCEEDED',route:'/api/v1/chat',method:'POST',httpStatus:429,source:'backend/src/plugins/chat-api.mjs'});
    return rejected('DAILY_QUOTA_EXCEEDED',429,{stage:'QUOTA',retryable:false,hint:'Daily token quota exhausted.'});
   }
  }
  const reqProtocol=body.protocol||body.customConfig?.protocol||(
   body.provider==='anthropic'||body.customConfig?.provider==='anthropic'?'anthropic_messages':
   (body.provider==='google'||body.provider==='gemini'||body.customConfig?.provider==='google'||body.customConfig?.provider==='gemini')?'gemini_generate_content':
   'openai_responses'
  );
  if(!NATIVE_PROTOCOLS.includes(reqProtocol)){
   return rejected('WEB_NATIVE_UNSUPPORTED_PROTOCOL',422,{stage:'MODE_RESOLVE',protocol:safeToken(reqProtocol),retryable:false});
  }
  // Never transmit Worker server API keys to a non-default custom endpoint origin.
  const customEndpoint=body.customConfig?.endpoint;
  if(usingServerKey&&typeof customEndpoint==='string'&&customEndpoint.trim()!==''){
   let sameOrigin=false;
   try{
    sameOrigin=new URL(customEndpoint).origin===new URL(DEFAULT_NATIVE_ENDPOINTS[reqProtocol]).origin;
   }catch{sameOrigin=false;}
   if(!sameOrigin){
    return rejected('WEB_INVALID_CONFIG',400,{stage:'CREDENTIALS',retryable:false,repair_hint:'Server API keys cannot be transmitted to custom endpoints; supply a BYOK key or use the official default endpoint.'});
   }
  }
  const resolvedApiKey=body.key||(
   reqProtocol==='anthropic_messages'?env.ANTHROPIC_API_KEY:
   reqProtocol==='gemini_generate_content'?env.GEMINI_API_KEY:
   webKey(env)
  )||null;
  agentConfig=mode==='system'?{
   protocol:reqProtocol,
   provider:body.provider||(reqProtocol==='anthropic_messages'?'anthropic':reqProtocol==='gemini_generate_content'?'google':'openai'),
   model:body.model==='web'||!body.model?(reqProtocol==='openai_responses'?webModel(env):body.modelId||''):(body.modelId||CHAT_POLICY.models[body.model]||body.model),
   modelMode:body.model||'web',
  }:null;
  const webAudit=(status,code=null,httpStatus=null)=>systemEvent(db,actor.id,'CHAT_PROVIDER_'+body.op.toUpperCase(),status,{task:traceId,trace:traceId,chainId:CHAT_POLICY.chainId,plugin:'chat-api',category:'HTTP',error:code,route:'/api/v1/chat',method:'POST',httpStatus,source:'backend/src/plugins/chat-api.mjs'});
  const service={openai_responses:'openai.native_search',anthropic_messages:'anthropic.native_search',gemini_generate_content:'google.gemini_search'}[reqProtocol];
  const observe=run=>usingServerKey&&mode==='system'&&body.op==='web_search'?
   providerEvidenceFor(env).observe(service,'passive',request.signal,run,()=>submissions>0):run();
  try{
   if(body.op==='web_probe'){
    const out=await probeNativeWebSearch({
     mode,agentConfig,customConfig:body.customConfig??null,apiKey:resolvedApiKey,
     dryRun:body.dryRun===true,confirmLiveProbe:body.confirmLiveProbe===true,
     fetcher:searchFetcher,signal:request.signal,traceId,
    });
    await webAudit('SUCCESS',null,200);
    return json(body.dryRun===true?out:{...out,network_search_usage:searchReceipt('SUCCESS',out)});
   }
   const out=await observe(()=>executeNativeWebSearch({
    query:body.query,mode,agentConfig,customConfig:body.customConfig??null,
    apiKey:resolvedApiKey,fetcher:searchFetcher,signal:request.signal,traceId,operationId,
   }));
   await webAudit('SUCCESS',null,200);
   return json({...out,network_search_usage:searchReceipt('SUCCESS',out)});
  }catch(e){
   const code=typeof e?.code==='string'?e.code:'WEB_SEARCH_PROVIDER_UNAVAILABLE';
   const status=nativeWebHttpStatus(code);
   await webAudit('ERROR',code,e?.diagnostic?.http_status??status);
   return err(code,status,{
    ...(e?.diagnostic??{stage:'NATIVE_WEB',retryable:false}),
    ...(body.op==='web_search'||body.op==='web_probe'&&body.dryRun!==true?{network_search_usage:searchReceipt(code==='PLUGIN_CANCELLED'?'CANCELLED':'ERROR',null,code)}:{}),
   });
  }
 }
 const web=body.model==='web';if(!web&&!isByok(body.model))return err('INVALID_MODEL');
 // Server-only caller option; never read token ceilings from the request body.
 if(collabBudget!==null&&(body.op!=='stream'||!Number.isSafeInteger(collabBudget)||collabBudget<0))return err('COLLAB_BUDGET_EXCEEDED',429);
 let profile;try{profile=resolveProfile(body.profileLevel??DEFAULT_PROFILE)}catch{return err(PROFILE_ERRORS.invalid)}
 if(body.profileVersion!=null&&body.profileVersion!==PROFILE_VERSION)return err(PROFILE_ERRORS.version,409);
 const model=web?webModel(env):body.model==='custom'?body.modelId:CHAT_POLICY.models[body.model],key=web?webKey(env):body.key;
 if(!web&&body.modelId&&body.modelId!==model)return err('MODEL_MISMATCH');
 // Existing Chat sends an empty ID for the Web alias. An explicit verify
 // selection, such as the Extension catalog model ID, must match.
 if(web&&body.op==='verify'&&body.modelId&&body.modelId!=='web'&&body.modelId!==model)return err('MODEL_MISMATCH',409);
 if(!validModelId(model)||!validKey(key))return err(web?'WEB_MODEL_UNAVAILABLE':'INVALID_MODEL_OR_KEY',web?503:400);
 const auth={'Authorization':'Bearer '+key,'Content-Type':'application/json'};
 let admittedTrace=null,attachmentAudit=null;
 const audit=(status,code=null,httpStatus=null,diagnostic=null)=>systemEvent(db,actor.id,'CHAT_PROVIDER_'+body.op.toUpperCase(),status,{task:uuid.test(body.taskId||'')?body.taskId:null,trace:admittedTrace,chainId:CHAT_POLICY.chainId,plugin:'chat-api',category:'HTTP',error:code,route:'/api/v1/chat',method:'POST',httpStatus,source:'backend/src/plugins/chat-api.mjs',attachment:attachmentAudit,...(diagnostic?{attributes:sanitizeCollabBudgetDiagnostic(diagnostic)}:{})});
 if(body.op==='verify'){
  // Workers before 2026-12-22 reject redirect:'error' before fetch. Manual
  // redirects are never followed, so Authorization cannot reach another origin.
  let r, data, quota;
  const reject=async(code,status)=>{await audit('ERROR',code,r?.status??null);return err(code,status)};
  const signal=AbortSignal.timeout(CHAT_POLICY.verifyMs);
  try{r=await fetcher(upstream+'/models/'+encodeURIComponent(model),{headers:auth,redirect:'manual',signal})}
  catch(e){return reject(signal.aborted||e?.name==='TimeoutError'?'MODEL_CONNECTION_TIMEOUT':'MODEL_CONNECTION_FAILED',503)}
  if(r.status>=300&&r.status<400)return reject('MODEL_REDIRECT_BLOCKED',502);
  if(r.status===401)return reject('API_KEY_INVALID',422);
  if(r.status===403||r.status===404)return reject('MODEL_ACCESS_DENIED',422);
  if(r.status===429)return reject('MODEL_RATE_LIMITED',429);
  if(!r.ok)return reject('MODEL_VERIFICATION_FAILED',r.status>=500?503:422);
  try{data=await r.json()}catch{return reject(signal.aborted?'MODEL_CONNECTION_TIMEOUT':'MODEL_RESPONSE_INVALID',502)}
  if(data?.id!==model)return reject('MODEL_MISMATCH',422);
  try{quota=web?await accountQuota():undefined;if(quota?.role==='blacklist')return reject('ACCESS_DENIED',403)}
  catch{return reject('CHAT_STORAGE_UNAVAILABLE',503)}
  const capsMap=parseOutputCaps(env.AI_OUTPUT_CAPS);
  const cap=capsMap?(capsMap[model]??CHAT_POLICY.unverifiedOutputCap):null;
  const capabilities={
   modelsEndpoint:'SUPPORTED',
   outputCap:Number.isSafeInteger(cap)&&cap>=CHAT_POLICY.minOutputTokens?cap:null,
   responsesApi:'UNVERIFIED',
   inputTokensEndpoint:'UNVERIFIED',
   streaming:'UNVERIFIED',
   functionCalling:'UNVERIFIED',
   reasoningEncryptedContent:'UNVERIFIED',
   usageReporting:'UNVERIFIED',
   nativeWebSearch:resolveNativeCapability({protocol:'openai_responses',model}).status,
   imagineGeneration:web?'BYOK_REQUIRED':env.O2_IMAGINE_WEB==='0'?'DISABLED':'UNVERIFIED',
  };
  if(body.probeTokenCount===true||body.probeCapabilities===true){
   const probeSig=AbortSignal.timeout(CHAT_POLICY.verifyMs);
   try{
    const pr=await fetcher(upstream+'/responses/input_tokens',{method:'POST',headers:auth,body:JSON.stringify({model,input:[{role:'user',content:'ping'}]}),redirect:'manual',signal:probeSig});
    if(pr.ok){
     const pj=await pr.json();
     capabilities.inputTokensEndpoint=Number.isSafeInteger(pj?.input_tokens)&&pj.input_tokens>=0?'SUPPORTED':'INVALID_RESPONSE';
    }else{
     await pr.body?.cancel().catch(()=>{});
     capabilities.inputTokensEndpoint=classifyTokenCountHttpError(pr.status).code;
    }
   }catch(e){
    capabilities.inputTokensEndpoint=probeSig.aborted||e?.name==='TimeoutError'?'MODEL_CONNECTION_TIMEOUT':'MODEL_CONNECTION_FAILED';
   }
  }
  if(body.probeCapabilities===true){
   const probeSig=AbortSignal.timeout(CHAT_POLICY.verifyMs);
   try{
    const rr=await fetcher(upstream+'/responses',{
     method:'POST',
     headers:auth,
     body:JSON.stringify({
      model,
      input:[{role:'user',content:'ping'}],
      stream:true,
      store:false,
      include:['reasoning.encrypted_content'],
      max_output_tokens:CHAT_POLICY.minOutputTokens,
      tools:[wpsTool],
      parallel_tool_calls:false,
     }),
     redirect:'manual',
     signal:probeSig,
    });
    if(!rr.ok){
     const info=classifyProviderHttpError(rr.status);
     const pe=await readSafeProviderError(rr);
     capabilities.responsesApi=pe||info.code;
     capabilities.functionCalling='UNVERIFIED';
     capabilities.streaming='UNVERIFIED';
    }else if(!rr.body||!rr.headers.get('content-type')?.includes('text/event-stream')){
     await rr.body?.cancel().catch(()=>{});
     capabilities.responsesApi='SUPPORTED';
     capabilities.streaming='UNSUPPORTED';
    }else{
     capabilities.responsesApi='SUPPORTED';
     capabilities.streaming='SUPPORTED';
     capabilities.functionCalling='SUPPORTED';
     capabilities.reasoningEncryptedContent='SUPPORTED';
     const reader=rr.body.getReader(),dec=new TextDecoder();
     let pbuf='',sawUsage=false,sawTerminal=false;
     try{
      while(!sawTerminal&&pbuf.length<=65536){
       const {value,done}=await reader.read();
       if(done)break;
       pbuf+=dec.decode(value,{stream:true});
       let idx;
       while((idx=pbuf.indexOf('\n'))>=0){
        const line=pbuf.slice(0,idx).trim();pbuf=pbuf.slice(idx+1);
        if(!line.startsWith('data:'))continue;
        const data=line.slice(5).trim();
        if(!data||data==='[DONE]'){sawTerminal=true;break;}
        try{
         const ev=JSON.parse(data);
         if(ev.type==='response.completed'||ev.type==='response.incomplete'||ev.type==='response.failed'||ev.type==='error'){
          sawTerminal=true;
          const u=ev.response?.usage;
          if(u&&Number.isSafeInteger(u.input_tokens)&&Number.isSafeInteger(u.output_tokens)&&Number.isSafeInteger(u.total_tokens))sawUsage=true;
         }
        }catch{sawTerminal=true;break;}
       }
      }
     }finally{
      await reader.cancel().catch(()=>{});
      try{reader.releaseLock()}catch{}
     }
     capabilities.usageReporting=sawUsage?'SUPPORTED':'UNVERIFIED';
    }
   }catch(e){
    capabilities.responsesApi=probeSig.aborted||e?.name==='TimeoutError'?'MODEL_CONNECTION_TIMEOUT':'MODEL_CONNECTION_FAILED';
   }
  }
  if(web)await finishProviderObservation(env,options,{serviceId:'openai.verify',ok:true,catalogs:options.adminCatalogs,repository:repo});
  await audit('SUCCESS',null,r.status);return json({modelId:model,quota,capabilities});
 }
 if(body.op!=='stream'||!uuid.test(body.requestId||'')||typeof body.tools!=='boolean')return err('INVALID_REQUEST');
 if(!lease.markStream())return err(PROFILE_ERRORS.backpressure,429,{stage:'ADMISSION',reason_code:'WORKER_BACKPRESSURE',resource_state:'WAITING_RESOURCE',retryable:true,retry_after_ms:COLLAB_ADMISSION_POLICY.queueBaseMs,provider_request_submitted:false});
 // Versioned task protocol: old pages must reload, rather than silently using
 // an unmetered continuation. The server never accepts client limit values.
 if(!uuid.test(body.taskId||'')||!uuid.test(body.roomId||'')||!Number.isSafeInteger(body.round)||body.profileVersion!==PROFILE_VERSION||typeof body.profileLevel!=='string')return err('AI_PROFILE_UPGRADE_REQUIRED',409);
 const allowedFields=new Set(['op','actorId','requestId','model','modelId','key','messages','contexts','tools','taskId','roomId','profileLevel','profileVersion','round','pdfReviewImage','plugins']);
 if(Object.keys(body).some(k=>!allowedFields.has(k)))return err('INVALID_REQUEST');
 if(body.plugins!==undefined&&(!body.plugins||typeof body.plugins!=='object'||Array.isArray(body.plugins)||Object.keys(body.plugins).some(k=>(k!=='imagine'&&k!=='web'&&k!=='nativeWebSearch')||typeof body.plugins[k]!=='boolean')))return err('INVALID_REQUEST');
 const limits=profile.limits;
 if(bodyBytes>limits.requestBytes)return err(PROFILE_ERRORS.request,413);
 const visionAvailable=visionModel(env,model,profile.level),image=body.pdfReviewImage;
 if(image!=null&&(!visionAvailable||!image||Array.isArray(image)||typeof image!=='object'||
  Object.keys(image).length!==5||!validCallId(image.callId)||typeof image.artifactId!=='string'||!/^art_[a-f0-9]{32}$/.test(image.artifactId)||
  !Number.isSafeInteger(image.page)||image.page<1||image.page>9999||!Number.isSafeInteger(image.revision)||image.revision<0||
  typeof image.jpeg!=='string'||image.jpeg.length>PDF_VISION_POLICY.maxBase64Chars||image.jpeg.length%4!==0||
  !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(image.jpeg)))return err('PDF_VISION_INVALID_IMAGE');
 let messages,input,contexts,usedTools;
 try{
  messages=cleanMessages(body.messages,isByok(body.model));contexts=(body.contexts||[]).map(responseItems);input=inputItems(messages,contexts,image);
  usedTools=contexts.reduce((n,items)=>n+items.filter(i=>i.type==='function_call').length,0);
  if(contexts.length!==body.round-1)throw Error();
 }catch(e){
  const attachmentErrors=['CHAT_ATTACHMENT_FORMAT_UNSUPPORTED','CHAT_ATTACHMENT_BYTES_INVALID','CHAT_ATTACHMENT_LIMIT','CHAT_ATTACHMENT_BYOK_REQUIRED'];
  if(attachmentErrors.includes(e.code))return err(e.code,e.code==='CHAT_ATTACHMENT_LIMIT'?413:422,{stage:'ATTACHMENT_PREFLIGHT',retryable:false,hint:'Use supported, valid attachments within the current profile and personal API key.'});
  return err('INVALID_MESSAGES');
 }
 const hasAttachments=messages.some(m=>m.role==='user'&&Array.isArray(m.content));
 if(hasAttachments){const parts=messages.filter(m=>m.role==='user'&&Array.isArray(m.content)).flatMap(m=>m.content.filter(p=>p.type!=='input_text'));attachmentAudit={count:parts.length,types:[...new Set(parts.map(p=>p.type==='input_image'?'image':'file'))],mode:body.model,room:body.roomId,dispatched:false};}
 // Known non-Responses model families cannot consume these native inputs.
 if(hasAttachments&&knownUnsupportedAttachmentModel(model))
  return err('CHAT_MODEL_ATTACHMENT_UNSUPPORTED',422,{stage:'CAPABILITY',retryable:false,hint:'Choose a Responses model supporting file or image inputs.'});
 if(messages.filter(m=>m.role!=='tool'&&!m.tool_calls?.length).length>limits.history)return err(PROFILE_ERRORS.history,413);
 if(body.round<1||body.round>limits.rounds||usedTools>limits.tools)return err(PROFILE_ERRORS.budget,429);
 const tools=body.tools&&usedTools<limits.tools&&body.round<limits.rounds;
 const extraTools=[...(env.O2_IMAGINE_WEB==='1'||body.plugins?.imagine?[imagineTool]:[]),...(env.O2_IMAGINE_WEB==='1'||body.plugins?.web?[webTool]:[])];
 let useInlineNativeWeb=false;
 if(tools&&nativeWebInlineEnabled(env,body)){
  const nativeCap=resolveNativeCapability({protocol:'openai_responses',model});
  if(nativeCap.status==='UNSUPPORTED'){
   if(body.plugins?.nativeWebSearch===true){
    return err('WEB_NATIVE_UNSUPPORTED_MODEL',422,{stage:'CAPABILITY',provider:'openai',protocol:'openai_responses',model,retryable:false,repair_hint:'Select a model that supports OpenAI Responses web_search.'});
   }
  }else useInlineNativeWeb=true;
 }
 const hostedTools=useInlineNativeWeb?[{type:'web_search'}]:[];
 const includeFields=['reasoning.encrypted_content',...(useInlineNativeWeb?['web_search_call.action.sources']:[])];
 const payload={model,input,stream:true,store:false,include:includeFields,max_output_tokens:limits.outputTokens,...(tools?{tools:[wpsTool,...(limits.artifactFileBytes?[visionAvailable?{...artifactTool,description:artifactTool.description+visionGuidance}:artifactTool]:[]),...extraTools,...hostedTools],parallel_tool_calls:false}:{})};
 const enabledTools=new Set((payload.tools||[]).filter(t=>t.type==='function').map(t=>t.name));
 // Apply deployment-verified model capabilities, never client-supplied ceilings.
 const capsMap=parseOutputCaps(env.AI_OUTPUT_CAPS);
 if(!capsMap)return err('INVALID_MODEL_CAP',503,{stage:'CONFIG',retryable:false,hint:'AI_OUTPUT_CAPS must be a valid JSON object.'});
 const cap=capsMap[model]??CHAT_POLICY.unverifiedOutputCap;
 if(!Number.isSafeInteger(cap)||cap<CHAT_POLICY.minOutputTokens)return err('INVALID_MODEL_CAP',503,{stage:'CONFIG',retryable:false});
 const providerLimits=resolveProfile(profile.level,{provider:{outputTokens:cap}});
 payload.max_output_tokens=providerLimits.domains.ai.outputTokens;
 if(byteSize(payload)>limits.requestBytes)return err(PROFILE_ERRORS.request,413);
 let quota=0;
 let remaining=null,inputTokens=null,quotaBound=false,budgetSource=providerLimits.clamps?.outputTokens?'PROVIDER':'PROFILE';
 const quotaError=async()=>{await audit('ERROR','DAILY_QUOTA_EXCEEDED',429);return err('DAILY_QUOTA_EXCEEDED',429,{stage:'QUOTA',retryable:false,hint:'Daily token quota exhausted.'})};
 if(web||collabBudget!==null){
  if(web){
   let account;try{account=await accountQuota()}catch{return err('CHAT_STORAGE_UNAVAILABLE',503)}
   if(account.role==='blacklist')return err('ACCESS_DENIED',403);
   quota=account.limit;remaining=account.available;
   if(remaining<CHAT_POLICY.minOutputTokens)return quotaError();
  }else remaining=Infinity;
  // Count the identical model/input/tools at the provider. HTTP bytes are
  // a transport limit only; they must never be used as an input token estimate.
  const countBody={model,input,...(tools?{tools:payload.tools,parallel_tool_calls:payload.parallel_tool_calls}:{})};
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(CHAT_POLICY.verifyMs)]);
  let count;
  try{
   count=await fetcher(upstream+'/responses/input_tokens',{method:'POST',headers:auth,body:JSON.stringify(countBody),redirect:'manual',signal});
  }catch(e){
   const timedOut=signal.aborted||e?.name==='TimeoutError';
   const code=timedOut?'MODEL_CONNECTION_TIMEOUT':'MODEL_TOKEN_COUNT_UNAVAILABLE';
   await audit('ERROR',code);
   return err(code,503,{stage:'TOKEN_COUNT',retryable:true,hint:timedOut?'Token counting timed out; retry shortly.':'Could not reach /responses/input_tokens.'});
  }
  if(!count.ok){
   const providerError=await readSafeProviderError(count);
   const info=classifyTokenCountHttpError(count.status);
   await audit('ERROR',info.code,count.status);
   return err(info.code,info.status,{stage:'TOKEN_COUNT',http_status:count.status,...(providerError?{provider_error:providerError}:{}),retryable:info.retryable,hint:info.hint});
  }
  let countJson;
  try{
   countJson=await count.json();
  }catch{
   const code=signal.aborted?'MODEL_CONNECTION_TIMEOUT':'MODEL_TOKEN_COUNT_INVALID_RESPONSE';
   await audit('ERROR',code,count.status);
   return err(code,signal.aborted?503:502,{stage:'TOKEN_COUNT',retryable:signal.aborted,hint:'Token counting endpoint returned invalid JSON.'});
  }
  inputTokens=countJson?.input_tokens;
  if(!Number.isSafeInteger(inputTokens)||inputTokens<0){
   await audit('ERROR','MODEL_TOKEN_COUNT_INVALID_COUNT',count.status);
   return err('MODEL_TOKEN_COUNT_INVALID_COUNT',502,{stage:'TOKEN_COUNT',retryable:false,hint:'Provider response omitted a valid non-negative integer input_tokens.'});
  }
  let budgetDiag=null;
  if(collabBudget!==null&&collabBudget-inputTokens<CHAT_POLICY.minOutputTokens&&onCollabBudgetRequired){
   try{
    const granted=await onCollabBudgetRequired({inputTokens,outputCap:payload.max_output_tokens,onDiagnostic:d=>{budgetDiag=d;}});
    if(!Number.isSafeInteger(granted)||granted<collabBudget)throw Error('invalid budget authority');
    collabBudget=granted;
   }catch(e){return err(e?.code||'COLLAB_BUDGET_REALLOCATION_FAILED',409,{stage:'BUDGET',retryable:false,source:'COLLAB',...(budgetDiag||{})})}
  }
  const available=Math.min(remaining,collabBudget??Infinity)-inputTokens;
  if(available<CHAT_POLICY.minOutputTokens){
   if(collabBudget!==null&&collabBudget-inputTokens<CHAT_POLICY.minOutputTokens){
    if(budgetDiag?.defer_reason==='PARENT_PENDING_MODEL'){
     await audit('ERROR','PARENT_PENDING_MODEL',429,{...budgetDiag,provider_request_submitted:false});
     return err('PARENT_PENDING_MODEL',429,{stage:'BUDGET',source:'COLLAB',resource_state:'WAITING_RESOURCE',retryable:true,retry_after_ms:COLLAB_ADMISSION_POLICY.queueBaseMs,provider_request_submitted:false,...budgetDiag,hint:'Parent agent has an active model round; waiting to reschedule budget allocation.'});
    }
    await audit('ERROR','COLLAB_BUDGET_EXCEEDED',429,{...budgetDiag,remaining_tokens:collabBudget,input_tokens:inputTokens,min_output_tokens:CHAT_POLICY.minOutputTokens,provider_request_submitted:false});
    return err('COLLAB_BUDGET_EXCEEDED',429,{stage:'BUDGET',source:'COLLAB',remaining_tokens:collabBudget,input_tokens:inputTokens,min_output_tokens:CHAT_POLICY.minOutputTokens,provider_request_submitted:false,retryable:false,...(budgetDiag||{}),hint:'Collab token budget is insufficient for this round.'});
   }
   return quotaError();
  }
  quotaBound=remaining-inputTokens<=payload.max_output_tokens&&(collabBudget===null||remaining<=collabBudget);
  const effectiveCap=Math.min(available,resolveProfile(profile.level,{provider:{outputTokens:cap},account:{outputTokens:available}}).domains.ai.outputTokens);
  if(collabBudget!==null&&collabBudget-inputTokens===effectiveCap)budgetSource='COLLAB';
  else if(quotaBound)budgetSource='ACCOUNT';
  else if(cap<=limits.outputTokens&&cap===effectiveCap)budgetSource='PROVIDER';
  else budgetSource='PROFILE';
  payload.max_output_tokens=effectiveCap;
 }
 const wire=JSON.stringify(payload);
 const snapshot=profileSnapshot({taskId:body.taskId,actorId:actor.id,roomId:body.roomId,modelId:model,modelMode:body.model,profileLevel:profile.level});
 // Hold a hard generation bound atomically across tabs; settle with actual
 // provider usage, not this hold. No charge is applied by the count endpoint.
 const reserved=web?inputTokens+payload.max_output_tokens:0;
 const roundKey={actor:actor.id,task:body.taskId,request:body.requestId,round:body.round};
 const actorTotalCap=cfg.maxActiveTasks;
 const outerReserve=COLLAB_ADMISSION_POLICY.outerChatReserve;
 const collabLimit=Math.max(1,actorTotalCap-outerReserve);
 const maxActive=collabBudget!==null?collabLimit:actorTotalCap;
 let admission;
 try{
  admission=await repo.beginChatRound({...roundKey,room:body.roomId,snapshot,prior:await digest(JSON.stringify(contexts)),usedTools,bytes:bodyBytes,reserved,quota,maxActive});
  if(admission?.decision==='OK')admittedTrace=body.taskId;
  if(admission?.decision!=='OK'){
   const code=admission?.decision==='QUOTA'?'DAILY_QUOTA_EXCEEDED':admission?.decision==='DUPLICATE'?'DUPLICATE_REQUEST':admission?.decision||'CHAT_STORAGE_UNAVAILABLE';
   const busy=code==='AI_TASK_BUSY'||code==='AI_REQUEST_BUSY';
   const diagnostic=busy?sanitizeCollabBudgetDiagnostic({
    stage:'ADMISSION',
    reason_code:code==='AI_REQUEST_BUSY'?'WORKER_BACKPRESSURE':'ACTOR_CONCURRENCY_LIMIT',
    resource_state:'WAITING_RESOURCE',
    retryable:true,
    retry_after_ms:COLLAB_ADMISSION_POLICY.queueBaseMs,
    provider_request_submitted:false,
    capacity:{actor_limit:actorTotalCap,collab_limit:collabLimit,outer_reserve:outerReserve},
    admission_schema_version:admission?.admissionVersion??1,
    active_rounds:admission?.activeRounds,ready_tasks:admission?.readyTasks,recovered_unknown:admission?.recoveredUnknown,
   }):code==='DAILY_QUOTA_EXCEEDED'?{stage:'QUOTA',provider_request_submitted:false,retryable:false}:null;
   const status=code==='ACCESS_DENIED'?403:code==='DAILY_QUOTA_EXCEEDED'||busy||code===PROFILE_ERRORS.budget?429:409;
   await audit('ERROR',code,status,diagnostic);
   return err(code,status,diagnostic);
  }
 }catch{return err('CHAT_STORAGE_UNAVAILABLE',503)}
 const authoritative=admission.snapshot;
 let settlementPromise=null,modelSubmitted=false;const modelRequestStarted=performance.now();
 const finish=async(outcome,settlement={})=>{
  if(settlementPromise)return settlementPromise;
  settlementPromise=(async()=>{
   const done=await repo.finishChatRound({...roundKey,outcome,...settlement});
   if(done&&onCollabRoundSettled&&modelSubmitted)await onCollabRoundSettled(outcome,settlement.usage??null);
   return done;
  })();
  return retainWorkerWork(options,settlementPromise);
 };
 const failRound=async(code,status,httpStatus=null,actual=null,diagnostic=null)=>{
  if(modelSubmitted&&actual===null)diagnostic={...(diagnostic??{}),retryable:false,provider_request_submitted:true,submission_state:'UNKNOWN'};
  try{await finish(actual===null?'UNKNOWN_OUTCOME':'FAILED',{actual})}catch{}
  await audit('ERROR',code,httpStatus);
  const receipt=useInlineNativeWeb&&modelSubmitted?{
   event_id:body.requestId,operation_id:body.requestId,task_id:body.taskId,actor_id:actor.id,session_id:null,
   timestamp_utc:new Date().toISOString(),provider:'openai',model,logical_count:null,search_count:null,
   provider_requests:null,count_source:'UNRECORDED',provider_search_count:null,provider_count_source:'UNRECORDED',
   status:request.signal.aborted?'CANCELLED':'ERROR',retry_count:0,duration_ms:Math.round(performance.now()-modelRequestStarted),error_code:code,
   input_tokens:null,output_tokens:null
  }:null;
  return err(code,status,receipt?{...(diagnostic??{}),network_search_usage:receipt}:diagnostic);
 };
 if(!Number.isFinite(admission.remainingMs)||admission.remainingMs<=0)return failRound(PROFILE_ERRORS.deadline,408,null,0);
 const modelSignal=AbortSignal.any([request.signal,AbortSignal.timeout(Math.min(limits.modelMs,Math.max(1,admission.remainingMs)))]);
 let response;
 // No generation HTTP request is allowed unless the Collab lease has
 // durably crossed the submission boundary. Fail closed if CAS is uncertain.
 if(onCollabModelSubmitted){
  try{request.signal.throwIfAborted();await onCollabModelSubmitted()}
  catch(e){return failRound(e?.code||'COLLAB_RECONCILIATION_REQUIRED',409,null,0,{stage:'MODEL_ADMISSION',retryable:false})}
 }
 // DB02 persists the irreversible submission boundary for inline rounds too.
 if(typeof repo.markInlineRoundSubmitted==='function'){
  try{request.signal.throwIfAborted();await retainWorkerWork(options,repo.markInlineRoundSubmitted(roundKey));request.signal.throwIfAborted();}
  catch{return failRound('CHAT_STORAGE_UNAVAILABLE',503,null,0,{stage:'MODEL_ADMISSION',retryable:false,provider_request_submitted:false})}
 }
 const requestedAt=new Date().toISOString();
 try{modelSubmitted=true;if(attachmentAudit)attachmentAudit.dispatched=true;response=await fetcher(upstream+'/responses',{method:'POST',headers:auth,body:wire,redirect:'manual',signal:modelSignal})}
 catch{return failRound(modelSignal.aborted?'MODEL_CONNECTION_TIMEOUT':'PROVIDER_UNAVAILABLE',502,null,null,{stage:'MODEL_REQUEST',retryable:true,hint:modelSignal.aborted?'Model request timed out.':'Could not reach model provider.'})}
 if(response.status>=300&&response.status<400)return failRound('MODEL_REDIRECT_BLOCKED',502,response.status,0,{stage:'MODEL_REQUEST',http_status:response.status,retryable:false,hint:'Upstream redirected /responses; redirect blocked.'});
 if(!response.ok){
  const providerError=await readSafeProviderError(response);
  let info=classifyProviderHttpError(response.status);
  if(hasAttachments&&(response.status===400||response.status===422)){
   // Do not claim an unsupported model from a generic bad request. Preserve
   // provider code and classify capability only when explicitly reported.
   const unsupported=/unsupported_(?:input|content|modality|file|image)|(?:input|content|modality|file|image)_not_supported|model_not_supported|unsupported_model/i.test(providerError||'');
   info={code:unsupported?'CHAT_MODEL_ATTACHMENT_UNSUPPORTED':'CHAT_MODEL_ATTACHMENT_REJECTED',status:422,retryable:false,hint:unsupported?'Selected model cannot consume this attachment modality. Choose a compatible Responses model.':'Provider rejected the attachment request; check model support, file format and input limits.'};
  }
  return failRound(info.code,info.status,response.status,response.status>=400&&response.status<500&&response.status!==408?0:null,{stage:'MODEL_REQUEST',http_status:response.status,...(providerError?{provider_error:providerError}:{}),retryable:info.retryable,hint:info.hint});
 }
 if(!response.body||!response.headers.get('content-type')?.includes('text/event-stream')){
  void response.body?.cancel().catch(()=>{});
  return failRound('MODEL_RESPONSE_INVALID',502,response.status,null,{stage:'MODEL_STREAM',http_status:response.status,retryable:false,hint:'Provider did not return text/event-stream.'});
 }
 const encoder=new TextEncoder();let terminal=null;
 // Audit/observations are retained when the Worker supports waitUntil, but
 // must never hold back a durably settled model result or change its outcome.
 const optionalWork=async fn=>{
  const pending=Promise.resolve().then(fn).catch(()=>{});
  if(typeof options.waitUntil==='function'){try{options.waitUntil(pending);return}catch{}}
  await pending;
 };
 const observedSearchIds=new Set(),searchStarted=performance.now();
 const recordSearchItem=item=>{if(item?.type==='web_search_call'&&typeof item.id==='string'&&item.id)observedSearchIds.add(item.id)};
 const inlineSearchReceipt=(status,errorCode=null)=>{
  if(!useInlineNativeWeb)return null;
  const items=terminal?.response?.output;
  let unidentified=0;
  if(Array.isArray(items))for(const item of items){
   if(item?.type==='web_search_call'&&!item.id)unidentified++;
   recordSearchItem(item);
  }
  const terminalCount=Array.isArray(items)?observedSearchIds.size+unidentified:null;
  const count=terminalCount===null?(observedSearchIds.size||null):Math.max(observedSearchIds.size,terminalCount);
  return {event_id:body.requestId,operation_id:body.requestId,task_id:body.taskId,actor_id:actor.id,session_id:null,
   timestamp_utc:new Date().toISOString(),provider:'openai',model,logical_count:null,
   search_count:count,provider_requests:null,count_source:terminalCount===null?'PARTIAL_PROVIDER_OUTPUT':'PROVIDER_OUTPUT_OBSERVED',
   provider_search_count:count,provider_count_source:terminalCount===null?'PARTIAL_PROVIDER_OUTPUT':'PROVIDER_OUTPUT_OBSERVED',
   status,retry_count:0,duration_ms:Math.round(performance.now()-searchStarted),error_code:errorCode,
   // The round's tokens already belong to the existing token ledger; cannot isolate search tokens.
   input_tokens:null,output_tokens:null};
 };
 const emit=(c,data)=>c.enqueue(encoder.encode('data: '+JSON.stringify(data)+'\n\n'));
 // Small text frames are coalesced across transport chunks. This bounds the
 // downstream serialization/enqueue rate without changing token content or
 // buffering complete responses. The first visible text is delayed <=20ms.
 const textParts=[];let textLength=0,streamController=null,textFlushed=false;
 const flushText=controller=>{if(textLength){emit(controller,{choices:[{delta:{content:textParts.join('')}}]});textParts.length=0;textLength=0;textFlushed=true;}};
 const decoder=createProviderSseDecoder({maxEventBytes:CHAT_POLICY.maxProviderEventBytes,maxStreamBytes:CHAT_POLICY.maxProviderStreamBytes,onEvent(event){
  if(terminal)throw Object.assign(Error('MODEL_STREAM_INVALID_EVENT'),{code:'MODEL_STREAM_INVALID_EVENT'});
  if((event.type==='response.output_text.delta'||event.type==='response.refusal.delta')&&typeof event.delta==='string'){
   for(let i=0;i<event.delta.length;i+=CHAT_POLICY.modelStreamBatchChars){
    const piece=event.delta.slice(i,i+CHAT_POLICY.modelStreamBatchChars);textParts.push(piece);textLength+=piece.length;
    if(textLength>=CHAT_POLICY.modelStreamBatchChars)flushText(streamController);
   }
  }else if(event.type==='response.completed'||event.type==='response.incomplete'||event.type==='response.failed')terminal=event;
  else if(event.type==='response.output_item.added'||event.type==='response.output_item.done')recordSearchItem(event.item);
  else if(event.type==='error')terminal={type:'response.failed',error:{code:safeToken(event.error?.code||event.code||event.error?.type||event.type)}};
 }});
 if(image)await optionalWork(()=>systemEvent(db,actor.id,'PDF_REVIEW_PROVIDER_INPUT','SUCCESS',{task:body.taskId,trace:admittedTrace,chainId:CHAT_POLICY.chainId,plugin:'chat-api',category:'HTTP',route:'/api/v1/chat',method:'POST',httpStatus:response.status,source:'backend/src/plugins/chat-api.mjs'}));
 let cancelled=false;
 const sendError=async(controller,code,outcome='FAILED',usage=null,actual=null,diagnostic=null)=>{
  try{await finish(outcome,{usage,actual})}catch{}
  if(!cancelled){
   const receipt=inlineSearchReceipt(modelSignal.aborted?'CANCELLED':'ERROR',code);
   if(receipt)emit(controller,{networkSearchUsage:receipt});
   emit(controller,{error:{code,...(diagnostic?{diagnostic}:{})}});
  }
  await optionalWork(()=>audit('ERROR',code,response.status));
 };
 const complete=async controller=>{
  const error=(...args)=>sendError(controller,...args);
  flushText(controller);
  const r=terminal.response,u=r?.usage;
  const validCount=n=>Number.isSafeInteger(n)&&n>=0?n:null;
  const usage={input_tokens:validCount(u?.input_tokens),output_tokens:validCount(u?.output_tokens),cached_tokens:validCount(u?.input_tokens_details?.cached_tokens),reasoning_tokens:validCount(u?.output_tokens_details?.reasoning_tokens),total_tokens:validCount(u?.total_tokens),response_bytes:decoder.received};
  const actual=usage.total_tokens===null?null:web?usage.total_tokens:0;
  const usageConsistent=usage.total_tokens!==null&&usage.input_tokens!==null&&usage.output_tokens!==null&&usage.total_tokens===usage.input_tokens+usage.output_tokens;
  let metering=null;
  if(usage.input_tokens!==null&&usage.output_tokens!==null){
   try{
    const rateTable=await getCachedRateTable(env,options,modelSignal,requestedAt);
    const rawMeter=meterUsageRecord({provider:'openai',modelId:r?.model||model,usage,requestedAt,rateTable});
    metering=serializeMetering(rawMeter);
    if(env?.CHAT_DB02_ENABLED==='1'&&typeof repo.recordBill==='function'&&uuid.test(body.requestId||'')){
     const billPayload={
      operationId:body.requestId,taskId:uuid.test(body.taskId||'')?body.taskId:null,roomId:typeof body.roomId==='string'?body.roomId.slice(0,128):null,
      provider:metering.provider,modelId:metering.modelId,rateRevision:metering.rateRevision,rateEffectiveAt:metering.rateEffectiveAt,
      pricingStatus:metering.pricingStatus,inputTokens:usage.input_tokens,outputTokens:usage.output_tokens,
      cachedTokens:usage.cached_tokens,cacheWriteTokens:null,reasoningTokens:usage.reasoning_tokens,totalTokens:usage.total_tokens,
      unpricedTokens:Number(metering.unpricedTotalTokens||0),
      inputCostUsd:metering.inputCostUsd,outputCostUsd:metering.outputCostUsd,cachedCostUsd:metering.cachedCostUsd,
      cacheWriteCostUsd:null,specialCostUsd:'0',totalCostUsd:metering.totalCostUsd,
      pricingBreakdown:{appliedRule:metering.appliedRule,cacheIncludedInInput:metering.cacheIncludedInInput},
      requestedAt,
     };
     await retainWorkerWork(options,repo.recordBill(actor.id,billPayload).catch(()=>null));
    }
   }catch{/* optional bill persistence must never fail a completed model response */}
   emit(controller,{model:r?.model||model,usage:{prompt_tokens:usage.input_tokens,completion_tokens:usage.output_tokens,prompt_tokens_details:{cached_tokens:usage.cached_tokens},completion_tokens_details:{reasoning_tokens:usage.reasoning_tokens},total_tokens:usage.total_tokens},...(metering?{metering}:{}),choices:[]});
  }
  // Classify explicit response.failed / SSE error events before checking usage completeness
  // so callers receive MODEL_PROVIDER_FAILED instead of opaque MODEL_USAGE_UNAVAILABLE.
  if(terminal.type==='response.failed'){
   const classified=classifyTerminalFailure({terminal,usage,budgetSource});
   const outcome=!web||usageConsistent?'FAILED':'UNKNOWN_OUTCOME';
   await error(classified.code,outcome,usageConsistent?usage:null,usageConsistent?actual:null,classified.diagnostic);return;
  }
  if((web||collabBudget!==null)&&!usageConsistent){
   await error('MODEL_USAGE_UNAVAILABLE','UNKNOWN_OUTCOME',null,null,{stage:'USAGE',retryable:false,hint:'Provider did not supply consistent exact usage totals.'});return;
  }
  if(web&&(actual>remaining||(quotaBound&&terminal.type==='response.incomplete'&&r?.incomplete_details?.reason==='max_output_tokens'))){
   await error('DAILY_QUOTA_EXCEEDED','FAILED',usage,actual,{stage:'QUOTA',source:'ACCOUNT',retryable:false,hint:'Daily token quota reached during generation.'});return;
  }
  if(usage.output_tokens!==null&&usage.output_tokens>payload.max_output_tokens){await error(PROFILE_ERRORS.budget,'FAILED',usage,actual,{stage:'BUDGET',source:budgetSource,retryable:false});return}
  if(collabBudget!==null&&usage.total_tokens>collabBudget){await error('COLLAB_BUDGET_EXCEEDED','FAILED',usage,actual);return}
  if(web&&actual>reserved){await error('MODEL_USAGE_MISMATCH','FAILED',usage,actual,{stage:'USAGE',retryable:false});return}
  if(terminal.type!=='response.completed'||r?.status!=='completed'){
   const classified=classifyTerminalFailure({terminal,usage,budgetSource});
   await error(classified.code,'FAILED',usage,actual,classified.diagnostic);return;
  }
  let items,calls;
  try{
   calls=(r.output||[]).filter(i=>i.type==='function_call');items=calls.length?responseItems(r.output):[];calls=items.filter(i=>i.type==='function_call');
   const previous=new Set(contexts.flat().filter(i=>i.type==='function_call').map(i=>i.call_id));
   if(calls.length>CHAT_POLICY.maxCallsPerResponse||new Set(calls.map(i=>i.call_id)).size!==calls.length||calls.some(i=>previous.has(i.call_id)))throw Error('INVALID_FUNCTION_CALL');
  }catch{await error('INVALID_RESPONSE_ITEMS','FAILED',usage,actual);return}
  // Do not dispatch a new tool action when this task cannot afford another
  // model round. Actual usage has already been received; settle it first.
  if(web&&calls.length&&remaining-actual<CHAT_POLICY.minOutputTokens){
   await error('DAILY_QUOTA_EXCEEDED','FAILED',usage,actual);return;
  }
  if(calls.length&&(!tools||calls.length>limits.tools-usedTools||calls.some(i=>!enabledTools.has(i.name)))){await error(tools?PROFILE_ERRORS.tools:'TOOLS_DISABLED','FAILED',usage,actual);return}
  // Revalidate the live session before releasing any model-directed operation.
  try{
   if(modelSignal.aborted||(await db.session(sessionHash))?.id!==actor.id){await error('AUTH_REQUIRED','FAILED',usage,actual);return}
   const next=calls.length?await digest(JSON.stringify([...contexts,items])):null;
   if(!await finish(calls.length?'READY':'COMPLETE',{calls:calls.length,next,usage,actual})){await error('UNKNOWN_OUTCOME','UNKNOWN_OUTCOME',usage,actual);return}
  }catch{await error('CHAT_STORAGE_UNAVAILABLE','UNKNOWN_OUTCOME',usage,actual);return}
  // Shared Web metering owns a DB02 permit until its bounded cleanup has
  // settled; preserve that release barrier before terminal publication.
  if(web)await finishProviderObservation(env,options,{serviceId:'openai.responses',ok:true,latencyMs:performance.now()-modelRequestStarted,catalogs:options.adminCatalogs,repository:repo});
  if(cancelled)return;
  const tool_calls=calls.map((i,index)=>({index,id:i.call_id,type:'function',function:{name:i.name,arguments:i.arguments}}));
  const receipt=inlineSearchReceipt('SUCCESS');if(receipt)emit(controller,{networkSearchUsage:receipt});
  const nativeWeb=normalizeOpenAiNativeOutput(r.output||[],{provider:'openai'});
  const hasNativeWeb=nativeWeb.web_search_calls>0||nativeWeb.citations.length>0||nativeWeb.sources.length>0;
  emit(controller,{model:r.model||model,choices:[{delta:tool_calls.length?{tool_calls}:{},finish_reason:tool_calls.length?'tool_calls':'stop'}],...(tool_calls.length?{providerItems:items}:{}),...(hasNativeWeb?{nativeWebSearch:{...nativeWeb,cost_estimate:null,billing_unit:'search_call'}}:{})});

  controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  // Do not wait for optional observation writes before publishing [DONE].
  await optionalWork(()=>audit('SUCCESS',null,response.status,admission.recoveredUnknown>0?{stage:'ADMISSION',admission_schema_version:admission.admissionVersion,recovered_unknown:admission.recoveredUnknown}:null));
 };
 // Read directly from upstream instead of making each byte chunk pass through
 // another TransformStream. At most one pending read survives a batch timeout.
 // Explicit terminal frames settle immediately, even if the provider does not
 // close its transport. Upstream cancellation/parse failures remain UNKNOWN.
 const output=response.body.getReader();let pendingRead=null,stopping=null;
 const stopUpstream=reason=>{modelSignal.removeEventListener('abort',onAbort);if(!stopping)stopping=output.cancel(reason).catch(()=>{});return stopping};
 const onAbort=()=>{void stopUpstream(modelSignal.reason)};
 modelSignal.addEventListener('abort',onAbort,{once:true});
 if(modelSignal.aborted)onAbort();
 const observedStream=new ReadableStream({
  start(controller){emit(controller,{snapshot:authoritative,requestOutputLimit:payload.max_output_tokens,budgetSource,modelOutputCap:cap,...(visionAvailable||image?{pdfVisionAvailable:visionAvailable,pdfVisionImageProvided:!!image}:{})})},
  async pull(controller){
   let timer=null,deadline=null;streamController=controller;textFlushed=false;
   try{
    while(!cancelled){
     modelSignal.throwIfAborted();
     if(!pendingRead)pendingRead=output.read();
     if(textLength&&!deadline)deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),CHAT_POLICY.modelStreamBatchMs)});
     const result=deadline?await Promise.race([pendingRead,deadline]):await pendingRead;
     if(cancelled)return;
     if(result===null){flushText(controller);return;}
     pendingRead=null;
     modelSignal.throwIfAborted();
     if(result.done){decoder.finish();if(!terminal)throw Object.assign(Error('STREAM_INTERRUPTED'),{code:'STREAM_INTERRUPTED'});}
     else decoder.push(result.value);
     if(terminal){void stopUpstream();await complete(controller);if(!cancelled)controller.close();return;}
     if(decoder.done)throw Object.assign(Error('STREAM_INTERRUPTED'),{code:'STREAM_INTERRUPTED'});
     if(textFlushed){flushText(controller);return;}
    }
   }catch(e){
    void stopUpstream();
    if(cancelled)return;
    flushText(controller);
    // Unexpected stream read failures and post-submission timeouts are
    // explicitly unknown; a client must reconcile rather than retry.
    const code=['AI_STREAM_LIMIT','MODEL_STREAM_INVALID_JSON','MODEL_STREAM_INVALID_EVENT','STREAM_INTERRUPTED'].includes(e?.code)?e.code:modelSignal.aborted?'MODEL_CONNECTION_TIMEOUT':'STREAM_INTERRUPTED';
    await sendError(controller,code,'UNKNOWN_OUTCOME',null,null,{stage:'SSE_STREAM',provider_request_submitted:true,retryable:false,hint:'Provider stream ended without a verified terminal outcome.'});
    if(!cancelled)controller.close();
   }finally{streamController=null;if(timer!==null)clearTimeout(timer);}
  },
  async cancel(reason){
   cancelled=true;const stop=stopUpstream(reason);
   try{await finish('UNKNOWN_OUTCOME',{usage:null,actual:null})}catch{}
   await stop;
  }
 });
 return new Response(observedStream,{headers:{...headers,'Content-Type':'text/event-stream; charset=utf-8'}});
}

