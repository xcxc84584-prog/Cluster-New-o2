// Cloudflare Worker API routes for LPS V1/V1.1 (PR-08..10, PRD-32..39).
// Browser uses cookie session + Origin CSRF check on POST /api/v1/lps.
// Windows daemon uses outbound HTTPS Bearer device token on POST /api/v1/lps/device/*.
// Two-step pairing: CMD carries only single-use bootstrap_token; Runtime generates CSPRNG bind_token
// and registers in PENDING_BIND; user manually confirms Port + bind_token in Cluster UI.
import {LPS_POLICY} from './core/main-core.mjs';
import {systemEvent} from './log-contract.mjs';
import {digest,sessionToken} from './google-oauth.mjs';
import {
 createDeviceDto,
 isUuid,
 negotiateProtocolVersion,
 redactSensitive,
 validateDurationMinutes,
 validateLocalPort,
 validateRootId,
} from '../../modules/lps/contracts.mjs';
import {parseLpsExecutionArgs,validateExecutable,validateWorkingDirectory} from '../../modules/lps/registry.mjs';

const MAX_BODY=1024*1024;
const HEX64_RE=/^[a-f0-9]{64}$/i;
const enc=new TextEncoder(),dec=new TextDecoder();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const err=(code,status=400,reason)=>json({status:'ERROR',error:{code,...(reason?{reason}:{})}},status);
const ok=output=>json({status:'OK',output});

async function readJson(request,max=MAX_BODY){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))throw Object.assign(Error('INVALID_CONTENT_TYPE'),{code:'INVALID_CONTENT_TYPE'});
 const reader=request.body?.getReader();
 if(!reader)throw Object.assign(Error('INVALID_JSON'),{code:'INVALID_JSON'});
 const parts=[];let total=0;
 while(true){
  const {value,done}=await reader.read();
  if(done)break;
  total+=value.byteLength;
  if(total>max){await reader.cancel();throw Object.assign(Error('LPS_PAYLOAD_LIMIT'),{code:'LPS_PAYLOAD_LIMIT'});}
  parts.push(dec.decode(value,{stream:true}));
 }
 parts.push(dec.decode());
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
 const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',enc.encode('cluster-o2-lps-v1:'+env.O2_FLOW_KEY)),{name:'AES-GCM'},false,['encrypt','decrypt']);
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

function validateArgv(raw){
 if(raw===undefined||raw===null)return [];
 if(!Array.isArray(raw)||raw.length>64)throw Object.assign(Error('LPS_INVALID_ARGUMENTS'),{code:'LPS_INVALID_ARGUMENTS',reason:'argv must be an array of at most 64 strings'});
 return raw.map(item=>{
  if(typeof item!=='string'||item.length>4096||item.includes('\0'))throw Object.assign(Error('LPS_INVALID_ARGUMENTS'),{code:'LPS_INVALID_ARGUMENTS',reason:'Invalid argv entry'});
  return item;
 });
}

async function auditSafe(db,actorId,eventType,status,extra={}){
 try{
  if(typeof db?.recordSystemEvent==='function'){
   await systemEvent(db,actorId,eventType,status,{category:'SECURITY',source:'backend/src/lps-api.mjs',...extra});
  }
 }catch{}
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
    const updated=await db.lps.heartbeat({deviceId:device.device_id,activeSessions,activeTaskIds});
    return ok(updated);
   }
   if(path==='/api/v1/lps/device/poll'){
    if(device.status==='PENDING_BIND'||device.status==='STOPPED')return ok(null);
    if(Date.parse(device.expires_at)<=Date.now())return err('LPS_DEVICE_EXPIRED',403);
    if(!device.bound_at)return ok(null);
    const task=await db.lps.pollTaskForDevice(device.device_id);
    if(!task)return ok(null);
    const payload=await crypt(env,task.actor_id,task.task_id,'request',task.request_cipher,true);
    return ok({
     task_id:task.task_id,
     operation_id:task.operation_id,
     command_id:task.command_id,
     command_revision:task.command_revision??1,
     executable:payload.executable||null,
     argv:Array.isArray(payload.argv)?payload.argv:[],
     args:payload.args||{},
     working_directory:payload.working_directory||null,
     timeout_sec:Number.isInteger(payload.timeout_sec)?payload.timeout_sec:LPS_POLICY.defaultTaskTimeoutSec,
     non_idempotent:task.non_idempotent,
     expires_at:task.expires_at,
    });
   }
   if(path==='/api/v1/lps/device/event'){
    if(!isUuid(input.task_id))return err('INVALID_TASK',400);
    const allowedStates=['RUNNING','STREAMING','COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'];
    let state=allowedStates.includes(input.status)?input.status:'FAILED';
    const exitCode=Number.isInteger(input.exit_code)?input.exit_code:null;
    let errorCode=typeof input.error_code==='string'?input.error_code.slice(0,64):null;
    // Never allow non-zero exit code to be reported as COMPLETED.
    if(exitCode!==null&&exitCode!==0&&state==='COMPLETED'){
     state='FAILED';
     errorCode=errorCode||'LPS_NONZERO_EXIT';
    }
    const durationMs=Number.isFinite(input.duration_ms)&&input.duration_ms>=0?Math.round(input.duration_ms):null;
    const stdout=redactSensitive(String(input.stdout||'')).slice(0,LPS_POLICY.maxOutputBytes);
    const stderr=redactSensitive(String(input.stderr||'')).slice(0,LPS_POLICY.maxOutputBytes);
    const resultCipher=await crypt(env,device.actor_id,input.task_id,'result',{stdout,stderr,exit_code:exitCode,duration_ms:durationMs});
    const updated=await db.lps.updateTaskEvent({
     deviceId:device.device_id,taskId:input.task_id,state,
     sessionId:input.session_id?String(input.session_id).slice(0,96):null,
     signatureId:input.signature_id?String(input.signature_id).slice(0,96):null,
     exitCode,
     errorCode,
     resultCipher,
    });
    if(!updated)return err('TASK_CLOSED',409);
    await auditSafe(db,device.actor_id,'LPS_TASK_EVENT',state==='COMPLETED'?'SUCCESS':'ERROR',{task:input.task_id});
    return ok(updated);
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
  if(op==='task.enqueue'){
   if(!isUuid(input.device_id))return err('LPS_DEVICE_NOT_FOUND',400);
   const cmdId=validateRootId(input.command_id);
   const commandRevision=Number.isInteger(input.command_revision)&&input.command_revision>=1?input.command_revision:1;
   const executable=validateExecutable(input.executable??null);
   const argv=validateArgv(input.argv);
   const args=parseLpsExecutionArgs(input.args);
   const workingDirectory=validateWorkingDirectory(input.working_directory);
   const timeoutSec=Number.isInteger(input.timeout_sec)&&input.timeout_sec>=1&&input.timeout_sec<=LPS_POLICY.maxTaskTimeoutSec?input.timeout_sec:LPS_POLICY.defaultTaskTimeoutSec;
   const device=await db.lps.findDevice(account.id,input.device_id);
   if(!device)return err('LPS_DEVICE_NOT_FOUND',404);
   if(device.revoked_at||device.status==='UNBOUND')return err('LPS_DEVICE_REVOKED',403);
   if(device.status==='PENDING_BIND'||!device.bound_at)return err('LPS_DEVICE_NOT_BOUND',409);
   if(device.status==='EXPIRED'||Date.parse(device.expires_at)<=Date.now())return err('LPS_DEVICE_EXPIRED',409);
   if(device.status!=='ONLINE')return err('LPS_DEVICE_OFFLINE',409);
   const taskId=crypto.randomUUID();
   const requestCipher=await crypt(env,account.id,taskId,'request',{executable,argv,args,working_directory:workingDirectory,timeout_sec:timeoutSec});
   const expiresAt=new Date(Math.min(Date.parse(device.expires_at),Date.now()+timeoutSec*1000)).toISOString();
   const task=await db.lps.enqueueTask({
    id:taskId,actorId:account.id,deviceId:device.device_id,
    operationId:String(input.operation_id||taskId).slice(0,96),
    commandId:cmdId,commandRevision,requestCipher,nonIdempotent:Boolean(input.non_idempotent),expiresAt,
   });
   if(!task)return err('LPS_DEVICE_CAPACITY_EXCEEDED',429);
   return ok(task);
  }
  if(op==='task.poll'){
   if(!isUuid(input.task_id))return err('INVALID_TASK',400);
   const task=await db.lps.getTask(account.id,input.task_id);
   if(!task)return err('TASK_NOT_FOUND',404);
   let result={stdout:'',stderr:'',exit_code:task.exit_code,duration_ms:null};
   if(task.result_cipher){
    try{result=await crypt(env,account.id,task.task_id,'result',task.result_cipher,true);}catch{}
   }
   return ok({
    task_id:task.task_id,device_id:task.device_id,operation_id:task.operation_id,command_id:task.command_id,command_revision:task.command_revision??1,
    state:task.state,session_id:task.session_id,signature_id:task.signature_id,exit_code:result.exit_code??task.exit_code,
    duration_ms:Number.isFinite(result.duration_ms)?result.duration_ms:null,
    error_code:task.error_code,stdout:redactSensitive(result.stdout||''),stderr:redactSensitive(result.stderr||''),
    created_at:task.created_at,expires_at:task.expires_at,finished_at:task.finished_at,
   });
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
