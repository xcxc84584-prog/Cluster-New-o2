// Shared LPS DTO contracts, validators, redaction, and tamper-evident execution signatures (PR-08, PR-18).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {createExecutionReceipt} from '../core/execution-contract.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

export const LPS_PROTOCOL_VERSION=LPS_POLICY.protocolVersion;
export const LPS_MODES=Object.freeze(['AUTO','QUERY','DENY']);
export const LPS_DEVICE_STATES=Object.freeze(['PENDING_BIND','ONLINE','OFFLINE','STOPPED','EXPIRED','UNBOUND']);
export const LPS_TASK_STATES=Object.freeze(['QUEUED','CLAIMED','RUNNING','STREAMING','COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME']);
const ROOT_ID_RE=/^[a-z][a-z0-9_-]{0,63}$/;
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_KEY_RE=/(?:token|secret|password|authorization|api[_-]?key|cookie|credential)/i;

export const lpsError=(code,reason=null)=>Object.assign(new Error(reason?`${code}: ${reason}`:code),{code,reason:reason||code});

export function validateDurationMinutes(value){
 const n=typeof value==='number'?value:typeof value==='string'&&/^\d+$/.test(value.trim())?Number(value.trim()):NaN;
 if(!Number.isInteger(n)||n<LPS_POLICY.minDurationMinutes||n>LPS_POLICY.maxDurationMinutes){
  throw lpsError('LPS_INVALID_DURATION',`Duration must be an integer between ${LPS_POLICY.minDurationMinutes} and ${LPS_POLICY.maxDurationMinutes} minutes`);
 }
 return n;
}

export function validateLocalPort(value){
 const n=typeof value==='number'?value:typeof value==='string'&&/^\d+$/.test(value.trim())?Number(value.trim()):NaN;
 if(!Number.isInteger(n)||n<LPS_POLICY.localPortMin||n>LPS_POLICY.localPortMax){
  throw lpsError('LPS_INVALID_PORT',`Port must be an integer between ${LPS_POLICY.localPortMin} and ${LPS_POLICY.localPortMax}`);
 }
 if(Array.isArray(LPS_POLICY.blockedPorts)&&LPS_POLICY.blockedPorts.includes(n)){
  throw lpsError('LPS_BLOCKED_PORT',`Port ${n} is restricted by browser security policy`);
 }
 return n;
}

export function validateRootId(id){
 if(typeof id!=='string'||!ROOT_ID_RE.test(id)){
  throw lpsError('LPS_INVALID_COMMAND_ID','ROOT command id must match /^[a-z][a-z0-9_-]{0,63}$/');
 }
 return id;
}

export function isUuid(value){
 return typeof value==='string'&&UUID_RE.test(value);
}

export function negotiateProtocolVersion(clientVersion){
 if(!clientVersion)return LPS_PROTOCOL_VERSION;
 const c=String(clientVersion).trim();
 const cMajor=c.split('.')[0];
 const sMajor=LPS_PROTOCOL_VERSION.split('.')[0];
 if(cMajor!==sMajor)throw lpsError('LPS_PROTOCOL_MISMATCH',`Unsupported protocol version ${c}; expected ${sMajor}.x`);
 return LPS_PROTOCOL_VERSION;
}

export function redactSensitive(value,depth=0){
 if(depth>6)return '[REDACTED_DEPTH]';
 if(typeof value==='string'){
  return value
   .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,'Bearer [REDACTED]')
   .replace(/(?:lps_pair_|lps_boot_|lps_bind_|lps_dev_|sk-)[A-Za-z0-9._-]{6,}/gi,'[REDACTED]')
   .replace(/([?&](?:token|secret|key|auth|signature)=)[^&\s]+/gi,'$1[REDACTED]');
 }
 if(Array.isArray(value))return value.slice(0,200).map(v=>redactSensitive(v,depth+1));
 if(value&&typeof value==='object'){
  const out={};
  for(const [k,v] of Object.entries(value)){
   if(SENSITIVE_KEY_RE.test(k))out[k]='[REDACTED]';
   else out[k]=redactSensitive(v,depth+1);
  }
  return out;
 }
 return value;
}

export function isDeviceExpired(device,nowMs=Date.now()){
 if(!device?.expires_at)return true;
 const exp=Date.parse(device.expires_at);
 return !Number.isFinite(exp)||exp<=nowMs;
}

export function isDeviceOnline(device,nowMs=Date.now()){
 if(!device||device.revoked||device.status==='PENDING_BIND'||device.status==='STOPPED'||device.status==='UNBOUND'||isDeviceExpired(device,nowMs))return false;
 if(!device.last_seen_at)return Boolean(device.online);
 const seen=Date.parse(device.last_seen_at);
 return Number.isFinite(seen)&&(nowMs-seen)<=LPS_POLICY.heartbeatStaleSec*1000;
}

export function createDeviceDto(raw={},nowMs=Date.now()){
 const revoked=Boolean(raw.revoked||raw.revoked_at||raw.status==='UNBOUND');
 const pending=raw.status==='PENDING_BIND';
 const bindExpRaw=raw.bind_expires_at||raw.expires_at;
 const bindExpired=pending&&(!bindExpRaw||!Number.isFinite(Date.parse(bindExpRaw))||Date.parse(bindExpRaw)<=nowMs);
 const expired=!revoked&&(pending?bindExpired:isDeviceExpired(raw,nowMs));
 const online=!revoked&&!pending&&!expired&&isDeviceOnline(raw,nowMs);
 const maxSessions=Number.isInteger(raw.max_sessions)&&raw.max_sessions>=1?Math.min(raw.max_sessions,LPS_POLICY.maxConcurrentSessionsPerDevice):LPS_POLICY.maxConcurrentSessionsPerDevice;
 const activeSessions=Number.isInteger(raw.active_sessions)&&raw.active_sessions>=0?raw.active_sessions:0;
 const status=revoked?'UNBOUND':raw.status==='STOPPED'?'STOPPED':expired?'EXPIRED':pending?'PENDING_BIND':online?'ONLINE':'OFFLINE';
 const bound=!revoked&&(Boolean(raw.bound_at)||['ONLINE','OFFLINE','STOPPED'].includes(status));
 return Object.freeze({
  device_id:String(raw.device_id||raw.id||''),
  actor_id:String(raw.actor_id||''),
  name:String(raw.name||'Windows Device').slice(0,120),
  protocol_version:negotiateProtocolVersion(raw.protocol_version||LPS_PROTOCOL_VERSION),
  local_port:Number.isInteger(raw.local_port)?raw.local_port:LPS_POLICY.defaultLocalPort,
  status,
  bound,
  online,
  expired,
  revoked,
  pairing_id:raw.pairing_id||null,
  bind_expires_at:raw.bind_expires_at||null,
  bound_at:raw.bound_at||null,
  active_sessions:activeSessions,
  max_sessions:maxSessions,
  capabilities:Object.freeze(Array.isArray(raw.capabilities)?raw.capabilities.filter(c=>typeof c==='string').slice(0,32):['powershell']),
  started_at:raw.started_at||null,
  expires_at:raw.expires_at||null,
  last_seen_at:raw.last_seen_at||null,
 });
}

export function createSessionDto(raw={}){
 return Object.freeze({
  session_id:String(raw.session_id||''),
  device_id:String(raw.device_id||''),
  task_id:String(raw.task_id||''),
  actor_id:String(raw.actor_id||''),
  agent_id:raw.agent_id?String(raw.agent_id):null,
  working_directory:raw.working_directory?String(raw.working_directory):null,
  state:LPS_TASK_STATES.includes(raw.state)?raw.state:'QUEUED',
  started_at:raw.started_at||null,
  finished_at:raw.finished_at||null,
 });
}

export function createTaskDto(raw={}){
 const state=LPS_TASK_STATES.includes(raw.state||raw.status)?(raw.state||raw.status):'QUEUED';
 return Object.freeze({
  task_id:String(raw.task_id||raw.id||''),
  operation_id:raw.operation_id?String(raw.operation_id):String(raw.task_id||raw.id||''),
  device_id:String(raw.device_id||''),
  session_id:raw.session_id?String(raw.session_id):null,
  actor_id:String(raw.actor_id||''),
  agent_id:raw.agent_id?String(raw.agent_id):null,
  command_id:String(raw.command_id||''),
  args:raw.args&&typeof raw.args==='object'&&!Array.isArray(raw.args)?Object.freeze({...raw.args}):Object.freeze({}),
  working_directory:raw.working_directory?String(raw.working_directory):null,
  state,
  exit_code:Number.isInteger(raw.exit_code)?raw.exit_code:null,
  duration_ms:Number.isFinite(raw.duration_ms)?Math.max(0,Math.round(raw.duration_ms)):null,
  non_idempotent:Boolean(raw.non_idempotent),
  signature_id:raw.signature_id?String(raw.signature_id):null,
  created_at:raw.created_at||null,
  expires_at:raw.expires_at||null,
 });
}

function canonicalSignaturePayload(sig){
 return JSON.stringify({
  signature_id:sig.signature_id||null,
  task_id:sig.task_id||null,
  operation_id:sig.operation_id||null,
  trace_id:sig.trace_id||null,
  session_id:sig.session_id||null,
  device_id:sig.device_id||null,
  actor_id:sig.actor_id||null,
  agent_id:sig.agent_id||null,
  command:sig.command||null,
  command_revision:Number.isInteger(sig.command_revision)?sig.command_revision:null,
  working_directory:sig.working_directory||null,
  started_at:sig.started_at||null,
  finished_at:sig.finished_at||null,
  status:sig.status||null,
  exit_code:Number.isInteger(sig.exit_code)?sig.exit_code:null,
  error_code:sig.error_code||null,
  stdout_sha256:sig.stdout_sha256||null,
  stderr_sha256:sig.stderr_sha256||null,
 });
}

export function createExecutionSignature(fields={}){
 const signature_id=fields.signature_id||('lps_sig_'+crypto.randomUUID().replaceAll('-',''));
 const stdout_sha256=fields.stdout_sha256!==undefined&&fields.stdout_sha256!==null
  ?String(fields.stdout_sha256)
  :(typeof fields.stdout==='string'?sha256(fields.stdout):null);
 const stderr_sha256=fields.stderr_sha256!==undefined&&fields.stderr_sha256!==null
  ?String(fields.stderr_sha256)
  :(typeof fields.stderr==='string'?sha256(fields.stderr):null);
 const record={
  signature_id,
  task_id:String(fields.task_id||''),
  operation_id:fields.operation_id?String(fields.operation_id):null,
  trace_id:fields.trace_id?String(fields.trace_id):null,
  session_id:String(fields.session_id||''),
  device_id:String(fields.device_id||''),
  actor_id:String(fields.actor_id||''),
  agent_id:fields.agent_id?String(fields.agent_id):null,
  command:String(fields.command||''),
  command_revision:Number.isInteger(fields.command_revision)?fields.command_revision:null,
  working_directory:fields.working_directory?String(fields.working_directory):null,
  started_at:String(fields.started_at||new Date().toISOString()),
  finished_at:fields.finished_at?String(fields.finished_at):null,
  status:String(fields.status||'RUNNING'),
  exit_code:Number.isInteger(fields.exit_code)?fields.exit_code:null,
  error_code:fields.error_code?String(fields.error_code):null,
  stdout_sha256,
  stderr_sha256,
 };
 const digest=sha256(canonicalSignaturePayload(record));
 return Object.freeze({...record,digest});
}

export function verifyExecutionSignature(sig){
 if(!sig||typeof sig!=='object'||typeof sig.digest!=='string'||!/^[a-f0-9]{64}$/.test(sig.digest)){
  throw lpsError('LPS_SIGNATURE_TAMPERED','Missing or malformed execution signature digest');
 }
 const expected=sha256(canonicalSignaturePayload(sig));
 if(expected!==sig.digest){
  throw lpsError('LPS_SIGNATURE_TAMPERED','Execution signature digest mismatch');
 }
 return true;
}

export function limitLpsOutput(text,limit=LPS_POLICY.maxOutputBytes){
 const bytes=new TextEncoder().encode(text);
 if(bytes.byteLength<=limit)return {text,truncated:false};
 // When the byte boundary splits a code point, discard the incomplete suffix.
 return {text:new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes.subarray(0,limit),{stream:true}),truncated:true};
}

export function summarizeOutputHashes(stdout='',stderr='',{truncated=false}={}){
 const out=typeof stdout==='string'?stdout:'';
 const err=typeof stderr==='string'?stderr:'';
 const enc=new TextEncoder();
 return Object.freeze({
  stdout_bytes:enc.encode(out).byteLength,
  stderr_bytes:enc.encode(err).byteLength,
  stdout_sha256:sha256(out),
  stderr_sha256:sha256(err),
  truncated:Boolean(truncated),
 });
}

export function createAuthoritativeLpsReceipt(task={},{signature=null,outputSummary=null,deduplicated=false}={}){
 const status=String(task.state||task.status||'UNKNOWN_OUTCOME');
 const summary=outputSummary||task.output_summary||(typeof task.stdout==='string'||typeof task.stderr==='string'?summarizeOutputHashes(task.stdout||'',task.stderr||''):null);
 return createExecutionReceipt({
  kind:'LPS',
  authoritative:true,
  taskId:task.task_id||task.id||null,
  operationId:task.operation_id||task.task_id||task.id||null,
  traceId:task.trace_id||signature?.trace_id||task.operation_id||task.task_id||null,
  actorId:task.actor_id||signature?.actor_id||null,
  agentId:task.agent_id||signature?.agent_id||null,
  deviceId:task.device_id||signature?.device_id||null,
  sessionId:task.session_id||signature?.session_id||null,
  commandId:task.command_id||task.command||signature?.command||null,
  commandRevision:Number.isInteger(task.command_revision)?task.command_revision:(signature?.command_revision??null),
  status,
  exitCode:Number.isInteger(task.exit_code)?task.exit_code:null,
  errorCode:task.error_code||null,
  durationMs:Number.isFinite(task.duration_ms)?task.duration_ms:null,
  startedAt:task.started_at||signature?.started_at||null,
  finishedAt:task.finished_at||signature?.finished_at||null,
  outputSummary:summary,
  signature:signature||task.signature||null,
  deduplicated:Boolean(deduplicated||task.deduplicated),
 });
}
