// Text Plugin security, validation, RWXDA permission evaluation, AEAD envelope,
// and Standard 12 unified structured logging (including exact error code location).
import {PLUGIN_LOGGING_POLICY,TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';

const enc=new TextEncoder();
const dec=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const redactedKeySet=new Set(PLUGIN_LOGGING_POLICY.redactedKeys.map(k=>k.toLowerCase()));

/**
 * Create a structured error carrying an exact error code, human-readable English
 * reason, source code location (Appendix L254), and optional repair hint (Standard 03.4).
 */
export function createLocatedError(code,location,reason=code,repairHint=null,extra={}){
 const safeLoc=typeof location==='string'?location.slice(0,PLUGIN_LOGGING_POLICY.maxLocationChars):'unknown';
 const safeReason=typeof reason==='string'?reason.slice(0,PLUGIN_LOGGING_POLICY.maxMessageChars):code;
 const err=Object.assign(new Error(safeReason),{
  code,
  artifactCode:code,
  location:safeLoc,
  reason:safeReason,
  repair_hint:repairHint,
  ...extra,
 });
 return err;
}

/**
 * Recursively redact sensitive keys from log attributes (Standard 12.3).
 */
export function redactLogAttributes(input,depth=0){
 if(depth>6||input===null||input===undefined)return input??null;
 if(typeof input==='string'||typeof input==='number'||typeof input==='boolean')return input;
 if(Array.isArray(input))return input.slice(0,32).map(v=>redactLogAttributes(v,depth+1));
 if(typeof input!=='object')return null;
 const out={};
 for(const [key,value] of Object.entries(input)){
  if(redactedKeySet.has(key.toLowerCase()))out[key]='[REDACTED]';
  else if(value===undefined)continue;
  else out[key]=redactLogAttributes(value,depth+1);
 }
 return out;
}

/**
 * Build a Standard 12 compliant structured log event.
 * Never fabricates HTTP status codes for CLI/MCP operations or zeros for missing metrics.
 */
export function createStructuredLogEvent({
 category='EC',
 severity='INFO',
 plugin_id='text',
 task_id='unknown',
 project_id='cluster-new-o2',
 chain_id=null,
 chain_run_id=null,
 trace_id=null,
 span_id=null,
 parent_span_id=null,
 execution_id=null,
 operation_id=null,
 actor_id=null,
 session_id=null,
 status='SUCCESS',
 error_code=null,
 error_location=null,
 error_reason=null,
 message='',
 duration_ms=null,
 monotonic_ns=null,
 attributes=null,
 event_type=null,
 now=Date.now,
}={}){
 const safeCategory=PLUGIN_LOGGING_POLICY.categories.includes(category)?category:'EC';
 const safeSeverity=PLUGIN_LOGGING_POLICY.severities.includes(severity)?severity:'INFO';
 const safeMono=Number.isSafeInteger(monotonic_ns)&&monotonic_ns>=0?monotonic_ns
  :(typeof globalThis.performance?.now==='function'?Math.round(globalThis.performance.now()*1e6):null);
 const safeDuration=typeof duration_ms==='number'&&Number.isFinite(duration_ms)&&duration_ms>=0?Math.round(duration_ms*1000)/1000:null;
 const safeMessage=typeof message==='string'?message.slice(0,PLUGIN_LOGGING_POLICY.maxMessageChars):'';
 const safeLocation=typeof error_location==='string'&&error_location?error_location.slice(0,PLUGIN_LOGGING_POLICY.maxLocationChars):null;
 const safeAttrs=attributes?redactLogAttributes(attributes):{};
 // Do not attach fake HTTP status codes to non-HTTP protocols.
 if(safeCategory!=='HTTP'&&safeAttrs&&Object.hasOwn(safeAttrs,'status_code')&&safeAttrs.status_code===undefined){
  delete safeAttrs.status_code;
 }
 return Object.freeze({
  schema_version:PLUGIN_LOGGING_POLICY.schemaVersion,
  event_id:'evt_'+crypto.randomUUID().replaceAll('-',''),
  timestamp_utc:new Date(now()).toISOString(),
  monotonic_ns:safeMono,
  severity:safeSeverity,
  category:safeCategory,
  event_type:event_type||null,
  project_id,
  plugin_id,
  task_id,
  chain_id,
  chain_run_id,
  trace_id:trace_id||chain_run_id||operation_id||null,
  span_id:span_id||operation_id||null,
  parent_span_id,
  execution_id,
  operation_id,
  actor_id,
  session_id,
  status,
  error_code:error_code||null,
  error_location:safeLocation,
  error_reason:error_reason?String(error_reason).slice(0,PLUGIN_LOGGING_POLICY.maxMessageChars):null,
  message:safeMessage,
  duration_ms:safeDuration,
  attributes:Object.freeze(safeAttrs),
 });
}

/**
 * Create a Transmitter bound to a sink (Standard 08.5 & Standard 12.1).
 * The Transmitter only emits structured events; collection/compression/storage
 * belong to the log service.
 */
export function createLogTransmitter({pluginId='text',sink=()=>true,projectId='cluster-new-o2',now=Date.now}={}){
 return Object.freeze({
  emit(event){
   const record=createStructuredLogEvent({project_id:projectId,plugin_id:pluginId,now,...event});
   return sink(record);
  },
  error(code,location,reason,extra={}){
   const record=createStructuredLogEvent({
    project_id:projectId,
    plugin_id:pluginId,
    severity:'ERROR',
    status:'ERROR',
    error_code:code,
    error_location:location,
    error_reason:reason,
    message:reason||code,
    now,
    ...extra,
   });
   return sink(record);
  },
 });
}

/**
 * Standard 05 — RWXDA 5-bit permission model.
 * Bit layout (MSB -> LSB): R (16), W (8), X (4), D (2), A (1).
 * A=1 means pre-authorized automatic execution (no interactive prompt).
 * A=0 means operation within RWXD requires explicit per-invocation approval.
 * A MUST NEVER expand RWXD scope. Explicit deny rules always win.
 */
export const RWXDA_BITS=Object.freeze({R:16,W:8,X:4,D:2,A:1});
const OP_MASK=Object.freeze({R:RWXDA_BITS.R,W:RWXDA_BITS.W,X:RWXDA_BITS.X,D:RWXDA_BITS.D});

export function parseRwxda(code){
 if(typeof code!=='string'||!/^[01]{5}$/.test(code)){
  throw createLocatedError('INVALID_RWXDA_CODE','modules/artifact/text-security.mjs:parseRwxda','RWXDA code must be a 5-bit binary string','Provide a 5-character string of 0/1 bits');
 }
 return parseInt(code,2);
}

export function formatRwxda(mask){
 if(!Number.isInteger(mask)||mask<0||mask>31){
  throw createLocatedError('INVALID_RWXDA_CODE','modules/artifact/text-security.mjs:formatRwxda','RWXDA mask must be an integer between 0 and 31');
 }
 return mask.toString(2).padStart(5,'0');
}

/**
 * Evaluate one or more RWXDA allow/deny rules against a requested operation ('R'|'W'|'X'|'D').
 * Returns { allowed, auto, decision: 'AUTO'|'QUERY'|'DENY', matched_rules, permission_version }.
 */
export function evaluateRwxda({rules=[],denyRules=[],operation,permissionVersion=1,revoked=false,expired=false}={}){
 const bit=OP_MASK[operation];
 if(!bit){
  return Object.freeze({allowed:false,auto:false,decision:'DENY',error_code:'INVALID_PERMISSION_OP',permission_version:permissionVersion,matched_rules:Object.freeze([])});
 }
 if(revoked||expired){
  return Object.freeze({allowed:false,auto:false,decision:'DENY',error_code:revoked?'PERMISSION_REVOKED':'PERMISSION_EXPIRED',permission_version:permissionVersion,matched_rules:Object.freeze([])});
 }
 const matched=[];
 // Explicit deny always takes precedence over any allow rule (Standard 05.4).
 for(const rule of denyRules){
  const mask=typeof rule==='number'?rule:parseRwxda(rule);
  if((mask&bit)!==0){
   return Object.freeze({allowed:false,auto:false,decision:'DENY',error_code:'PERMISSION_EXPLICIT_DENY',permission_version:permissionVersion,matched_rules:Object.freeze([formatRwxda(mask)])});
  }
 }
 let granted=false,auto=false;
 for(const rule of rules){
  const mask=typeof rule==='number'?rule:parseRwxda(rule);
  // A bit alone (00001) never grants any RWXD operation (Standard 05.2).
  if((mask&bit)!==0){
   granted=true;
   matched.push(formatRwxda(mask));
   if((mask&RWXDA_BITS.A)!==0)auto=true;
  }
 }
 if(!granted){
  return Object.freeze({allowed:false,auto:false,decision:'DENY',error_code:'PERMISSION_DENIED',permission_version:permissionVersion,matched_rules:Object.freeze(matched)});
 }
 return Object.freeze({allowed:true,auto,decision:auto?'AUTO':'QUERY',error_code:null,permission_version:permissionVersion,matched_rules:Object.freeze(matched)});
}

/**
 * Standard 04 — Static safety scan for untrusted HTML/SVG text attachments.
 * These formats are never executed; findings inform viewer sandboxing flags.
 */
const UNSAFE_HTML_PATTERNS=Object.freeze([
 ['SCRIPT_TAG',/<\s*script\b/i],
 ['EVENT_HANDLER',/\bon[a-z]+\s*=/i],
 ['JAVASCRIPT_URI',/\bjavascript\s*:/i],
 ['DATA_HTML_URI',/\bdata\s*:\s*text\/html/i],
 ['IFRAME_TAG',/<\s*iframe\b/i],
 ['OBJECT_EMBED_TAG',/<\s*(?:object|embed)\b/i],
 ['FOREIGN_OBJECT_TAG',/<\s*foreignobject\b/i],
 ['META_REFRESH',/<\s*meta\b[^>]*http-equiv\s*=\s*["']?refresh/i],
]);

export function inspectTextSecurity(filename,text){
 const lower=String(filename||'').toLowerCase();
 const isSandboxFormat=TEXT_PLUGIN_POLICY.sandboxExtensions.some(ext=>lower.endsWith(ext));
 const findings=[];
 if(isSandboxFormat&&typeof text==='string'){
  for(const [code,pattern] of UNSAFE_HTML_PATTERNS){
   if(pattern.test(text))findings.push(code);
  }
 }
 return Object.freeze({
  untrusted:true,
  executable:false,
  sandbox_required:isSandboxFormat,
  active_content_detected:findings.length>0,
  findings:Object.freeze(findings),
 });
}

/**
 * Standard 04 — AEAD (AES-256-GCM) envelope encryption for sensitive text payloads,
 * manifests, indexes, or backups written to shared storage.
 * Uses a fresh random 96-bit nonce per encryption; never reuses nonces.
 */
const toHex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=hex=>{
 if(typeof hex!=='string'||hex.length%2!==0||!/^[0-9a-f]*$/i.test(hex)){
  throw createLocatedError('ENVELOPE_CORRUPT','modules/artifact/text-security.mjs:fromHex','Invalid hex encoding in AEAD envelope');
 }
 const out=new Uint8Array(hex.length/2);
 for(let i=0;i<out.length;i++)out[i]=parseInt(hex.slice(i*2,i*2+2),16);
 return out;
};

function makeAad({actorId,artifactId,kind='text',version=0,keyId='k1'}){
 return enc.encode(JSON.stringify(['cluster-o2:text-aead:v1',String(actorId),String(artifactId),String(kind),Number(version),String(keyId)]));
}

export async function deriveTextAeadKey(secretHex){
 if(typeof secretHex!=='string'||!/^[0-9a-f]{64}$/i.test(secretHex)){
  throw createLocatedError('INVALID_ENCRYPTION_KEY','modules/artifact/text-security.mjs:deriveTextAeadKey','Encryption secret must be a 32-byte hex string');
 }
 const digest=await crypto.subtle.digest('SHA-256',enc.encode('cluster-o2:text-storage:v1:'+secretHex.toLowerCase()));
 return crypto.subtle.importKey('raw',digest,{name:'AES-GCM'},false,['encrypt','decrypt']);
}

export async function sealTextEnvelope(plaintext,{key,actorId,artifactId,kind='text',version=0,keyId='k1',revokedKeys=new Set(),role='sender',trusted=true}={}){
 if(!trusted){
  throw createLocatedError('UNTRUSTED_CRYPTO_CONTEXT','modules/artifact/text-security.mjs:sealTextEnvelope','Untrusted context cannot seal privileged plaintext');
 }
 if(revokedKeys.has(keyId)){
  throw createLocatedError('KEY_REVOKED','modules/artifact/text-security.mjs:sealTextEnvelope','Encryption key has been revoked');
 }
 if(!key||!actorId||!artifactId){
  throw createLocatedError('INVALID_ENVELOPE_PARAMS','modules/artifact/text-security.mjs:sealTextEnvelope','Missing key, actorId, or artifactId');
 }
 const nonce=crypto.getRandomValues(new Uint8Array(12));
 const aad=makeAad({actorId,artifactId,kind,version,keyId});
 const bytes=plaintext instanceof Uint8Array?plaintext:enc.encode(String(plaintext));
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},key,bytes);
 return Object.freeze({
  schema:1,
  alg:'AES-256-GCM',
  key_id:keyId,
  role,
  nonce:toHex(nonce),
  ciphertext:toHex(cipher),
  size:bytes.byteLength,
 });
}

export async function openTextEnvelope(envelope,{key,actorId,artifactId,kind='text',version=0,revokedKeys=new Set(),role='receiver',trusted=true,asBytes=false}={}){
 if(!trusted){
  throw createLocatedError('UNTRUSTED_DECRYPT_DENIED','modules/artifact/text-security.mjs:openTextEnvelope','Default deny decryption for untrusted context');
 }
 if(!envelope||envelope.schema!==1||envelope.alg!=='AES-256-GCM'){
  throw createLocatedError('ENVELOPE_CORRUPT','modules/artifact/text-security.mjs:openTextEnvelope','Unsupported or corrupt AEAD envelope');
 }
 if(revokedKeys.has(envelope.key_id)){
  throw createLocatedError('KEY_REVOKED','modules/artifact/text-security.mjs:openTextEnvelope','Decryption key has been revoked');
 }
 const nonce=fromHex(envelope.nonce);
 if(nonce.byteLength!==12){
  throw createLocatedError('ENVELOPE_CORRUPT','modules/artifact/text-security.mjs:openTextEnvelope','Invalid AEAD nonce length');
 }
 const ciphertext=fromHex(envelope.ciphertext);
 const aad=makeAad({actorId,artifactId,kind,version,keyId:envelope.key_id});
 let plain;
 try{
  plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce,additionalData:aad},key,ciphertext));
 }catch{
  throw createLocatedError('DECRYPT_FAILED','modules/artifact/text-security.mjs:openTextEnvelope','AEAD authentication failed (wrong key, tampered ciphertext, or AAD mismatch)');
 }
 return asBytes?plain:dec.decode(plain);
}
