// Multi-session LPS runtime lifecycle, device selection, expiry cleanup, and bounded output channel
// (PR-13, PR-14, PR-15, PR-16, PR-17, PR-19).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {isDeviceExpired,isDeviceOnline,lpsError,redactSensitive,validateDurationMinutes} from './contracts.mjs';

const enc=new TextEncoder();
const dec=new TextDecoder('utf-8',{fatal:false});

// Any agent may select any online, non-expired, non-overloaded bound device (no fixed pinning).
export function selectLpsDevice(devices,{deviceId=null,capability=null,nowMs=Date.now()}={}){
 const list=Array.isArray(devices)?devices:[];
 if(deviceId){
  const d=list.find(x=>x.device_id===deviceId||x.id===deviceId);
  if(!d)throw lpsError('LPS_DEVICE_NOT_FOUND',`Device "${deviceId}" is not bound`);
  if(d.revoked||d.status==='UNBOUND')throw lpsError('LPS_DEVICE_REVOKED',`Device "${d.device_id}" has been unbound`);
  if(d.status==='PENDING_BIND')throw lpsError('LPS_DEVICE_NOT_BOUND',`Device "${d.device_id}" is awaiting manual pairing confirmation`);
  if(isDeviceExpired(d,nowMs))throw lpsError('LPS_DEVICE_EXPIRED',`Device "${d.device_id}" runtime expired`);
  if(!isDeviceOnline(d,nowMs))throw lpsError('LPS_DEVICE_OFFLINE',`Device "${d.device_id}" is offline`);
  if(capability&&Array.isArray(d.capabilities)&&!d.capabilities.includes(capability)){
   throw lpsError('LPS_DEVICE_CAPABILITY_MISSING',`Device "${d.device_id}" lacks capability "${capability}"`);
  }
  const maxSessions=d.max_sessions||LPS_POLICY.maxConcurrentSessionsPerDevice;
  if((d.active_sessions||0)>=maxSessions){
   throw lpsError('LPS_DEVICE_CAPACITY_EXCEEDED',`Device "${d.device_id}" reached ${maxSessions} concurrent sessions`);
  }
  return d;
 }
 const candidates=list.filter(d=>{
  if(d.revoked||d.status==='UNBOUND'||d.status==='PENDING_BIND'||isDeviceExpired(d,nowMs)||!isDeviceOnline(d,nowMs))return false;
  if(capability&&Array.isArray(d.capabilities)&&!d.capabilities.includes(capability))return false;
  return true;
 });
 if(!candidates.length){
  const anyRevoked=list.some(d=>d.revoked||d.status==='UNBOUND');
  const anyPending=list.some(d=>!d.revoked&&d.status==='PENDING_BIND'&&!isDeviceExpired(d,nowMs));
  const anyExpired=list.some(d=>!d.revoked&&isDeviceExpired(d,nowMs));
  if(anyPending)throw lpsError('LPS_DEVICE_NOT_BOUND','Bound device confirmation is pending');
  if(anyExpired)throw lpsError('LPS_DEVICE_EXPIRED','All bound devices have expired');
  if(anyRevoked&&list.length===1)throw lpsError('LPS_DEVICE_REVOKED','Bound device has been unbound');
  throw lpsError('LPS_DEVICE_OFFLINE','No online bound LPS device available');
 }
 const available=candidates.filter(d=>(d.active_sessions||0)<(d.max_sessions||LPS_POLICY.maxConcurrentSessionsPerDevice));
 if(!available.length)throw lpsError('LPS_DEVICE_CAPACITY_EXCEEDED','All online devices are at session capacity');
 available.sort((a,b)=>(a.active_sessions||0)-(b.active_sessions||0));
 return available[0];
}

// Bounded, redacting incremental stdout/stderr output channel (PR-19).
export function createOutputChannel({maxBytes=LPS_POLICY.maxOutputBytes}={}){
 let stdoutBytes=0,stderrBytes=0,truncated=false;
 const stdoutChunks=[],stderrChunks=[];

 function append(stream,rawChunk){
  const kind=stream==='stderr'?'stderr':'stdout';
  const text=redactSensitive(String(rawChunk??''));
  const bytes=enc.encode(text);
  const used=stdoutBytes+stderrBytes;
  if(used>=maxBytes){truncated=true;return false;}
  const remaining=maxBytes-used;
  const accepted=bytes.byteLength<=remaining?bytes:bytes.subarray(0,remaining);
  if(bytes.byteLength>remaining)truncated=true;
  const safeText=bytes.byteLength<=remaining?text:dec.decode(accepted);
  if(kind==='stderr'){stderrChunks.push(safeText);stderrBytes+=accepted.byteLength;}
  else{stdoutChunks.push(safeText);stdoutBytes+=accepted.byteLength;}
  return bytes.byteLength<=remaining;
 }

 function snapshot(){
  return Object.freeze({
   stdout:stdoutChunks.join(''),
   stderr:stderrChunks.join(''),
   bytes:stdoutBytes+stderrBytes,
   maxBytes,
   truncated,
  });
 }

 return Object.freeze({append,snapshot,isTruncated:()=>truncated,bytes:()=>stdoutBytes+stderrBytes});
}

// Multi-session runtime lifecycle controller (no device mutex; enforces expiry, capacity & isolation).
export function createLpsSessionManager({device,maxSessions=LPS_POLICY.maxConcurrentSessionsPerDevice,now=Date.now,onChildTerminate=()=>{}}={}){
 if(!device?.device_id)throw new TypeError('LPS_DEVICE_REQUIRED');
 const state={
  device_id:String(device.device_id),
  started_at:device.started_at||new Date(now()).toISOString(),
  expires_at:device.expires_at||new Date(now()+LPS_POLICY.defaultDurationMinutes*60000).toISOString(),
  status:device.revoked?'UNBOUND':(device.status||'ONLINE'),
  revoked:Boolean(device.revoked),
 };
 const sessions=new Map(); // taskId -> {taskId, sessionId, agentId, commandId, nonIdempotent, operationId, controller, output, state}
 const outcomes=new Map(); // taskId -> {status, error, output}

 function terminateAll(reason){
  const killed=[];
  for(const s of sessions.values()){
   if(s.state==='RUNNING'||s.state==='QUEUED'){
    s.controller.abort(lpsError(reason));
    s.state=reason==='LPS_DEVICE_EXPIRED'?'EXPIRED':'CANCELLED';
    outcomes.set(s.taskId,{status:s.state,error:reason,output:s.output.snapshot()});
    killed.push(s.taskId);
    try{onChildTerminate({device_id:state.device_id,session_id:s.sessionId,task_id:s.taskId,reason});}catch{}
   }
  }
  sessions.clear();
  return killed;
 }

 function checkExpiry(){
  if(state.revoked)return true;
  if(now()>=Date.parse(state.expires_at)){
   if(state.status!=='EXPIRED'){
    state.status='EXPIRED';
    terminateAll('LPS_DEVICE_EXPIRED');
   }
   return true;
  }
  return false;
 }

 async function startSession({taskId,sessionId,agentId=null,commandId,nonIdempotent=false,operationId=null,run}){
  if(state.revoked)throw lpsError('LPS_DEVICE_REVOKED','Device has been unbound');
  if(checkExpiry())throw lpsError('LPS_DEVICE_EXPIRED','Device runtime expired');
  if(state.status==='STOPPED')throw lpsError('LPS_DEVICE_OFFLINE','Device is stopped');
  if(sessions.size>=maxSessions)throw lpsError('LPS_DEVICE_CAPACITY_EXCEEDED',`Max ${maxSessions} concurrent sessions reached`);
  if(sessions.has(taskId))throw lpsError('LPS_DUPLICATE_TASK',`Task "${taskId}" is already active`);
  const controller=new AbortController();
  const output=createOutputChannel();
  const entry={
   taskId,
   sessionId:sessionId||('lps_sess_'+crypto.randomUUID().replaceAll('-','')),
   agentId,
   commandId,
   nonIdempotent:Boolean(nonIdempotent),
   operationId:operationId||taskId,
   controller,
   output,
   state:'RUNNING',
  };
  sessions.set(taskId,entry);
  try{
   const result=await run({signal:controller.signal,output,sessionId:entry.sessionId});
   if(checkExpiry())throw lpsError('LPS_DEVICE_EXPIRED','Device expired during execution');
   entry.state=controller.signal.aborted?'CANCELLED':'COMPLETED';
   const record={status:entry.state,exit_code:result?.exit_code??0,output:output.snapshot(),session_id:entry.sessionId};
   outcomes.set(taskId,record);
   return Object.freeze(record);
  }catch(err){
   const code=err?.code||(controller.signal.aborted?'CANCELLED':'LPS_EXECUTION_FAILED');
   const status=code==='LPS_DEVICE_EXPIRED'?'EXPIRED':code==='CANCELLED'?'CANCELLED':code==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'FAILED';
   entry.state=status;
   const record={status,error:code,exit_code:err?.exit_code??null,output:output.snapshot(),session_id:entry.sessionId};
   outcomes.set(taskId,record);
   throw Object.assign(lpsError(code,err?.reason||err?.message),{record});
  }finally{
   sessions.delete(taskId);
  }
 }

 function cancelSession(taskId){
  const entry=sessions.get(taskId);
  if(!entry)return false;
  entry.controller.abort(lpsError('CANCELLED','Session cancelled by caller'));
  entry.state='CANCELLED';
  outcomes.set(taskId,{status:'CANCELLED',error:'CANCELLED',output:entry.output.snapshot(),session_id:entry.sessionId});
  try{onChildTerminate({device_id:state.device_id,session_id:entry.sessionId,task_id:taskId,reason:'CANCELLED'});}catch{}
  return true;
 }

 function handleDisconnect(taskId){
  const entry=sessions.get(taskId);
  if(!entry)return null;
  // Never auto-replay non-idempotent commands after transport disconnect.
  const status=entry.nonIdempotent?'UNKNOWN_OUTCOME':'FAILED';
  const code=entry.nonIdempotent?'UNKNOWN_OUTCOME':'LPS_DISCONNECTED';
  entry.controller.abort(lpsError(code));
  entry.state=status;
  sessions.delete(taskId);
  const record=Object.freeze({status,error:code,retry_safe:!entry.nonIdempotent,output:entry.output.snapshot(),session_id:entry.sessionId});
  outcomes.set(taskId,record);
  return record;
 }

 function stop(){
  if(state.revoked)return Object.freeze({...state});
  state.status='STOPPED';
  terminateAll('LPS_DEVICE_STOPPED');
  return Object.freeze({...state});
 }

 function reconnect({durationMinutes=LPS_POLICY.defaultDurationMinutes}={}){
  if(state.revoked)throw lpsError('LPS_DEVICE_REVOKED','Unbound device cannot reconnect');
  const mins=validateDurationMinutes(durationMinutes);
  const t=now();
  state.started_at=new Date(t).toISOString();
  state.expires_at=new Date(t+mins*60000).toISOString();
  state.status='ONLINE';
  return Object.freeze({...state});
 }

 function unbind(){
  state.revoked=true;
  state.status='UNBOUND';
  terminateAll('LPS_DEVICE_REVOKED');
  return Object.freeze({...state});
 }

 return Object.freeze({
  startSession,
  cancelSession,
  checkExpiry,
  tick:checkExpiry,
  handleDisconnect,
  stop,
  reconnect,
  unbind,
  getOutcome:taskId=>outcomes.get(taskId)||null,
  activeCount:()=>sessions.size,
  getState:()=>{checkExpiry();return Object.freeze({...state,active_sessions:sessions.size,max_sessions:maxSessions});},
 });
}
