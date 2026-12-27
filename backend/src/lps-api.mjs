// Cloudflare Worker API routes for LPS V1/V1.1 (PR-08..10, PRD-32..39).
// Browser uses cookie session + Origin CSRF check on POST /api/v1/lps.
// Windows daemon uses outbound HTTPS Bearer device token on POST /api/v1/lps/device/*.
// Two-step pairing: CMD carries only single-use bootstrap_token; Runtime generates CSPRNG bind_token
// and registers in PENDING_BIND; user manually confirms Port + bind_token in Cluster UI.
import {LPS_POLICY} from './core/main-core.mjs';
import {resolveTrustedRelayPlan,relayCommandPlan} from './lps-command-authority.mjs';
import {validateLpsRootSpec} from '../../modules/lps/registry.mjs';
import {systemEvent} from './log-contract.mjs';
import {digest,sessionToken} from './google-oauth.mjs';
import {
 createDeviceDto,
 createExecutionSignature,
 isUuid,
 limitLpsOutput,
 negotiateProtocolVersion,
 redactSensitive,
 summarizeOutputHashes,
 validateDurationMinutes,
 validateLocalPort,
 validateRootId,
} from '../../modules/lps/contracts.mjs';

const MAX_BODY=1024*1024;
const HEX64_RE=/^[a-f0-9]{64}$/i;
const TERMINAL_STATES=new Set(['COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME']);
const enc=new TextEncoder(),dec=new TextDecoder();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const err=(code,status=400,reason)=>json({status:'ERROR',error:{code,...(reason?{reason}:{})}},status);
const ok=output=>json({status:'OK',output});
const cryptKeyCache=new Map();

function getLpsCryptKey(flowKey){
 const cacheKey=String(flowKey||'');
 let pending=cryptKeyCache.get(cacheKey);
 if(!pending){
  if(cryptKeyCache.size>=8)cryptKeyCache.delete(cryptKeyCache.keys().next().value);
  pending=crypto.subtle.digest('SHA-256',enc.encode('cluster-o2-lps-v1:'+cacheKey))
   .then(raw=>crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt','decrypt']))
   .catch(e=>{cryptKeyCache.delete(cacheKey);throw e;});
  cryptKeyCache.set(cacheKey,pending);
 }
 return pending;
}

async function readJson(request,max=MAX_BODY){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))throw Object.assign(Error('INVALID_CONTENT_TYPE'),{code:'INVALID_CONTENT_TYPE'});
 const reader=request.body?.getReader();
 if(!reader)throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});
 const decoder=new TextDecoder('utf-8',{fatal:true});
 const parts=[];let total=0;
 while(true){
  const {value,done}=await reader.read();
  if(done)break;
  total+=value.byteLength;
  if(total>max){await reader.cancel();throw Object.assign(Error('LPS_PAYLOAD_LIMIT'),{code:'LPS_PAYLOAD_LIMIT'});}
  try{parts.push(decoder.decode(value,{stream:true}));}catch{await reader.cancel();throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});}
 }
 try{parts.push(decoder.decode());}catch{throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});}
 let parsed;
 try{parsed=JSON.parse(parts.join(''));}catch{throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});
 return parsed;
}

function randomToken(prefix){
 const bytes=crypto.getRandomValues(new Uint8Array(24));
 let out='';
 for(const b of bytes)out+=b.toString(16).padStart(2,'0');
 return prefix+out;
}

async function crypt(env,actorId,taskId,kind,value,decrypt=false){
 const key=await getLpsCryptKey(env.O2_FLOW_KEY);
 const aad=enc.encode(`${actorId}:${taskId}:${kind}`);
 if(decrypt){
  const bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:aad},key,bytes.slice(12))));
 }
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,enc.encode(JSON.stringify(value))));
 const all=new Uint8Array(iv.length+data.length);all.set(iv);all.set(data,12);
 let str='';for(let i=0;i<all.length;i+=8192)str+=String.fromCharCode(...all.subarray(i,i+8192));
 return btoa(str);
}

function bearerToken(request){
 const m=(request.headers.get('Authorization')||'').match(/^Bearer\s+([A-Za-z0-9._~=-]{8,256})$/i);
 return m?m[1]:null;
}

function parseIsoTimestamp(value){
 if(typeof value!=='string'||!value.trim())return null;
 const ms=Date.parse(value);
 return Number.isFinite(ms)?new Date(ms).toISOString():null;
}

// The task ID is a public locator, scoped at every read. Binding it to the
// admission key lets PostgreSQL's existing primary key arbitrate lost ACK races.
async function admissionTaskId(actorId,deviceId,operationId){
 const hex=await digest(JSON.stringify(['cluster-o2:lps-admission:v1',actorId,deviceId.toLowerCase(),operationId]));
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

function admissionPlan(commandId,revision,nonIdempotent,payload){
 const {execution_kind,executable,argv,args,working_directory,timeout_sec,authority_generation=null,full_generation=null}=payload;
 return JSON.stringify([commandId,revision,nonIdempotent,execution_kind,executable,argv,args,working_directory,timeout_sec,authority_generation,...(full_generation?[full_generation]:[])],
  (_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
   ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
}

// The server-owned registry is authoritative. The environment allowlist is
// an optional deployment fallback ONLY when no owner record exists.
async function fullAuthorityFor(db,actorId,deviceId,generation){
 if(!isUuid(generation)||typeof db.lps.getFullAuthority!=='function')return false;
 const full=await db.lps.getFullAuthority(actorId);
 return full?.generation===generation&&full.device_ids.includes(deviceId);
}
async function trustedPlan(env,db,actorId,deviceId,commandId,input,{forApproval=false}={}){
 const entry=typeof db.lps.getCommandAuthority==='function'
  ?await db.lps.getCommandAuthority(actorId,deviceId,commandId):null;
 const fullGeneration=input.full_generation??null;
 if(fullGeneration&&(!entry||forApproval||!await fullAuthorityFor(db,actorId,deviceId,fullGeneration)))throw Object.assign(Error('LPS_PERMISSION_REQUIRED'),{code:'LPS_PERMISSION_REQUIRED'});
 if(!entry)return {canonical:relayCommandPlan(env,actorId,deviceId,commandId,input),generation:null};
 if(entry.permission==='DENY')throw Object.assign(Error('LPS_COMMAND_DENIED'),{code:'LPS_COMMAND_DENIED'});
 const spec=await crypt(env,actorId,deviceId+':'+commandId,'authority:'+entry.generation,entry.definition_cipher,true);
 const canonical=resolveTrustedRelayPlan({...validateLpsRootSpec(spec),revision:entry.revision,permission:entry.permission,nonIdempotent:spec.nonIdempotent},input,{allowQuery:true});
 if(entry.permission==='QUERY'&&!forApproval&&!fullGeneration){
  const approval=typeof db.lps.getCommandApproval==='function'&&await db.lps.getCommandApproval(actorId,deviceId,input.operation_id);
  const planHash=await digest(admissionPlan(commandId,entry.revision,canonical.non_idempotent,{...canonical,authority_generation:entry.generation}));
  if(!approval||approval.command_id!==commandId||approval.generation!==entry.generation||approval.plan_hash!==planHash)
   throw Object.assign(Error('LPS_PERMISSION_REQUIRED'),{code:'LPS_PERMISSION_REQUIRED'});
 }
 if(forApproval&&entry.permission!=='QUERY')throw Object.assign(Error('LPS_PERMISSION_REQUIRED'),{code:'LPS_PERMISSION_REQUIRED'});
 return {canonical,generation:entry.generation,fullGeneration};
}

async function formatClaimedTask(env,db,task){
 if(!task)return null;
 let payload;
 try{
  payload=await crypt(env,task.actor_id,task.task_id,'request',task.request_cipher,true);
  const authority=await trustedPlan(env,db,task.actor_id,task.device_id,task.command_id,{
   ...payload,command_revision:task.command_revision,non_idempotent:task.non_idempotent,operation_id:task.operation_id,
  });
  if((payload.authority_generation??null)!==authority.generation||(payload.full_generation??null)!==(authority.fullGeneration??null))throw Object.assign(Error('LPS_COMMAND_VERSION_MISMATCH'),{code:'LPS_COMMAND_VERSION_MISMATCH'});
 }catch(error){
  // A claimed task has not been handed to the daemon yet. Never release a
  // previously queued plan that no longer matches current deployment policy.
  const code=error?.code?.startsWith('LPS_')?error.code:'LPS_ADMISSION_UNCERTAIN';
  const rejected=await db.lps.updateTaskEvent({deviceId:task.device_id,taskId:task.task_id,state:'FAILED',errorCode:code});
  if(rejected)await auditSafe(db,task.actor_id,'LPS_TASK_AUTHORITY_REJECTED','ERROR',{task:task.task_id,error_code:code});
  return null;
 }
 return {
  task_id:task.task_id,
  operation_id:task.operation_id,
  command_id:task.command_id,
  command_revision:task.command_revision??1,
  execution_kind:payload.execution_kind||task.execution_kind||'executable',
  trace_id:task.trace_id||payload.trace_id||null,
  agent_id:task.agent_id||payload.agent_id||null,
  executable:payload.executable||null,
  argv:Array.isArray(payload.argv)?payload.argv:[],
  args:payload.args||{},
  working_directory:payload.working_directory||null,
  timeout_sec:Number.isInteger(payload.timeout_sec)?payload.timeout_sec:LPS_POLICY.defaultTaskTimeoutSec,
  non_idempotent:task.non_idempotent,
  expires_at:task.expires_at,
 };
}

function normalizeIso(value){
 if(!value)return null;
 const ms=Date.parse(value);
 return Number.isFinite(ms)?new Date(ms).toISOString():String(value);
}

function buildServerSignature(row,actorId,outputSummary=null){
 const summary=outputSummary||row.output_summary||null;
 return createExecutionSignature({
  signature_id:row.signature_id||undefined,
  task_id:row.task_id,
  operation_id:row.operation_id||row.task_id,
  trace_id:row.trace_id||null,
  session_id:row.session_id||'',
  device_id:row.device_id,
  actor_id:actorId||row.actor_id||'',
  agent_id:row.agent_id||null,
  command:row.command_id||'',
  command_revision:row.command_revision??1,
  working_directory:null,
  started_at:normalizeIso(row.started_at||row.created_at)||new Date().toISOString(),
  finished_at:normalizeIso(row.finished_at),
  status:row.state,
  exit_code:Number.isInteger(row.exit_code)?row.exit_code:null,
  error_code:row.error_code||null,
  stdout_sha256:summary?.stdout_sha256??null,
  stderr_sha256:summary?.stderr_sha256??null,
 });
}

async function formatTaskResponse(env,actorId,task){
 let result={stdout:'',stderr:'',exit_code:task.exit_code,duration_ms:task.duration_ms??null,signature:null,output_summary:task.output_summary||null};
 if(task.result_cipher){
  try{result=await crypt(env,actorId,task.task_id,'result',task.result_cipher,true);}catch{}
 }
 const outputSummary=task.output_summary||result.output_summary||null;
 const signature=(TERMINAL_STATES.has(task.state)&&task.signature_id)
  ?buildServerSignature(task,actorId,outputSummary)
  :(result.signature||null);
 return {
  task_id:task.task_id,
  device_id:task.device_id,
  operation_id:task.operation_id,
  trace_id:task.trace_id||signature?.trace_id||null,
  agent_id:task.agent_id||signature?.agent_id||null,
  command_id:task.command_id,
  command_revision:task.command_revision??1,
  execution_kind:task.execution_kind||'executable',
  state:task.state,
  session_id:task.session_id,
  signature_id:task.signature_id,
  signature_digest:task.signature_digest||signature?.digest||null,
  signature,
  output_summary:outputSummary,
  exit_code:result.exit_code??task.exit_code,
  duration_ms:Number.isFinite(task.duration_ms)?task.duration_ms:(Number.isFinite(result.duration_ms)?result.duration_ms:null),
  error_code:task.error_code,
  stdout:redactSensitive(result.stdout||''),
  stderr:redactSensitive(result.stderr||''),
  authoritative:true,
  started_at:task.started_at||null,
  created_at:task.created_at,
  expires_at:task.expires_at,
  finished_at:task.finished_at,
 };
}

async function auditSafe(db,actorId,eventType,status,extra={}){
 try{
  if(typeof db?.recordSystemEvent==='function'){
   await systemEvent(db,actorId,eventType,status,{category:'SECURITY',source:'backend/src/lps-api.mjs',...extra});
  }
 }catch{}
}

function classifyTerminalReplay(existing,incoming){
 if(!TERMINAL_STATES.has(incoming.state))return {kind:'closed'};
 const sameId=!incoming.terminalEventId||!existing.terminal_event_id||incoming.terminalEventId===existing.terminal_event_id;
 const previous=existing.output_summary;
 const sameOutput=!previous||(previous.stdout_sha256===incoming.outputSummary?.stdout_sha256&&previous.stderr_sha256===incoming.outputSummary?.stderr_sha256);
 if(sameId&&sameOutput&&
  existing.state===incoming.state&&
  (existing.exit_code??null)===(incoming.exitCode??null)&&
  (existing.error_code||null)===(incoming.errorCode||null)&&
  (existing.session_id||null)===(incoming.sessionId||null)
 ){
  return {kind:'dedup'};
 }
 return {kind:'conflict'};
}

export async function lpsRoute(request,env,db){
 if(request.method!=='POST')return err('METHOD_NOT_ALLOWED',405);
 if(!db?.lps)return err('LPS_UNAVAILABLE',503);
 const url=new URL(request.url);
 const path=url.pathname;

 // Outbound daemon routes (Windows runtime -> Cloudflare Worker; never Worker -> localhost).
 if(path.startsWith('/api/v1/lps/device/')){
  let input;
  try{input=await readJson(request);}catch(e){return err(e.code||'INVALID_JSON',400);}
  try{
   if(path==='/api/v1/lps/device/register'){
    const rawBootstrap=String(input.bootstrap_token||input.pairing_token||'').trim();
    if(!rawBootstrap||rawBootstrap.length<16)return err('LPS_INVALID_TOKEN',401);
    const pairingId=input.pairing_id?String(input.pairing_id).trim():null;
    if(pairingId&&!isUuid(pairingId))return err('LPS_PAIRING_INVALID',400);
    let bindTokenDigest=null;
    if(typeof input.bind_token_digest==='string'&&HEX64_RE.test(input.bind_token_digest.trim())){
     bindTokenDigest=input.bind_token_digest.trim().toLowerCase();
    }else if(typeof input.bind_token==='string'&&input.bind_token.trim().length>=16){
     bindTokenDigest=await digest(input.bind_token.trim());
    }else{
     return err('LPS_BIND_TOKEN_REQUIRED',400);
    }
    const localPort=validateLocalPort(input.local_port??LPS_POLICY.defaultLocalPort);
    const tokenDigest=await digest(rawBootstrap);
    const pairing=await db.lps.consumePairing({tokenDigest,pairingId,actorId:null});
    if(!pairing)return err('LPS_PAIRING_INVALID',401);
    const existingDevices=await db.lps.listDevices(pairing.actor_id);
    if(existingDevices.filter(d=>!d.revoked_at).length>=LPS_POLICY.maxDevicesPerActor){
     return err('LPS_DEVICE_LIMIT_EXCEEDED',409);
    }
    const duration=validateDurationMinutes(pairing.duration_minutes||input.duration_minutes||LPS_POLICY.defaultDurationMinutes);
    const protocolVersion=negotiateProtocolVersion(input.protocol_version||LPS_POLICY.protocolVersion);
    const maxSessions=Math.max(1,Math.min(LPS_POLICY.maxConcurrentSessionsPerDevice,Number.isInteger(input.max_sessions)?input.max_sessions:LPS_POLICY.maxConcurrentSessionsPerDevice));
    const capabilities=Array.isArray(input.capabilities)?input.capabilities.filter(c=>typeof c==='string').slice(0,16):['powershell'];
    const deviceId=crypto.randomUUID();
    const deviceToken=randomToken('lps_dev_');
    const authDigest=await digest(deviceToken);
    const now=Date.now();
    const startedAt=new Date(now).toISOString();
    const expiresAt=new Date(now+duration*60000).toISOString();
    const bindExpiresAt=new Date(Math.min(now+duration*60000,now+LPS_POLICY.bindTokenTtlSec*1000)).toISOString();
    const device=await db.lps.createDevice({
     id:deviceId,actorId:pairing.actor_id,pairingId:pairing.id,bindTokenDigest,bindExpiresAt,
     name:String(input.name||pairing.name||'Windows Device').slice(0,120),
     authDigest,protocolVersion,localPort,maxSessions,capabilities,startedAt,expiresAt,
    });
    await auditSafe(db,pairing.actor_id,'LPS_DEVICE_PENDING_BIND','SUCCESS',{task:deviceId});
    return ok({
     device_id:device.device_id,
     device_token:deviceToken,
     status:'PENDING_BIND',
     local_port:device.local_port,
     expires_at:device.expires_at,
     bind_expires_at:device.bind_expires_at,
     protocol_version:device.protocol_version,
     max_sessions:device.max_sessions,
    });
   }

   const token=bearerToken(request);
   if(!token)return err('AUTH_REQUIRED',401);
   const device=await db.lps.findDeviceByToken(await digest(token));
   if(!device)return err('AUTH_REQUIRED',401);
   if(device.revoked_at||device.status==='UNBOUND')return err('LPS_DEVICE_REVOKED',403);

   if(path==='/api/v1/lps/device/heartbeat'){
    const activeSessions=Number.isInteger(input.active_sessions)&&input.active_sessions>=0?input.active_sessions:0;
    const activeTaskIds=Array.isArray(input.active_task_ids)?input.active_task_ids.filter(isUuid).slice(0,32):[];
    const includeTask=Boolean(input.include_task);
    const updated=await db.lps.heartbeat({deviceId:device.device_id,activeSessions,activeTaskIds,includeTask});
    if(updated&&includeTask){
     updated.task=updated.task?await formatClaimedTask(env,db,updated.task):null;
    }
    return ok(updated);
   }
   if(path==='/api/v1/lps/device/poll'){
    if(device.status==='PENDING_BIND'||device.status==='STOPPED')return ok(null);
    if(Date.parse(device.expires_at)<=Date.now())return err('LPS_DEVICE_EXPIRED',403);
    if(!device.bound_at)return ok(null);
    const task=await db.lps.pollTaskForDevice(device.device_id);
    if(!task)return ok(null);
    return ok(await formatClaimedTask(env,db,task));
   }
   if(path==='/api/v1/lps/device/event'){
    if(!isUuid(input.task_id))return err('INVALID_TASK',400);
    const allowedStates=['RUNNING','STREAMING','COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'];
    let state=allowedStates.includes(input.status)?input.status:'FAILED';
    const exitCode=Number.isInteger(input.exit_code)?input.exit_code:null;
    let errorCode=typeof input.error_code==='string'&&input.error_code.trim()?input.error_code.trim().slice(0,64):null;
    // Never allow non-zero exit code to be reported as COMPLETED.
    if(exitCode!==null&&exitCode!==0&&state==='COMPLETED'){
     state='FAILED';
     errorCode=errorCode||'LPS_NONZERO_EXIT';
    }
    const sessionId=input.session_id?String(input.session_id).slice(0,96):null;
    const terminalEventId=typeof input.terminal_event_id==='string'&&input.terminal_event_id.trim()?input.terminal_event_id.trim().slice(0,128):null;
    const startedAt=parseIsoTimestamp(input.started_at);
    const durationMs=Number.isFinite(input.duration_ms)&&input.duration_ms>=0?Math.round(input.duration_ms):null;
    const out=limitLpsOutput(redactSensitive(String(input.stdout||'')));
    const errorOut=limitLpsOutput(redactSensitive(String(input.stderr||'')));
    const stdout=out.text,stderr=errorOut.text;
    const isTerminal=TERMINAL_STATES.has(state);
    const outputSummary=isTerminal?summarizeOutputHashes(stdout,stderr,{truncated:input.output_truncated===true||out.truncated||errorOut.truncated}):null;
    const sigId=isTerminal
     ?(typeof input.signature_id==='string'&&input.signature_id.trim()?input.signature_id.trim().slice(0,96):'lps_sig_'+crypto.randomUUID().replaceAll('-',''))
     :(typeof input.signature_id==='string'&&input.signature_id.trim()?input.signature_id.trim().slice(0,96):null);
    const resultCipher=await crypt(env,device.actor_id,input.task_id,'result',{
     stdout,
     stderr,
     exit_code:exitCode,
     duration_ms:durationMs,
     ...(outputSummary?{output_summary:outputSummary}:{}),
    });
    const updated=await db.lps.updateTaskEvent({
     deviceId:device.device_id,
     taskId:input.task_id,
     state,
     sessionId,
     signatureId:sigId,
     signatureDigest:null,
     terminalEventId:isTerminal?terminalEventId:null,
     startedAt,
     durationMs,
     outputSummary,
     exitCode,
     errorCode,
     resultCipher,
    });
    if(!updated){
     if(typeof db.lps.getTaskForDevice==='function'){
      const existing=await db.lps.getTaskForDevice(device.device_id,input.task_id);
      if(!existing)return err('TASK_NOT_FOUND',404);
      if(TERMINAL_STATES.has(existing.state)){
       const replay=classifyTerminalReplay(existing,{state,exitCode,errorCode,sessionId,terminalEventId,outputSummary});
       if(replay.kind==='dedup'){
        const sig=existing.signature_id?buildServerSignature(existing,device.actor_id,existing.output_summary||null):null;
        return ok({
         task_id:existing.task_id,
         device_id:existing.device_id,
         operation_id:existing.operation_id,
         command_id:existing.command_id,
         command_revision:existing.command_revision??1,
         state:existing.state,
         session_id:existing.session_id,
         signature_id:existing.signature_id,
         signature_digest:sig?.digest||existing.signature_digest||null,
         signature:sig,
         terminal_event_id:existing.terminal_event_id||null,
         output_summary:existing.output_summary||null,
         exit_code:existing.exit_code,
         error_code:existing.error_code,
         started_at:existing.started_at||null,
         duration_ms:existing.duration_ms??null,
         finished_at:existing.finished_at,
         deduplicated:true,
        });
       }
       if(replay.kind==='conflict'){
        await auditSafe(db,device.actor_id,'LPS_TERMINAL_CONFLICT','ERROR',{task:input.task_id,error_code:'LPS_TERMINAL_CONFLICT'});
        return err('LPS_TERMINAL_CONFLICT',409,'Conflicting terminal event for finalized task');
       }
      }
     }
     return err('TASK_CLOSED',409);
    }
    const signature=isTerminal?buildServerSignature(updated,device.actor_id,outputSummary):null;
    await auditSafe(db,device.actor_id,'LPS_TASK_EVENT',state==='COMPLETED'?'SUCCESS':'ERROR',{task:input.task_id,trace_id:updated.trace_id||null});
    return ok({...updated,...(signature?{signature,signature_digest:signature.digest}:{}),deduplicated:false});
   }
   return err('ROUTE_NOT_FOUND',404);
  }catch(e){
   return err(e?.code||'LPS_UNAVAILABLE',e?.code?.startsWith('LPS_')?400:503);
  }
 }

 // Browser routes: require authenticated session cookie + same-origin CSRF check.
 if(path!=='/api/v1/lps')return err('ROUTE_NOT_FOUND',404);
 if(request.headers.get('Origin')!==url.origin)return err('ACCESS_DENIED',403);
 const sessionTok=sessionToken(request);
 if(!sessionTok)return err('AUTH_REQUIRED',401);
 const account=await db.session(await digest(sessionTok));
 if(!account)return err('AUTH_REQUIRED',401);
 let input;
 try{input=await readJson(request);}catch(e){return err(e.code||'INVALID_JSON',400);}

 try{
  const op=input.op;
  if(op==='device.list'){
   const rows=await db.lps.listDevices(account.id);
   return ok(rows.map(r=>createDeviceDto(r,Date.now())));
  }
  if(op==='pairing.issue'){
   const duration=validateDurationMinutes(input.duration_minutes??LPS_POLICY.defaultDurationMinutes);
   const localPort=validateLocalPort(input.local_port??LPS_POLICY.defaultLocalPort);
   const name=String(input.name||'Windows Device').trim().slice(0,120)||'Windows Device';
   const id=crypto.randomUUID();
   const bootstrapToken=randomToken('lps_boot_');
   const expiresAt=new Date(Date.now()+LPS_POLICY.pairingTokenTtlSec*1000).toISOString();
   await db.lps.issuePairing({id,actorId:account.id,tokenDigest:await digest(bootstrapToken),name,localPort,durationMinutes:duration,expiresAt});
   await auditSafe(db,account.id,'LPS_PAIRING_ISSUED','SUCCESS',{task:id});
   return ok({pairing_id:id,bootstrap_token:bootstrapToken,duration_minutes:duration,local_port:localPort,name,expires_at:expiresAt});
  }
  if(op==='pairing.complete'){
   const rawToken=String(input.pairing_token||'').trim();
   if(!rawToken||rawToken.length<16)return err('LPS_PAIRING_INVALID',400);
   const pairingId=input.pairing_id?String(input.pairing_id).trim():null;
   if(pairingId&&!isUuid(pairingId))return err('LPS_PAIRING_INVALID',400);
   const localPort=validateLocalPort(input.local_port??LPS_POLICY.defaultLocalPort);
   const name=input.name?String(input.name).trim().slice(0,120):null;
   const bindTokenDigest=await digest(rawToken);
   const res=await db.lps.confirmDeviceBind({actorId:account.id,pairingId,bindTokenDigest,localPort,name});
   if(!res.ok){
    const statusMap={
     LPS_PAIRING_ALREADY_USED:409,
     LPS_PAIRING_EXPIRED:410,
     LPS_PORT_MISMATCH:400,
     LPS_DEVICE_REVOKED:403,
     LPS_PAIRING_INVALID:401,
    };
    await auditSafe(db,account.id,'LPS_PAIRING_REJECTED','ERROR',{error_code:res.error});
    return err(res.error,statusMap[res.error]||401);
   }
   await auditSafe(db,account.id,'LPS_DEVICE_PAIRED','SUCCESS',{task:res.device.device_id});
   return ok(createDeviceDto(res.device,Date.now()));
  }
  if(op==='device.stop'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   const updated=await db.lps.stopDevice(account.id,input.device_id);
   if(!updated)return err('LPS_DEVICE_NOT_FOUND',404);
   await auditSafe(db,account.id,'LPS_DEVICE_STOPPED','SUCCESS',{task:input.device_id});
   return ok(createDeviceDto(updated,Date.now()));
  }
  if(op==='device.reconnect'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   const duration=validateDurationMinutes(input.duration_minutes??LPS_POLICY.defaultDurationMinutes);
   const now=Date.now();
   const updated=await db.lps.reconnectDevice(account.id,input.device_id,new Date(now).toISOString(),new Date(now+duration*60000).toISOString());
   if(!updated)return err('LPS_DEVICE_NOT_FOUND',404);
   await auditSafe(db,account.id,'LPS_DEVICE_RECONNECTED','SUCCESS',{task:input.device_id});
   return ok(createDeviceDto(updated,now));
  }
  if(op==='device.unbind'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   const updated=await db.lps.unbindDevice(account.id,input.device_id);
   if(!updated)return err('LPS_DEVICE_NOT_FOUND',404);
   await auditSafe(db,account.id,'LPS_DEVICE_UNBOUND','SUCCESS',{task:input.device_id});
   return ok({device_id:updated.device_id,status:'UNBOUND',revoked:true});
  }
  // Only authenticated owner browser sessions reach these management
  // operations; they are not exposed via MCP, Agent CLI, or device bearer APIs.
  if(op==='full.status'||op==='full.set'){
   if(typeof db.lps.getFullAuthority!=='function'||typeof db.lps.setFullAuthority!=='function')return err('LPS_AUTHORITY_UNAVAILABLE',503);
   if(op==='full.status')return ok(await db.lps.getFullAuthority(account.id)||{generation:null,device_ids:[]});
   if(input.expected_generation!==null&&!isUuid(input.expected_generation)||!Array.isArray(input.device_ids)||input.device_ids.length>LPS_POLICY.maxDevicesPerActor||!input.device_ids.every(isUuid)||new Set(input.device_ids).size!==input.device_ids.length)return err('LPS_INVALID_ARGUMENTS',400);
   const saved=await db.lps.setFullAuthority({actorId:account.id,generation:crypto.randomUUID(),expectedGeneration:input.expected_generation,deviceIds:input.device_ids});
   if(!saved)return err('LPS_COMMAND_VERSION_MISMATCH',409);
   await auditSafe(db,account.id,'LPS_FULL_AUTHORITY_UPDATED','SUCCESS',{enabled:!!saved.device_ids.length,device_count:saved.device_ids.length});
   return ok(saved);
  }
  if(op==='authority.lookup'||op==='authority.catalog'){
   if(typeof db.lps.listCommandAuthorities!=='function')return err('LPS_AUTHORITY_UNAVAILABLE',503);
   const lookup=op==='authority.lookup',commandId=lookup?validateRootId(input.command_id):null;
   const limit=lookup?LPS_POLICY.maxDevicesPerActor:LPS_POLICY.maxDevicesPerActor*LPS_POLICY.maxCommandsPerActor;
   const rows=await db.lps.listCommandAuthorities(account.id,{commandId,limit,includeDefinition:lookup});
   const entries=[];
   for(const record of rows){
    const {device_id,command_id,generation,revision,permission}=record;
    const meta={device_id,command_id,generation,revision,permission};
    // Revoked records have a deliberately mismatched encryption generation;
    // return only metadata and never decrypt their old executable definition.
    if(lookup&&permission!=='DENY'){
     const spec=await crypt(env,account.id,device_id+':'+command_id,'authority:'+generation,record.definition_cipher,true);
     const definition=validateLpsRootSpec(spec);
     if(definition.id!==command_id)return err('LPS_AUTHORITY_CONFIGURATION',503);
     entries.push({...meta,definition});
    }else entries.push(meta);
   }
   return ok({entries,legacy_configured:env.LPS_RELAY_COMMANDS_JSON!==undefined,full_authority:lookup&&typeof db.lps.getFullAuthority==='function'?await db.lps.getFullAuthority(account.id):null});
  }
  if(op==='authority.get'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   if(typeof db.lps.getCommandAuthority!=='function')return err('LPS_AUTHORITY_UNAVAILABLE',503);
   const device=await db.lps.findDevice(account.id,input.device_id);
   if(!device||device.revoked_at||!device.bound_at)return err('LPS_DEVICE_NOT_FOUND',404);
   const commandId=validateRootId(input.command_id);
   const record=await db.lps.getCommandAuthority(account.id,input.device_id,commandId);
   return ok(record?{generation:record.generation,revision:record.revision,permission:record.permission}:null);
  }
  if(op==='authority.save'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   if(typeof db.lps.saveCommandAuthority!=='function'||!env.O2_FLOW_KEY)return err('LPS_AUTHORITY_UNAVAILABLE',503);
   if(input.expected_generation!==null&&!isUuid(input.expected_generation))return err('LPS_INVALID_ARGUMENTS',400);
   if(!['AUTO','QUERY','DENY'].includes(input.permission)||!Number.isSafeInteger(input.command_revision)||input.command_revision<1||input.command_revision>2147483647||typeof input.non_idempotent!=='boolean')return err('LPS_INVALID_ARGUMENTS',400);
   if(input.full_generation&&(input.permission!=='QUERY'||!await fullAuthorityFor(db,account.id,input.device_id,input.full_generation)))return err('LPS_PERMISSION_REQUIRED',403);
   const definition=validateLpsRootSpec(input.definition);
   if(!definition.executable)return err('LPS_COMMAND_NOT_EXECUTABLE',400);
   const generation=crypto.randomUUID();
   const cipher=await crypt(env,account.id,input.device_id+':'+definition.id,'authority:'+generation,{...definition,nonIdempotent:input.non_idempotent});
   const saved=await db.lps.saveCommandAuthority({actorId:account.id,deviceId:input.device_id,commandId:definition.id,generation,expectedGeneration:input.expected_generation,revision:input.command_revision,permission:input.permission,cipher,maxCommands:LPS_POLICY.maxCommandsPerActor});
   if(!saved)return err('LPS_COMMAND_VERSION_MISMATCH',409);
   await auditSafe(db,account.id,'LPS_COMMAND_AUTHORITY_UPDATED','SUCCESS',{task:definition.id});
   return ok(saved);
  }
  if(op==='authority.revoke'){
   if(!Array.isArray(input.command_ids)||!input.command_ids.length||input.command_ids.length>LPS_POLICY.maxCommandsPerActor)return err('LPS_INVALID_ARGUMENTS',400);
   if(typeof db.lps.revokeCommandAuthorities!=='function')return err('LPS_AUTHORITY_UNAVAILABLE',503);
   const ids=[...new Set(input.command_ids.map(validateRootId))];
   const rows=await db.lps.revokeCommandAuthorities(account.id,ids);
   await auditSafe(db,account.id,'LPS_COMMAND_AUTHORITY_REVOKED','SUCCESS',{});
   return ok({revoked:rows.length});
  }
  if(op==='authority.approve'){
   if(!isUuid(input.device_id)||typeof input.operation_id!=='string'||!input.operation_id.trim()||input.operation_id!==input.operation_id.trim()||input.operation_id.length>96)return err('LPS_INVALID_ARGUMENTS',400);
   if(typeof db.lps.approveCommandOperation!=='function')return err('LPS_AUTHORITY_UNAVAILABLE',503);
   const commandId=validateRootId(input.command_id);
   const {canonical,generation}=await trustedPlan(env,db,account.id,input.device_id,commandId,input,{forApproval:true});
   if(!generation)return err('LPS_PERMISSION_REQUIRED',409);
   const planHash=await digest(admissionPlan(commandId,canonical.command_revision,canonical.non_idempotent,{...canonical,authority_generation:generation}));
   const saved=await db.lps.approveCommandOperation({actorId:account.id,deviceId:input.device_id,operationId:input.operation_id,commandId,generation,planHash,timeoutSec:canonical.timeout_sec});
   if(!saved){
    const old=await db.lps.getCommandApproval(account.id,input.device_id,input.operation_id);
    if(!old||old.command_id!==commandId||old.generation!==generation||old.plan_hash!==planHash)return err('LPS_OPERATION_CONFLICT',409);
   }
   return ok({approved:true,operation_id:input.operation_id});
  }
  if(op==='task.enqueue'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   const cmdId=validateRootId(input.command_id);
   const operationId=input.operation_id==null?crypto.randomUUID():input.operation_id;
   if(typeof operationId!=='string'||!operationId.trim()||operationId!==operationId.trim()||operationId.length>96)return err('LPS_INVALID_ARGUMENTS',400);
   let canonical,generation,fullGeneration;
   try{({canonical,generation,fullGeneration}=await trustedPlan(env,db,account.id,input.device_id,cmdId,{...input,operation_id:operationId}));}
   catch(error){
    const statuses={LPS_AUTHORITY_CONFIGURATION:503,LPS_AUTHORITY_UNCONFIGURED:409,LPS_COMMAND_DENIED:403,LPS_PERMISSION_REQUIRED:409,LPS_COMMAND_VERSION_MISMATCH:409,LPS_PLAN_MISMATCH:409};
    return err(error.code||'LPS_INVALID_ARGUMENTS',statuses[error.code]||400);
   }
   const {command_revision:commandRevision,execution_kind:executionKind,executable,argv,args,
     working_directory:workingDirectory,timeout_sec:timeoutSec,non_idempotent:nonIdempotent}=canonical;
   const traceId=typeof input.trace_id==='string'&&input.trace_id.trim()?input.trace_id.trim().slice(0,128):null;
   const agentId=typeof input.agent_id==='string'&&input.agent_id.trim()?input.agent_id.trim().slice(0,128):null;
   const taskId=await admissionTaskId(account.id,input.device_id,operationId);
   const plan={executable,argv,args,working_directory:workingDirectory,timeout_sec:timeoutSec,execution_kind:executionKind,trace_id:traceId,agent_id:agentId,authority_generation:generation,...(fullGeneration?{full_generation:fullGeneration}:{})};
   const requestCipher=await crypt(env,account.id,taskId,'request',plan);
   if(typeof db.lps.enqueueTaskChecked==='function'){
    const res=await db.lps.enqueueTaskChecked({
     id:taskId,actorId:account.id,deviceId:input.device_id,operationId,
     commandId:cmdId,commandRevision,requestCipher,nonIdempotent,
     timeoutSec,traceId,agentId,executionKind,
    });
    if(res.error){
     const statusMap={
      LPS_DEVICE_NOT_FOUND:404,
      LPS_DEVICE_REVOKED:403,
      LPS_DEVICE_NOT_BOUND:409,
      LPS_DEVICE_EXPIRED:409,
      LPS_DEVICE_OFFLINE:409,
      LPS_DEVICE_CAPACITY_EXCEEDED:429,
      LPS_ADMISSION_UNCERTAIN:503,
     };
     return err(res.error,statusMap[res.error]||400);
    }
    const {replay_cipher,...receipt}=res.task;
    if(res.replayed){
     let original;
     try{original=await crypt(env,account.id,receipt.task_id,'request',replay_cipher,true);}
     catch{return err('LPS_ADMISSION_UNCERTAIN',503);}
     if(admissionPlan(cmdId,commandRevision,nonIdempotent,plan)!==
        admissionPlan(receipt.command_id,receipt.command_revision,receipt.non_idempotent,original))
      return err('LPS_OPERATION_CONFLICT',409);
    }
    return ok({...receipt,...(res.replayed?{replayed:true}:{})});
   }
   return err('LPS_AUTHORITY_UNAVAILABLE',503);
  }
  if(op==='task.poll'){
   if(!isUuid(input.task_id))return err('INVALID_TASK',400);
   const task=await db.lps.getTask(account.id,input.task_id);
   if(!task)return err('TASK_NOT_FOUND',404);
   return ok(await formatTaskResponse(env,account.id,task));
  }
  if(op==='task.by_operation'){
   const operationId=typeof input.operation_id==='string'?input.operation_id.trim().slice(0,96):'';
   if(!operationId)return err('LPS_INVALID_ARGUMENTS',400,'operation_id is required');
   const deviceId=input.device_id?String(input.device_id).trim():null;
   if(deviceId&&!isUuid(deviceId))return err('LPS_DEVICE_NOT_FOUND',400);
   if(typeof db.lps.getTaskByOperation!=='function')return err('LPS_UNAVAILABLE',503);
   const task=await db.lps.getTaskByOperation(account.id,deviceId,operationId);
   if(!task)return err('TASK_NOT_FOUND',404);
   return ok(await formatTaskResponse(env,account.id,task));
  }
  if(op==='task.cancel'){
   if(!isUuid(input.task_id))return err('INVALID_TASK',400);
   const task=await db.lps.cancelTask(account.id,input.task_id);
   if(!task)return err('TASK_CLOSED',409);
   return ok(task);
  }
  if(op==='task.list'){
   return ok(await db.lps.listTasks(account.id,100));
  }
  return err('INVALID_OPERATION',400);
 }catch(e){
  const code=typeof e?.code==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(e.code)?e.code:'LPS_UNAVAILABLE';
  return err(code,code.startsWith('LPS_')?400:503,e?.reason);
 }
}
