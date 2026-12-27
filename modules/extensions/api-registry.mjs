import {pureModelInputSchema,pureModelOutputSchema} from '../chat/pure-model-contract.mjs';
import {OPERATIONS,normalizePolicy,encodeHex,decodeHex,encodePolicy} from '../permission-registry/index.mjs';
import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';

const API_ID_RE=/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/;
const SEMVER_RE=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const STATUS_SET=new Set(['ACTIVE','DISABLED','ERROR']);

export const extError=(code,message=code,details=null)=>{
 const err=new Error(message);
 err.code=code;
 if(details)err.details=details;
 return err;
};

const parseMajorMinor=v=>{
 const m=SEMVER_RE.exec(String(v||''));
 return m?{major:+m[1],minor:+m[2],patch:+m[3]}:null;
};

const deepClone=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));

const stableJson=value=>{
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(stableJson).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stableJson(value[k])).join(',')+'}';
};

const toPolicyObject=value=>{
 if(typeof value==='string')return decodeHex(value);
 return normalizePolicy(value);
};

export const SUPPORTED_SCHEMA_KEYWORDS=Object.freeze([
 'type','enum','required','properties','additionalProperties','items',
 'maxLength','minLength','minimum','maximum','maxItems','minItems','description',
]);
const SUPPORTED_KEYWORD_SET=new Set(SUPPORTED_SCHEMA_KEYWORDS);
const MAX_OPERATION_LEDGER=256;

function validateSchemaDefinition(schema,path='$'){
 if(schema===null||schema===undefined)return;
 if(typeof schema!=='object'||Array.isArray(schema)){
  throw extError('INVALID_API_SCHEMA',`Schema at ${path} must be an object`,{path});
 }
 for(const key of Object.keys(schema)){
  if(!SUPPORTED_KEYWORD_SET.has(key)){
   throw extError('UNSUPPORTED_SCHEMA_KEYWORD',`Unsupported schema keyword "${key}" at ${path}`,{keyword:key,path});
  }
 }
 if(schema.properties!==undefined){
  if(!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties)){
   throw extError('INVALID_API_SCHEMA',`properties at ${path} must be an object`,{path});
  }
  for(const [k,sub] of Object.entries(schema.properties)){
   validateSchemaDefinition(sub,`${path}.properties.${k}`);
  }
 }
 if(schema.items!==undefined){
  validateSchemaDefinition(schema.items,`${path}.items`);
 }
}

function validateSchemaValue(schema,value,path='$'){
 if(!schema||typeof schema!=='object')return;
 if(schema.enum&&!schema.enum.some(v=>stableJson(v)===stableJson(value))){
  throw extError('INVALID_REQUEST',`Invalid enum value at ${path}`,{path});
 }
 if(schema.type){
  const types=Array.isArray(schema.type)?schema.type:[schema.type];
  const actual=value===null?'null':Array.isArray(value)?'array':typeof value==='number'&&Number.isInteger(value)?'integer':typeof value;
  const matched=types.some(t=>t===actual||(t==='number'&&(actual==='number'||actual==='integer')));
  if(!matched)throw extError('INVALID_REQUEST',`Expected ${types.join('|')} at ${path}`,{path});
 }
 if(typeof value==='string'){
  if(Number.isInteger(schema.minLength)&&value.length<schema.minLength){
   throw extError('INVALID_REQUEST',`String shorter than minLength at ${path}`,{path});
  }
  if(Number.isInteger(schema.maxLength)&&value.length>schema.maxLength){
   throw extError('INVALID_REQUEST',`String exceeds maxLength at ${path}`,{path});
  }
 }
 if(typeof value==='number'){
  if(typeof schema.minimum==='number'&&value<schema.minimum)throw extError('INVALID_REQUEST',`Below minimum at ${path}`,{path});
  if(typeof schema.maximum==='number'&&value>schema.maximum)throw extError('INVALID_REQUEST',`Above maximum at ${path}`,{path});
 }
 if(Array.isArray(value)){
  if(Number.isInteger(schema.minItems)&&value.length<schema.minItems)throw extError('INVALID_REQUEST',`Array shorter than minItems at ${path}`,{path});
  if(Number.isInteger(schema.maxItems)&&value.length>schema.maxItems)throw extError('INVALID_REQUEST',`Array exceeds maxItems at ${path}`,{path});
  if(schema.items)value.forEach((item,i)=>validateSchemaValue(schema.items,item,`${path}[${i}]`));
 }
 if(value&&typeof value==='object'&&!Array.isArray(value)){
  if(Array.isArray(schema.required)){
   for(const key of schema.required){
    if(!Object.hasOwn(value,key)||value[key]===undefined){
     throw extError('INVALID_REQUEST',`Missing required field ${key}`,{path:`${path}.${key}`});
    }
   }
  }
  const props=schema.properties||{};
  if(schema.additionalProperties===false){
   for(const key of Object.keys(value)){
    if(!Object.hasOwn(props,key))throw extError('INVALID_REQUEST',`Unexpected field ${key}`,{path:`${path}.${key}`});
   }
  }
  for(const [key,sub] of Object.entries(props)){
   if(Object.hasOwn(value,key)&&value[key]!==undefined)validateSchemaValue(sub,value[key],`${path}.${key}`);
  }
 }
}

const contractDigest=spec=>stableJson({
 id:spec.id,
 version:spec.version,
 providerId:spec.providerId,
 component:spec.component,
 operations:[...spec.operations].sort(),
 internalOnly:spec.internalOnly,
 reserved:spec.reserved,
 mutating:Boolean(spec.mutating),
 inputSchema:spec.inputSchema,
 outputSchema:spec.outputSchema,
});

function localizeDesc(desc,locale='zh'){
 if(typeof desc==='string')return desc;
 if(!desc||typeof desc!=='object')return '';
 return desc[locale]||desc.zh||desc.en||Object.values(desc)[0]||'';
}

const LOCALES=['zh','en','fr','ja','es','hi'];

/**
 * Declarative, incrementally extensible API Registry (PRD-09..PRD-16).
 * New APIs register their contract + handler directly; no central switch/case.
 */
export function createApiRegistry({storage=null,actorId='',audit=null,authorize=null,authorizer=null,getPermissionMode=null,defaultTimeoutMs=EXTENSION_POLICY.bridgeTimeoutMs}={}){
 const entries=new Map();
 const policies=new Map();
 const providerStates=new Map();
 const listeners=new Set();
 const operationLedger=new Map();
 let policyRevision=0;
 let liveAuthorizer=typeof authorizer==='function'?authorizer:null;
 // Only trusted host snapshots, not sandbox payloads. Until resource grants
 // exist, never broaden Chat-room APIs or cross-module service invocations.
 const viewerFileApis=new Set(['viewer.open','viewer.edit','viewer.close']);
 const fullEligible=spec=>!spec.internalOnly&&(viewerFileApis.has(spec.id)||!spec.requiresConsent&&(
  spec.id==='extension.self.info'||spec.id.startsWith('ui.')||spec.id.startsWith('storage.local.')||
  spec.id.startsWith('wps.command.')||spec.id==='service.registry.list'||
  /^(ai\.task\.(status|events|result)|ai\.usage\.read|ai\.quota\.read|ai\.model\.(list|capabilities)|ai\.profile\.resolve)$/.test(spec.id)));
 async function readPermissionMode(){
  if(typeof getPermissionMode!=='function')return {enabled:false,revision:0};
  const value=await getPermissionMode();
  if(typeof value?.enabled!=='boolean'||!Number.isSafeInteger(value.revision)||value.revision<0)throw extError('POLICY_UNAVAILABLE','Invalid host permission state');
  return value;
 }

 const notify=(event,detail)=>{for(const fn of listeners)try{fn(event,detail)}catch{}};
 const emitAudit=(eventType,status,apiId,ctx={},errorCode=null,durationMs=0,reasonCode=null)=>{
  if(typeof audit!=='function')return;
  try{
   const attrs={
    source:'modules/extensions/api-registry.mjs',
    actor_id:actorId||null,
    api_id:apiId,
    duration_ms:Math.round(durationMs),
    ...(ctx.moduleId?{module_id:ctx.moduleId}:{}),
    ...(ctx.version?{version:ctx.version}:{}),
    ...(ctx.sessionId?{session_id:ctx.sessionId}:{}),
    ...(ctx.operationId?{operation_id:ctx.operationId}:{}),
    ...(ctx.permissionRevision!==undefined?{permission_revision:ctx.permissionRevision}:{}),
    ...(reasonCode?{reason_code:reasonCode}:{}),
    ...(errorCode?{error_code:errorCode}:{}),
   };
   audit({
    plugin_id:'extensions',
    task_id:ctx.taskId||apiId,
    category:eventType==='EXT_API_DENIED'?'SECURITY':'EC',
    severity:status==='ERROR'?'ERROR':(eventType==='EXT_API_DENIED'||status==='WARN')?'WARN':'INFO',
    event_type:eventType,
    status,
    duration_ms:Math.round(durationMs),
    ...(errorCode?{error_code:errorCode}:{}),
    ...(ctx.traceId?{trace_id:ctx.traceId}:{}),
    message:`Extension API ${apiId} ${status}`,
    attributes:attrs,
   });
  }catch{}
 };

 const recordLedger=(key,entry)=>{
  if(!operationLedger.has(key)&&operationLedger.size>=MAX_OPERATION_LEDGER){
   const oldest=operationLedger.keys().next().value;
   if(oldest!==undefined)operationLedger.delete(oldest);
  }
  operationLedger.set(key,entry);
 };

 function getOperationStatus(moduleId,apiId,operationId){
  const key=`${moduleId||'host'}:${apiId}:${operationId}`;
  const entry=operationLedger.get(key);
  return entry?{...entry}:null;
 }

 function setAuthorizer(fn){
  liveAuthorizer=typeof fn==='function'?fn:null;
 }

 function normalizeSpec(raw){
  if(!raw||typeof raw!=='object')throw extError('INVALID_API_SPEC','API spec must be an object');
  if(!API_ID_RE.test(raw.id||''))throw extError('INVALID_API_ID',`Invalid API id: ${raw.id}`);
  const version=raw.version||'1.0.0';
  if(!SEMVER_RE.test(version))throw extError('INVALID_API_VERSION',`Invalid API version: ${version}`);
  const operations=Array.isArray(raw.operations)&&raw.operations.length?raw.operations:['X'];
  if(!operations.every(op=>OPERATIONS.includes(op)))throw extError('INVALID_API_OPERATIONS','Invalid RWXD operations');
  const defaultPolicy=toPolicyObject(raw.defaultPolicy||'00');
  const providerId=typeof raw.providerId==='string'&&raw.providerId.trim()?raw.providerId.trim():'core';
  const providerStatus=STATUS_SET.has(raw.providerStatus)?raw.providerStatus:(providerStates.get(providerId)||'ACTIVE');
  const timeoutMs=Number.isInteger(raw.timeoutMs)&&raw.timeoutMs>0?Math.min(raw.timeoutMs,EXTENSION_POLICY.bridgeTimeoutMs):defaultTimeoutMs;
  const inputSchema=raw.inputSchema?deepClone(raw.inputSchema):null;
  const outputSchema=raw.outputSchema?deepClone(raw.outputSchema):null;
  validateSchemaDefinition(inputSchema,'$input');
  validateSchemaDefinition(outputSchema,'$output');
  const spec={
   id:raw.id,
   version,
   providerId,
   component:typeof raw.component==='string'&&raw.component.trim()?raw.component.trim():raw.id.split('.')[0],
   operations:Object.freeze([...new Set(operations)]),
   defaultPolicy,
   internalOnly:Boolean(raw.internalOnly),
   reserved:Boolean(raw.reserved),
   mutating:Boolean(raw.mutating),
   requiresConsent:Boolean(raw.requiresConsent),
   description:raw.description&&typeof raw.description==='object'?Object.freeze({...raw.description}):String(raw.description||raw.id),
   inputSchema,
   outputSchema,
   errors:Object.freeze(Array.isArray(raw.errors)?raw.errors.map(String):['INVALID_REQUEST','PERMISSION_DENIED','CONSENT_REQUIRED','PROVIDER_UNAVAILABLE','API_TIMEOUT']),
   timeoutMs,
   handler:typeof raw.handler==='function'?raw.handler:null,
   providerStatus,
  };
  return spec;
 }

 function register(raw){
  const spec=normalizeSpec(raw);
  const existing=entries.get(spec.id);
  if(existing){
   if(existing.providerId!==spec.providerId){
    throw extError('API_OWNER_CONFLICT',`API ${spec.id} is already owned by ${existing.providerId}`,{existingOwner:existing.providerId,requestedOwner:spec.providerId});
   }
   const prevVer=parseMajorMinor(existing.version);
   const nextVer=parseMajorMinor(spec.version);
   if(existing.version===spec.version){
    if(contractDigest(existing)!==contractDigest(spec)){
     throw extError('API_CONTRACT_CONFLICT',`API ${spec.id}@${spec.version} contract mismatch`,{apiId:spec.id,version:spec.version});
    }
    // Identical contract: idempotent re-registration updates live handler/description.
    const merged=Object.freeze({...existing,handler:spec.handler??existing.handler,description:spec.description,providerStatus:providerStates.get(spec.providerId)||spec.providerStatus});
    entries.set(spec.id,merged);
    notify('register',{id:spec.id,idempotent:true});
    return merged;
   }
   if(prevVer.major!==nextVer.major){
    throw extError('API_VERSION_CONFLICT',`API ${spec.id} incompatible major version ${existing.version} -> ${spec.version}`,{existingVersion:existing.version,requestedVersion:spec.version});
   }
   if(existing.reserved&&!spec.reserved&&nextVer.minor<=prevVer.minor){
    throw extError('API_VERSION_CONFLICT',`Upgrading reserved slot ${spec.id}@${existing.version} requires a higher minor version`,{existingVersion:existing.version,requestedVersion:spec.version});
   }
  }
  const frozen=Object.freeze(spec);
  entries.set(spec.id,frozen);
  if(!providerStates.has(spec.providerId))providerStates.set(spec.providerId,spec.providerStatus);
  if(!policies.has(spec.id))policies.set(spec.id,spec.defaultPolicy);
  notify('register',{id:spec.id,idempotent:false,upgraded:Boolean(existing?.reserved&&!spec.reserved)});
  return frozen;
 }

 function unregister(apiId){
  const had=entries.delete(apiId);
  if(had)notify('unregister',{id:apiId});
  return had;
 }

 function unregisterProvider(providerId){
  const removed=[];
  for(const [id,spec] of entries){
   if(spec.providerId===providerId){
    entries.delete(id);
    removed.push(id);
   }
  }
  providerStates.delete(providerId);
  if(removed.length)notify('provider-removed',{providerId,removed});
  return removed;
 }

 function setProviderStatus(providerId,status){
  if(!STATUS_SET.has(status))throw extError('INVALID_PROVIDER_STATUS',`Invalid status: ${status}`);
  providerStates.set(providerId,status);
  for(const [id,spec] of entries){
   if(spec.providerId===providerId){
    entries.set(id,Object.freeze({...spec,providerStatus:status}));
   }
  }
  notify('provider-status',{providerId,status});
 }

 function getProviderStatus(providerId){
  return providerStates.get(providerId)||'ACTIVE';
 }

 function getApi(apiId){
  return entries.get(apiId)||null;
 }

 function getEffectivePolicy(apiId){
  const spec=entries.get(apiId);
  if(!spec)return null;
  if(spec.internalOnly)return toPolicyObject('00');
  return policies.get(apiId)||spec.defaultPolicy;
 }

 async function loadPolicies(){
  if(!storage||typeof storage.listApiPolicies!=='function')return;
  const rows=await storage.listApiPolicies(actorId);
  for(const row of rows){
   if(row?.apiId&&row?.policy){
    try{policies.set(row.apiId,toPolicyObject(row.policy));}catch{}
   }
  }
  policyRevision++;
  notify('policies-loaded',{count:rows.length,policyRevision});
 }

 async function setApiPolicy(apiId,policyInput){
  const started=performance.now();
  const spec=entries.get(apiId);
  if(!spec)throw extError('API_NOT_FOUND',`API not found: ${apiId}`);
  if(spec.internalOnly)throw extError('API_INTERNAL_ONLY',`Cannot override internal API policy: ${apiId}`);
  const normalized=toPolicyObject(policyInput);
  const hex=encodeHex(normalized);
  if(storage&&typeof storage.setApiPolicy==='function'){
   try{
    await storage.setApiPolicy(actorId,apiId,{policy:normalized,hex,updatedAt:new Date().toISOString()});
   }catch(err){
    emitAudit('EXT_POLICY_FAILED','ERROR',apiId,{taskId:'extension.policy'},err?.code||'STORAGE_UNAVAILABLE',performance.now()-started,'POLICY_PERSIST_FAILED');
    throw err;
   }
  }
  policies.set(apiId,normalized);
  policyRevision++;
  notify('policy-change',{apiId,hex,policyRevision});
  emitAudit('EXT_API_POLICY_UPDATED','SUCCESS',apiId,{taskId:'extension.policy'},null,performance.now()-started,'POLICY_UPDATED');
  return Object.freeze({apiId,policy:normalized,hex});
 }

 // PRD-42: applies to ALL non-internal registered APIs regardless of search filter.
 async function updateAllApiPolicies(policyInput){
  const started=performance.now();
  const normalized=toPolicyObject(policyInput);
  const hex=encodeHex(normalized);
  const targets=[];
  const records=[];
  const updatedAt=new Date().toISOString();
  for(const spec of entries.values()){
   if(spec.internalOnly||spec.reserved)continue;
   targets.push(spec.id);
   records.push({apiId:spec.id,policy:normalized,hex,updatedAt});
  }
  if(storage&&typeof storage.setAllApiPolicies==='function'){
   try{
    await storage.setAllApiPolicies(actorId,records);
   }catch(err){
    emitAudit('EXT_POLICY_FAILED','ERROR','*',{taskId:'extension.policy.batch'},err?.code||'STORAGE_UNAVAILABLE',performance.now()-started,'POLICY_BATCH_PERSIST_FAILED');
    throw err;
   }
  }
  for(const id of targets)policies.set(id,normalized);
  policyRevision++;
  notify('policy-batch',{count:targets.length,hex,policyRevision});
  emitAudit('EXT_API_POLICY_BATCH','SUCCESS','*',{taskId:'extension.policy.batch'},null,performance.now()-started,'POLICY_BATCH_UPDATED');
  return Object.freeze({updated:targets.length,apiIds:Object.freeze(targets),policy:normalized,hex});
 }

 function listApis({query='',component='',includeInternal=false,includeReserved=true,locale='zh'}={}){
  const q=String(query||'').trim().toLowerCase();
  const comp=String(component||'').trim().toLowerCase();
  const loc=typeof locale==='number'?LOCALES[locale]||'zh':locale;
  const out=[];
  for(const spec of entries.values()){
   if(spec.internalOnly&&!includeInternal)continue;
   if(spec.reserved&&!includeReserved)continue;
   if(comp&&spec.component.toLowerCase()!==comp)continue;
   const descText=localizeDesc(spec.description,loc);
   if(q){
    const hay=[spec.id,spec.component,spec.providerId,descText,...Object.values(typeof spec.description==='object'?spec.description:{})].join(' ').toLowerCase();
    if(!hay.includes(q))continue;
   }
   const policy=getEffectivePolicy(spec.id);
   out.push(Object.freeze({
    id:spec.id,
    version:spec.version,
    providerId:spec.providerId,
    providerStatus:spec.providerStatus,
    component:spec.component,
    operations:spec.operations,
    internalOnly:spec.internalOnly,
    reserved:spec.reserved,
    requiresConsent:spec.requiresConsent,
    description:spec.description,
    descriptionText:descText,
    inputSchema:spec.inputSchema,
    outputSchema:spec.outputSchema,
    errors:spec.errors,
    timeoutMs:spec.timeoutMs,
    policy,
    hex:encodeHex(policy),
    policyCode:encodePolicy(policy),
   }));
  }
  return out.sort((a,b)=>a.id.localeCompare(b.id));
 }

 function exportContracts(filter={}){
  const apis=listApis(filter).map(item=>({
   id:item.id,
   version:item.version,
   provider_id:item.providerId,
   provider_status:item.providerStatus,
   component:item.component,
   operations:[...item.operations],
   reserved:item.reserved,
   description:item.descriptionText,
   permission:{...item.policy},
   permission_hex:item.hex,
   permission_code:item.policyCode,
   contract:{
    method:'module.api.invoke',
    endpoint:item.id,
    api_version:item.version,
    input_schema:item.inputSchema,
    output_schema:item.outputSchema,
    errors:[...item.errors],
    timeout_ms:item.timeoutMs,
   },
  }));
  return {
   format:'cluster-extension-api-contracts-v1',
   schema_version:1,
   exported_at:new Date().toISOString(),
   query:String(filter.query||''),
   component:String(filter.component||''),
   record_count:apis.length,
   apis,
  };
 }

 async function dispatch(apiId,payload={},ctx={}){
  const started=performance.now();
  const operationId=typeof ctx.operationId==='string'&&ctx.operationId.trim()
   ?ctx.operationId.trim()
   :(typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():`op-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const auditCtx={...ctx,operationId};
  const spec=entries.get(apiId);
  if(!spec){
   emitAudit('EXT_API_ERROR','ERROR',String(apiId),auditCtx,'API_NOT_FOUND',performance.now()-started,'API_NOT_FOUND');
   throw extError('API_NOT_FOUND',`API not found: ${apiId}`);
  }
  if(spec.internalOnly&&!ctx.internal){
   emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'API_INTERNAL_ONLY',performance.now()-started,'API_INTERNAL_ONLY');
   throw extError('API_INTERNAL_ONLY',`API is internal only: ${apiId}`);
  }
  const status=providerStates.get(spec.providerId)||spec.providerStatus;
  if(status!=='ACTIVE'){
   emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'PROVIDER_UNAVAILABLE',performance.now()-started,'PROVIDER_UNAVAILABLE');
   throw extError('PROVIDER_UNAVAILABLE',`Provider ${spec.providerId} is ${status}`);
  }
  if(spec.reserved||typeof spec.handler!=='function'){
   emitAudit('EXT_API_ERROR','ERROR',apiId,auditCtx,'API_NOT_IMPLEMENTED',performance.now()-started,'API_NOT_IMPLEMENTED');
   throw extError('API_NOT_IMPLEMENTED',`API not implemented: ${apiId}`);
  }
  if(ctx.moduleId&&!ctx.internal){
   if(liveAuthorizer){
    try{
     const authInfo=await liveAuthorizer({apiId,moduleId:ctx.moduleId,ctx:auditCtx});
     if(authInfo&&typeof authInfo==='object'){
      if(authInfo.permissionRevision!==undefined)auditCtx.permissionRevision=authInfo.permissionRevision;
      if(authInfo.version!==undefined&&auditCtx.version===undefined)auditCtx.version=authInfo.version;
      if(authInfo.moduleInstallation!==undefined)auditCtx.moduleInstallation=authInfo.moduleInstallation;
     }
    }catch(err){
     const code=err?.code||'PERMISSION_DENIED';
     emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,code,performance.now()-started,code);
     throw err?.code?err:extError(code,err?.message||code);
    }
   }else{
    const granted=Array.isArray(ctx.grantedApis)?ctx.grantedApis:[];
    if(!granted.includes(apiId)){
     emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'MODULE_PERMISSION_NOT_GRANTED',performance.now()-started,'MODULE_PERMISSION_NOT_GRANTED');
     throw extError('MODULE_PERMISSION_NOT_GRANTED',`Module ${ctx.moduleId} is not granted ${apiId}`);
    }
   }
  }
  let modeSnapshot=null,authorizedPolicy=null;
  if(!ctx.internal){
   modeSnapshot=await readPermissionMode();
   let policy;
   const full=modeSnapshot.enabled&&fullEligible(spec);
   if(full)policy={R:'A',W:'A',X:'A',D:'A'};
   if(!full&&storage&&typeof storage.getApiPolicy==='function'){
    try{
     const stored=await storage.getApiPolicy(actorId,apiId);
     if(stored?.policy){
      const parsed=toPolicyObject(stored.policy);
      policies.set(apiId,parsed);
      policy=parsed;
     }
    }catch(err){
     const code=err?.code||'STORAGE_UNAVAILABLE';
     emitAudit('EXT_API_ERROR','ERROR',apiId,auditCtx,code,performance.now()-started,'POLICY_READ_FAILED');
     throw err?.code?err:extError(code,err?.message||code);
    }
   }
   if(!policy)policy=getEffectivePolicy(apiId);
   authorizedPolicy=policy;
   for(const op of spec.operations){
    const mode=policy[op];
    if(mode==='-'){
     emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'PERMISSION_DENIED',performance.now()-started,'POLICY_DENIED');
     throw extError('PERMISSION_DENIED',`Permission ${op} denied for ${apiId}`);
    }
    if((mode==='Q'||spec.requiresConsent)&&!ctx.consentApproved){
     if(typeof authorize!=='function'){
      emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'CONSENT_REQUIRED',performance.now()-started,'CONSENT_REQUIRED');
      throw extError('CONSENT_REQUIRED',`User consent required for ${apiId} (${op})`);
     }
     const allowed=await authorize({apiId,operation:op,moduleId:ctx.moduleId||null,description:spec.description,payload,signal:ctx.signal});
     if(!allowed){
      emitAudit('EXT_API_DENIED','DENIED',apiId,auditCtx,'PERMISSION_DENIED',performance.now()-started,'USER_REJECTED');
      throw extError('PERMISSION_DENIED',`User rejected ${apiId} (${op})`);
     }
    }
   }
  }
  try{
   if(spec.inputSchema)validateSchemaValue(spec.inputSchema,payload,'$');
  }catch(err){
   emitAudit('EXT_API_ERROR','ERROR',apiId,auditCtx,err.code||'INVALID_REQUEST',performance.now()-started,'SCHEMA_VALIDATION_FAILED');
   throw err;
  }
  const ledgerKey=`${ctx.moduleId||'host'}:${apiId}:${operationId}`;
  const prevOp=operationLedger.get(ledgerKey);
  const replayScope=JSON.stringify([auditCtx.sessionId,auditCtx.version,auditCtx.permissionRevision,auditCtx.moduleInstallation]);
  if(prevOp?.status==='COMMITTED'&&prevOp.replayScope===replayScope){
   emitAudit('EXT_API_DISPATCH','SUCCESS',apiId,auditCtx,null,performance.now()-started,'IDEMPOTENT_REPLAY');
   return prevOp.result;
  }
  const timeoutMs=Number.isInteger(ctx.timeoutMs)&&ctx.timeoutMs>0?Math.min(ctx.timeoutMs,spec.timeoutMs):spec.timeoutMs;
  if(ctx.signal?.aborted){
   throw extError('CANCELLED','Request aborted');
  }
  const isMutating=Boolean(spec.mutating)||spec.operations.some(op=>op==='W'||op==='D');
  recordLedger(ledgerKey,{status:'IN_FLIGHT',outcome:'IN_FLIGHT',updatedAt:Date.now()});
  let timer;
  let timedOut=false;
  const controller=new AbortController();
  const onAbort=()=>controller.abort(ctx.signal.reason);
  ctx.signal?.addEventListener('abort',onAbort,{once:true});
  const revalidateAccess=async()=>{
   controller.signal.throwIfAborted();
   if(ctx.internal)return;
   if(ctx.moduleId&&liveAuthorizer){
    const current=await liveAuthorizer({apiId,moduleId:ctx.moduleId,ctx:auditCtx});
    if(current?.moduleInstallation!==auditCtx.moduleInstallation)
     throw extError('SESSION_REVOKED','Module installation changed');
   }
   const currentMode=await readPermissionMode();
   if(currentMode.revision!==modeSnapshot.revision||currentMode.enabled!==modeSnapshot.enabled)throw extError('POLICY_CHANGED','Host permission mode changed');
   const full=currentMode.enabled&&fullEligible(spec);
   const stored=full?null:await storage?.getApiPolicy?.(actorId,apiId);
   const policy=full?{R:'A',W:'A',X:'A',D:'A'}:stored?.policy?toPolicyObject(stored.policy):getEffectivePolicy(apiId);
   if(spec.operations.some(op=>policy[op]==='-'||policy[op]!==authorizedPolicy[op]))throw extError('PERMISSION_DENIED','API permission revoked');
   controller.signal.throwIfAborted();
  };
  const handlerPromise=Promise.resolve().then(async()=>{await revalidateAccess();return spec.handler(payload,{...auditCtx,signal:controller.signal,apiId,revalidateAccess,fullPermission:modeSnapshot?.enabled===true&&fullEligible(spec)});});
  handlerPromise.then(res=>{
   if(timedOut&&isMutating){
    recordLedger(ledgerKey,{status:'LATE_COMMITTED',outcome:'LATE_COMMITTED',result:res,updatedAt:Date.now()});
    emitAudit('EXT_API_LATE_COMPLETION','WARN',apiId,auditCtx,'LATE_COMMITTED',performance.now()-started,'LATE_COMMITTED');
   }
  },()=>{});
  try{
   const result=await Promise.race([
    handlerPromise,
    new Promise((_,reject)=>{
     timer=setTimeout(()=>{
      timedOut=true;
      controller.abort();
      const outcome=isMutating?'UNKNOWN_OUTCOME':'ABORTED';
      const timeoutErr=extError('API_TIMEOUT',`API ${apiId} timed out after ${timeoutMs}ms`,{operationId,outcome,retryable:isMutating});
      timeoutErr.operationId=operationId;
      timeoutErr.outcome=outcome;
      reject(timeoutErr);
     },timeoutMs);
    }),
   ]);
   if(spec.outputSchema){
    try{validateSchemaValue(spec.outputSchema,result,'$result');}
    catch(err){throw extError('INVALID_RESPONSE',err.message,err.details);}
   }
   recordLedger(ledgerKey,{status:'COMMITTED',outcome:'COMMITTED',result,replayScope,updatedAt:Date.now()});
   emitAudit('EXT_API_DISPATCH','SUCCESS',apiId,auditCtx,null,performance.now()-started,'OK');
   return result;
  }catch(err){
   if(timedOut&&isMutating){
    recordLedger(ledgerKey,{status:'UNKNOWN_OUTCOME',outcome:'UNKNOWN_OUTCOME',errorCode:'API_TIMEOUT',updatedAt:Date.now()});
   }else{
    recordLedger(ledgerKey,{status:'FAILED',outcome:'FAILED',errorCode:ctx.signal?.aborted?'CANCELLED':(err?.code||'API_HANDLER_ERROR'),updatedAt:Date.now()});
   }
   const code=ctx.signal?.aborted?'CANCELLED':(err?.code||'API_HANDLER_ERROR');
   const reasonCode=timedOut&&isMutating?'UNKNOWN_OUTCOME':code;
   emitAudit('EXT_API_ERROR','ERROR',apiId,auditCtx,code,performance.now()-started,reasonCode);
   const outErr=err?.code?err:extError(code,err?.message||code);
   if(outErr.operationId===undefined)outErr.operationId=operationId;
   if(timedOut&&isMutating&&outErr.outcome===undefined)outErr.outcome='UNKNOWN_OUTCOME';
   throw outErr;
  }finally{
   clearTimeout(timer);
   ctx.signal?.removeEventListener('abort',onAbort);
  }
 }

 function subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}

 return Object.freeze({
  register,
  unregister,
  unregisterProvider,
  setProviderStatus,
  getProviderStatus,
  getApi,
  getEffectivePolicy,
  getPolicyRevision:()=>policyRevision,
  getOperationStatus,
  setAuthorizer,
  loadPolicies,
  setApiPolicy,
  updateAllApiPolicies,
  listApis,
  exportContracts,
  dispatch,
  subscribe,
 });
}

const d=(zh,en,fr,ja,es,hi)=>({zh,en,fr,ja,es,hi});

/**
 * Registers V1 minimal core APIs plus reserved future extension stubs (PRD-16).
 */
export function registerCoreExtensionApis(registry,adapters={}){
 const viewerSpec=(id,operations,description,inputSchema,outputSchema)=>{
  const resourceAccess=id==='viewer.open'||id==='viewer.edit';
  return {
   id,component:'Viewer',version:'1.0.0',operations,description,inputSchema,outputSchema,
   defaultPolicy:resourceAccess?'00':operations[0]==='R'?'08':'02',
   requiresConsent:resourceAccess,
   handler:async(payload,ctx)=>{
    if(!adapters.viewer)throw extError('PROVIDER_UNAVAILABLE','Viewer host unavailable');
    return adapters.viewer(id,payload,ctx);
   },
  };
 };
 const text={type:'string',minLength:1,maxLength:1024};
 const short={type:'string',minLength:1,maxLength:64};
 const object=(required,properties)=>({type:'object',required,properties,additionalProperties:false});
 const viewerDescriptor=object(['id','editable'],{id:short,editable:{type:'boolean'},htmlPreview:{type:'boolean'}});
 const opened=object(['sessionId','viewerId','editable'],{sessionId:short,viewerId:short,editable:{type:'boolean'}});
 const specs=[
  viewerSpec('viewer.list',['R'],d('列出內建檢視器','List built-in viewers','Lister les visionneuses intégrées','内蔵ビューアを一覧表示','Listar visores integrados','अंतर्निहित व्यूअर की सूची'),object([],{}),object(['viewers'],{viewers:{type:'array',items:viewerDescriptor}})),
  viewerSpec('viewer.resolve',['R'],d('依檔案資訊判定檢視器','Resolve a viewer from file metadata','Choisir une visionneuse selon les métadonnées','ファイル情報からビューアを選択','Elegir visor según los metadatos','फ़ाइल जानकारी से व्यूअर चुनें'),object(['name','size'],{name:text,size:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}}),object(['viewer'],{viewer:{type:['object','null'],required:viewerDescriptor.required,properties:viewerDescriptor.properties,additionalProperties:false}})),
  viewerSpec('viewer.capabilities',['R'],d('查詢檢視器能力','Get viewer capabilities','Consulter les capacités de la visionneuse','ビューアの機能を取得','Consultar capacidades del visor','व्यूअर की क्षमताएँ देखें'),object(['viewerId'],{viewerId:short}),viewerDescriptor),
  viewerSpec('viewer.open',['R'],d('開啟掛載文件的唯讀檢視器','Open a mounted file in a read-only viewer','Ouvrir un fichier monté en lecture seule','マウント済みファイルを読み取り専用で開く','Abrir un archivo montado en modo de solo lectura','माउंट की गई फ़ाइल केवल पढ़ने के लिए खोलें'),object(['resourceId'],{resourceId:text}),opened),
  viewerSpec('viewer.edit',['W'],d('開啟掛載文字文件編輯器','Open the editor for a mounted text file','Ouvrir un fichier texte monté dans l’éditeur','マウント済みテキストを編集する','Editar un archivo de texto montado','माउंट की गई टेक्स्ट फ़ाइल संपादित करें'),object(['resourceId'],{resourceId:text}),opened),
  viewerSpec('viewer.close',['X'],d('關閉本模組的檢視器工作階段','Close this module’s viewer session','Fermer la session de visionneuse du module','このモジュールのビューアを閉じる','Cerrar la sesión del visor del módulo','इस मॉड्यूल का व्यूअर सत्र बंद करें'),object(['sessionId'],{sessionId:short}),object(['closed'],{closed:{type:'boolean'}})),
  {
   id:'extension.self.info',version:'1.0.0',component:'UI',operations:['R'],defaultPolicy:'08',
   description:d('讀取目前模組基本資訊與狀態','Read current module metadata and status','Lire les informations du module courant','現在のモジュール情報を取得','Leer información del módulo actual','वर्तमान मॉड्यूल जानकारी पढ़ें'),
   inputSchema:{type:'object',additionalProperties:false},
   handler:async(_payload,ctx)=>adapters.selfInfo?adapters.selfInfo(ctx):{id:ctx.moduleId||null},
  },
  {
   id:'ui.sidebar.register',version:'1.0.0',component:'UI',operations:['X'],defaultPolicy:'02',
   description:d('註冊擴充模組側邊欄入口','Register extension sidebar entry','Enregistrer une entrée dans la barre latérale','拡張モジュールのサイドバー項目を登録','Registrar entrada en la barra lateral','साइडबार प्रविष्टि पंजीकृत करें'),
   inputSchema:{type:'object',properties:{title:{type:'string',maxLength:80},icon:{type:'string',maxLength:32}},additionalProperties:false},
   handler:async(payload,ctx)=>adapters.sidebarRegister?adapters.sidebarRegister(payload,ctx):{registered:true},
  },
  {
   id:'ui.panel.render',version:'1.0.0',component:'UI',operations:['X'],defaultPolicy:'02',
   description:d('渲染模組獨立主內容面板','Render extension main panel','Afficher le panneau indépendant du module','モジュール独自パネルを表示','Renderizar panel del módulo','मॉड्यूल पैनल दिखाएँ'),
   inputSchema:{type:'object',properties:{title:{type:'string',maxLength:80}},additionalProperties:false},
   handler:async(payload,ctx)=>adapters.panelRender?adapters.panelRender(payload,ctx):{rendered:true},
  },
  {
   id:'storage.local.read',version:'1.0.0',component:'Storage',operations:['R'],defaultPolicy:'08',
   description:d('讀取模組專屬 IndexedDB 資料','Read module-scoped IndexedDB data','Lire les données locales du module','モジュール専用のローカルデータを取得','Leer datos locales del módulo','मॉड्यूल स्थानीय डेटा पढ़ें'),
   inputSchema:{type:'object',required:['key'],properties:{key:{type:'string',maxLength:128}},additionalProperties:false},
   handler:async(payload,ctx)=>{
    if(!adapters.storageRead)throw extError('PROVIDER_UNAVAILABLE','Storage adapter unavailable');
    return adapters.storageRead(payload,ctx);
   },
  },
  {
   id:'storage.local.write',version:'1.0.0',component:'Storage',operations:['W'],defaultPolicy:'40',
   description:d('寫入模組專屬 IndexedDB 資料','Write module-scoped IndexedDB data','Écrire les données locales du module','モジュール専用のローカルデータを保存','Escribir datos locales del módulo','मॉड्यूल स्थानीय डेटा सहेजें'),
   inputSchema:{type:'object',required:['key','value'],properties:{key:{type:'string',maxLength:128},value:{}},additionalProperties:false},
   handler:async(payload,ctx)=>{
    if(!adapters.storageWrite)throw extError('PROVIDER_UNAVAILABLE','Storage adapter unavailable');
    return adapters.storageWrite(payload,ctx);
   },
  },
  {
   id:'storage.local.delete',version:'1.0.0',component:'Storage',operations:['D'],defaultPolicy:'10',
   description:d('刪除模組專屬 IndexedDB 資料','Delete module-scoped IndexedDB data','Supprimer les données locales du module','モジュール専用のローカルデータを削除','Eliminar datos locales del módulo','मॉड्यूल स्थानीय डेटा हटाएँ'),
   inputSchema:{type:'object',required:['key'],properties:{key:{type:'string',maxLength:128}},additionalProperties:false},
   handler:async(payload,ctx)=>{
    if(!adapters.storageDelete)throw extError('PROVIDER_UNAVAILABLE','Storage adapter unavailable');
    return adapters.storageDelete(payload,ctx);
   },
  },
  {
   id:'service.registry.list',version:'1.0.0',component:'Service',operations:['R'],defaultPolicy:'08',
   description:d('查詢已啟用模組提供的受控服務','List controlled services from enabled modules','Lister les services des modules activés','有効なモジュールのサービス一覧を取得','Listar servicios de módulos activos','सक्रिय मॉड्यूल सेवाओं की सूची'),
   inputSchema:{type:'object',additionalProperties:false},
   handler:async(_payload,ctx)=>adapters.serviceList?adapters.serviceList(ctx):{services:[]},
  },
  {
   id:'service.invoke',version:'1.0.0',component:'Service',operations:['X'],defaultPolicy:'20',
   description:d('調用已註冊的模組受控服務','Invoke a registered module service','Appeler un service de module enregistré','登録済みモジュールサービスを呼び出す','Invocar un servicio registrado','पंजीकृत मॉड्यूल सेवा चलाएँ'),
   inputSchema:{type:'object',required:['service'],properties:{service:{type:'string',maxLength:96},payload:{}},additionalProperties:false},
   handler:async(payload,ctx)=>{
    if(!adapters.serviceInvoke)throw extError('PROVIDER_UNAVAILABLE','Service runtime unavailable');
    return adapters.serviceInvoke(payload,ctx);
   },
  },
  {
   id:'wps.command.list',version:'1.0.0',component:'WPS',operations:['R'],defaultPolicy:'08',
   description:d('查詢已註冊的 WPS 與擴充命令','List registered WPS and extension commands','Lister les commandes WPS et extensions','WPS と拡張コマンドの一覧を取得','Listar comandos WPS y extensiones','WPS और एक्सटेंशन कमांड सूची'),
   inputSchema:{type:'object',additionalProperties:false},
   handler:async(_payload,ctx)=>adapters.wpsList?adapters.wpsList(ctx):{commands:[]},
  },
  {
   id:'wps.command.execute',version:'1.0.0',component:'WPS',operations:['X'],defaultPolicy:'20',
   description:d('透過既有 WPS Gateway 執行命令','Execute command via existing WPS Gateway','Exécuter une commande via la passerelle WPS','既存の WPS ゲートウェイでコマンドを実行','Ejecutar comando vía pasarela WPS','मौजूदा WPS गेटवे से कमांड चलाएँ'),
   inputSchema:{type:'object',required:['command'],properties:{command:{type:'string',maxLength:512}},additionalProperties:false},
   handler:async(payload,ctx)=>{
    if(!adapters.wpsExecute)throw extError('PROVIDER_UNAVAILABLE','WPS executor unavailable');
    return adapters.wpsExecute(payload,ctx);
   },
  },
  // Reserved future extension slots (PRD-16): visible in API catalog, return API_NOT_IMPLEMENTED.
  {
   id:'chat.message.read',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',reserved:true,
   description:d('預留接口：讀取授權範圍內的聊天訊息','Reserved slot: read authorized chat messages','Emplacement réservé : lire les messages autorisés','予約インターフェース：許可されたチャット取得','Ranura reservada: leer mensajes autorizados','आरक्षित इंटरफ़ेस: अधिकृत चैट संदेश पढ़ें'),
   inputSchema:{type:'object',properties:{roomId:{type:'string',maxLength:128}},additionalProperties:false},
  },
  {
   id:'note.graph.read',version:'1.0.0',component:'Note',operations:['R'],defaultPolicy:'00',reserved:true,
   description:d('預留接口：讀取授權心智圖節點資料','Reserved slot: read authorized mind-map graph','Emplacement réservé : lire le graphe de notes','予約インターフェース：ノートグラフ取得','Ranura reservada: leer grafo de notas','आरक्षित इंटरफ़ेस: नोट ग्राफ़ पढ़ें'),
   inputSchema:{type:'object',properties:{noteId:{type:'string',maxLength:128}},additionalProperties:false},
  },
  {
   id:'file.mount.list',version:'1.1.0',component:'File',operations:['R'],defaultPolicy:'00',
   description:d('分頁查詢已授權且可讀取的本地掛載根目錄','Page through authorized readable local mount roots','Lister par page les montages locaux autorisés','許可済みローカルマウントをページ単位で取得','Consultar montajes locales autorizados por página','अधिकृत स्थानीय माउंट पृष्ठों में पढ़ें'),
   inputSchema:{type:'object',properties:{cursor:{type:'string',maxLength:128},limit:{type:'integer',minimum:1,maximum:50}},additionalProperties:false},
   outputSchema:{type:'object',required:['items','nextCursor'],additionalProperties:false,properties:{
    items:{type:'array',maxItems:50,items:{type:'object',required:['id','name','kind'],additionalProperties:false,properties:{id:{type:'string'},name:{type:'string'},kind:{type:'string',enum:['file','directory']}}}},
    nextCursor:{type:['string','null']},
   }},
   handler:async(payload,ctx)=>{
    if(!adapters.mountList)throw extError('PROVIDER_UNAVAILABLE','Mount adapter unavailable');
    return adapters.mountList(payload,ctx);
   },
  },
  // Internal-only management contracts (never invocable by extensions).
  {
   id:'extension.install',version:'1.0.0',component:'System',operations:['W'],defaultPolicy:'00',internalOnly:true,
   description:d('內部管理 API：安裝擴充模組','Internal API: install extension','API interne : installer une extension','内部 API：拡張モジュールをインストール','API interna: instalar extensión','आंतरिक API: एक्सटेंशन इंस्टॉल करें'),
   inputSchema:{type:'object'},
  },
  {
   id:'extension.uninstall',version:'1.0.0',component:'System',operations:['D'],defaultPolicy:'00',internalOnly:true,
   description:d('內部管理 API：卸載擴充模組','Internal API: uninstall extension','API interne : désinstaller une extension','内部 API：拡張モジュールをアンインストール','API interna: desinstalar extensión','आंतरिक API: एक्सटेंशन अनइंस्टॉल करें'),
   inputSchema:{type:'object'},
  },
 ];
 for(const spec of specs)registry.register(spec);
 return registry;
}

// PRD 50 §4 formal Chat & AI Capability mAPI registration.
// Never exposes BYOK raw keys, raw IndexedDB, or provider management endpoints.
// Sensitive/mutating/paid operations default to deny ('00') or consent ('20').
export function registerChatAiExtensionApis(registry, adapters = {}) {
 const d=(zh,en,fr,ja,es,hi)=>({zh,en,fr,ja,es,hi});
 const requireHostActor=(ctx)=>{
  if(!ctx?.actorId)throw extError('PERMISSION_DENIED','Authenticated host actor required');
  return ctx.actorId;
 };
 const requireSvc=(key)=>{
  const fn=adapters[key];
  if(!fn)throw extError('PROVIDER_UNAVAILABLE',`${key} unavailable`);
  return fn;
 };
 const roomIdProp={type:'string',maxLength:128};
 const idProp={type:'string',maxLength:128};
 const specs=[];
 if(adapters.chatService){
  specs.push(
   {
    id:'chat.room.list',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',
    description:d('列出授權範圍內的聊天室','List authorized chat rooms','Lister les salons autorisés','許可されたチャットルーム一覧','Listar salas autorizadas','अधिकृत चैट रूम सूची'),
    inputSchema:{type:'object',properties:{limit:{type:'integer'},offset:{type:'integer'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').listRooms(p||{});},
   },
   {
    id:'chat.room.read',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',
    description:d('讀取單一授權聊天室中繼資料','Read authorized chat room metadata','Lire les métadonnées du salon','許可されたチャットルーム情報取得','Leer metadatos de sala autorizada','अधिकृत चैट रूम विवरण पढ़ें'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').readRoom(p);},
   },
   {
    id:'chat.room.create',version:'1.0.0',component:'Chat',operations:['W'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('建立新的聊天室','Create a new chat room','Créer un nouveau salon','新しいチャットルームを作成','Crear nueva sala de chat','नया चैट रूम बनाएँ'),
    inputSchema:{type:'object',properties:{name:{type:'string',maxLength:128},kind:{type:'string',maxLength:32}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').createRoom(p||{});},
   },
   {
    id:'chat.room.update',version:'1.0.0',component:'Chat',operations:['W'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('更新授權聊天室名稱','Update authorized chat room name','Mettre à jour le nom du salon','チャットルーム名を更新','Actualizar nombre de sala','चैट रूम नाम अपडेट करें'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp,name:{type:'string',maxLength:128}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').updateRoom(p);},
   },
   {
    id:'chat.room.delete',version:'1.0.0',component:'Chat',operations:['D'],defaultPolicy:'00',mutating:true,requiresConsent:true,
    description:d('刪除授權聊天室','Delete authorized chat room','Supprimer le salon autorisé','許可されたチャットルームを削除','Eliminar sala autorizada','अधिकृत चैट रूम हटाएँ'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').deleteRoom(p);},
   },
   {
    id:'chat.message.list',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',
    description:d('分頁讀取聊天室訊息','List messages in an authorized room','Lister les messages du salon','ルーム内のメッセージを一覧取得','Listar mensajes de la sala','रूम के संदेश सूचीबद्ध करें'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp,limit:{type:'integer'},offset:{type:'integer'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').listMessages(p);},
   },
   {
    // Upgrades reserved chat.message.read@1.0.0 cleanly via minor version bump.
    id:'chat.message.read',version:'1.1.0',component:'Chat',operations:['R'],defaultPolicy:'00',reserved:false,
    description:d('讀取授權範圍內的單筆聊天訊息','Read an authorized chat message','Lire un message de chat autorisé','許可されたチャットメッセージを取得','Leer mensaje de chat autorizado','अधिकृत चैट संदेश पढ़ें'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp,messageId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').readMessage(p);},
   },
   {
    id:'chat.message.send',version:'1.0.0',component:'Chat',operations:['W'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('新增使用者訊息（不直接觸發付費模型）','Append user message without paid inference','Ajouter un message sans appel IA payant','課金推論なしでメッセージを追加','Agregar mensaje sin inferencia paga','सशुल्क मॉडल के बिना संदेश भेजें'),
    inputSchema:{type:'object',required:['roomId','text'],properties:{roomId:roomIdProp,text:{type:'string',maxLength:32768}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').sendMessage(p);},
   },
   {
    id:'chat.message.update',version:'1.0.0',component:'Chat',operations:['W'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('更新授權訊息內容或收藏狀態','Update authorized message content or favorite','Mettre à jour un message autorisé','許可されたメッセージを更新','Actualizar mensaje autorizado','अधिकृत संदेश अपडेट करें'),
    inputSchema:{type:'object',required:['roomId','messageId'],properties:{roomId:roomIdProp,messageId:idProp,text:{type:'string',maxLength:32768},favorite:{type:'boolean'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').updateMessage(p);},
   },
   {
    id:'chat.message.delete',version:'1.0.0',component:'Chat',operations:['D'],defaultPolicy:'00',mutating:true,requiresConsent:true,
    description:d('刪除授權聊天訊息','Delete authorized chat message','Supprimer le message autorisé','許可されたメッセージを削除','Eliminar mensaje autorizado','अधिकृत संदेश हटाएँ'),
    inputSchema:{type:'object',required:['roomId','messageId'],properties:{roomId:roomIdProp,messageId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').deleteMessage(p);},
   },
   {
    id:'chat.attachment.list',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',
    description:d('列出聊天室附件中繼資料','List room attachment metadata','Lister les métadonnées des pièces jointes','添付ファイル一覧を取得','Listar metadatos de adjuntos','अटैचमेंट सूची देखें'),
    inputSchema:{type:'object',required:['roomId'],properties:{roomId:roomIdProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').listAttachments(p);},
   },
   {
    id:'chat.attachment.read',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',
    description:d('分塊讀取授權附件（不含金鑰）','Read authorized attachment chunk','Lire un fragment de pièce jointe','許可された添付データを分割取得','Leer fragmento de adjunto autorizado','अधिकृत अटैचमेंट भाग पढ़ें'),
    inputSchema:{type:'object',required:['roomId','fileId'],properties:{roomId:roomIdProp,fileId:idProp,offset:{type:'integer'},length:{type:'integer'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').readAttachment(p);},
   },
   {
    id:'chat.history.export',version:'1.0.0',component:'Chat',operations:['R'],defaultPolicy:'00',requiresConsent:true,
    description:d('匯出授權聊天歷史（受大小限制）','Export authorized chat history','Exporter l’historique de chat autorisé','許可された履歴をエクスポート','Exportar historial de chat autorizado','अधिकृत चैट इतिहास निर्यात करें'),
    inputSchema:{type:'object',properties:{roomId:roomIdProp,format:{type:'string',maxLength:32}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').exportHistory(p||{});},
   },
   {
    id:'chat.history.import',version:'1.0.0',component:'Chat',operations:['W'],defaultPolicy:'00',mutating:true,requiresConsent:true,
    description:d('匯入聊天歷史封裝檔','Import chat history archive','Importer une archive d’historique','チャット履歴をインポート','Importar archivo de historial','चैट इतिहास आयात करें'),
    inputSchema:{type:'object',properties:{format:{type:'string',maxLength:32},bundleRef:{type:'string',maxLength:128}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('chatService').importHistory(p||{});},
   },
  );
 }
 if(adapters.aiService){
  specs.push(
   {
    id:'ai.document.select',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('選擇本機文件','Select local documents','Sélectionner des documents locaux','ローカル文書を選択','Seleccionar documentos locales','स्थानीय दस्तावेज़ चुनें'),
    inputSchema:{type:'object',additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').selectDocuments(p,ctx);},
   },
   {
    id:'ai.document.search',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('搜尋本機文件','Search a local document','Rechercher dans un document local','ローカル文書を検索','Buscar en un documento local','स्थानीय दस्तावेज़ में खोजें'),
    inputSchema:{type:'object',required:['documentId','query'],properties:{documentId:idProp,query:{type:'string',minLength:1,maxLength:256}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').searchDocument(p,ctx);},
   },
   {
    id:'ai.document.release',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'00',mutating:true,
    description:d('釋放本機文件引用','Release a local document reference','Libérer une référence locale','ローカル文書の参照を解放','Liberar referencia local','स्थानीय दस्तावेज़ का संदर्भ हटाएँ'),
    inputSchema:{type:'object',required:['documentId'],properties:{documentId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').releaseDocument(p,ctx);},
   },
   {
    id:'ai.task.submit',version:'1.1.0',component:'AI',operations:['X'],defaultPolicy:'00',mutating:true,requiresConsent:true,
    description:d('非阻塞提交 AI 任務並立即回傳 taskId','Submit AI task asynchronously and return taskId','Soumettre une tâche IA et retourner taskId','AIタスクを非同期送信してtaskIdを返す','Enviar tarea IA y devolver taskId','AI कार्य भेजें और taskId पाएँ'),
    inputSchema:{type:'object',required:['roomId','idempotencyKey','messages'],properties:{roomId:roomIdProp,idempotencyKey:idProp,model:{type:'string',maxLength:32},modelId:{type:'string',maxLength:128},modelProfileRef:idProp,profileLevel:{type:'string',maxLength:16},messages:{type:'array'},tools:{type:'boolean'},background:{type:'boolean'},backgroundConsent:{type:'boolean'},documentMode:{type:'string',enum:['local','cloud']},
      documents:{type:'array',minItems:1,maxItems:4,items:{type:'object',required:['documentId'],properties:{
       documentId:idProp,query:{type:'string',minLength:1,maxLength:256},page:{type:'integer',minimum:1},
       offset:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:8192}
      },additionalProperties:false}}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').submitTask(p,ctx);},
   },
   {
    id:'ai.task.status',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('查詢 AI 任務權威狀態','Get authoritative AI task status','Consulter l’état de la tâche IA','AIタスクの権威状態を取得','Consultar estado de tarea IA','AI कार्य स्थिति देखें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').taskStatus(p,ctx);},
   },
   {
    id:'ai.task.pause',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('於安全邊界暫停 AI 任務','Pause AI task at safe boundary','Mettre en pause la tâche IA','安全な境界でAIタスクを一時停止','Pausar tarea IA','AI कार्य रोकें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').pauseTask(p,ctx);},
   },
   {
    id:'ai.task.resume',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('自安全檢查點恢復 AI 任務','Resume AI task from safe checkpoint','Reprendre la tâche IA','安全なチェックポイントから再開','Reanudar tarea IA','AI कार्य फिर शुरू करें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').resumeTask(p,ctx);},
   },
   {
    id:'ai.task.cancel',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('取消指定 AI 任務','Cancel authorized AI task','Annuler la tâche IA','許可されたAIタスクをキャンセル','Cancelar tarea IA','AI कार्य रद्द करें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').cancelTask(p,ctx);},
   },
   {
    id:'ai.task.inject',version:'1.0.0',component:'AI',operations:['W'],defaultPolicy:'20',mutating:true,requiresConsent:true,
    description:d('向執行中任務排入去重補充需求','Queue deduplicated follow-up for active task','Injecter une instruction dédupliquée','実行中タスクへ追加指示を投入','Encolar seguimiento deduplicado','सक्रिय कार्य में अनुवर्ती जोड़ें'),
    inputSchema:{type:'object',required:['taskId','idempotencyKey','text'],properties:{taskId:idProp,idempotencyKey:idProp,text:{type:'string',maxLength:8192}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').injectTask(p,ctx);},
   },
   {
    id:'ai.task.events',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('依 cursor 分頁讀取有序任務事件','Read ordered AI task events by cursor','Lire les événements ordonnés par curseur','カーソルでAIタスクイベント取得','Leer eventos ordenados por cursor','कर्सर द्वारा AI कार्य ईवेंट पढ़ें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp,afterSeq:{type:'integer'},limit:{type:'integer'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').taskEvents(p,ctx);},
   },
   {
    id:'ai.task.result',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('讀取已完成 AI 任務結果與用量','Read AI task final result and usage','Lire le résultat et l’usage IA','AIタスク結果と使用量を取得','Leer resultado y uso de tarea IA','AI कार्य परिणाम और उपयोग पढ़ें'),
    inputSchema:{type:'object',required:['taskId'],properties:{taskId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').taskResult(p,ctx);},
   },
   ...(typeof adapters.aiService.requestModel==='function'?[{
    id:'ai.model.request',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'00',mutating:true,requiresConsent:true,
    description:d('使用自帶一次性金鑰向 OpenAI 發出純文字模型請求（付費；不啟用 Agent 或工具）','Send a pure text model request using a one-shot OpenAI BYOK key (paid; no Agent or tools)','Envoyer une requête de modèle texte avec sa propre clé OpenAI à usage unique (payant, sans agent ni outils)','一度限りのOpenAI BYOKキーで純粋なテキストモデルを呼び出す（有料、Agent・ツールなし）','Solicitar un modelo de texto con clave propia OpenAI de un solo uso (de pago, sin agente ni herramientas)','एक बार उपयोग वाली अपनी OpenAI कुंजी से शुद्ध पाठ मॉडल अनुरोध (सशुल्क, एजेंट या उपकरण नहीं)'),
    inputSchema:pureModelInputSchema,outputSchema:pureModelOutputSchema,
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').requestModel(p,ctx);},
   }]:[]),
   {
    id:'ai.model.list',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('列出可用 AI 模型（不含憑證）','List available AI models without credentials','Lister les modèles IA disponibles','利用可能なAIモデル一覧','Listar modelos IA disponibles','उपलब्ध AI मॉडल सूची'),
    inputSchema:{type:'object',additionalProperties:false},
    handler:async(_p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').listModels({actorId:ctx.actorId,signal:ctx.signal});},
   },
   {
    id:'ai.model.capabilities',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('查詢模型能力旗標與精確計數支援','Read model capabilities and exact token count flag','Lire les capacités du modèle','モデル能力を取得','Leer capacidades del modelo','मॉडल क्षमताएँ पढ़ें'),
    inputSchema:{type:'object',required:['modelId'],properties:{modelId:idProp,providerId:idProp},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').modelCapabilities(p,{actorId:ctx.actorId,signal:ctx.signal});},
   },
   {
    id:'ai.model.verify',version:'1.0.0',component:'AI',operations:['X'],defaultPolicy:'00',requiresConsent:true,
    description:d('驗證模型可用性（可能產生少量請求）','Verify model availability (may incur request cost)','Vérifier la disponibilité du modèle','モデルの利用可否を確認','Verificar disponibilidad del modelo','मॉडल उपलब्धता सत्यापित करें'),
    inputSchema:{type:'object',required:['modelId'],properties:{modelId:idProp,model:{type:'string',maxLength:32}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').verifyModel(p,ctx);},
   },
   {
    id:'ai.profile.resolve',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('解析有效 AI Profile 上限快照','Resolve effective AI profile limits snapshot','Résoudre les limites effectives du profil IA','有効なAIプロファイル上限を取得','Resolver límites efectivos del perfil IA','प्रभावी AI प्रोफ़ाइल सीमाएँ हल करें'),
    inputSchema:{type:'object',properties:{profileLevel:{type:'string',maxLength:16}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').resolveProfile(p||{},{actorId:ctx.actorId});},
   },
   {
    id:'ai.usage.read',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('讀取模組 AI 任務用量','Read module AI task usage','Lire l’usage des tâches IA du module','モジュールのAIタスク使用量を取得','Leer uso de tareas IA del módulo','मॉड्यूल के AI कार्य का उपयोग पढ़ें'),
    inputSchema:{type:'object',properties:{taskId:idProp,limit:{type:'integer'}},additionalProperties:false},
    handler:async(p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').readUsage(p||{},ctx);},
   },
   {
    id:'ai.quota.read',version:'1.0.0',component:'AI',operations:['R'],defaultPolicy:'00',
    description:d('讀取本帳號每日 Token 配額狀態','Read actor daily token quota','Lire le quota quotidien de jetons','日次トークンクォータを取得','Leer cuota diaria de tokens','दैनिक टोकन कोटा पढ़ें'),
    inputSchema:{type:'object',additionalProperties:false},
    handler:async(_p,ctx)=>{requireHostActor(ctx);return requireSvc('aiService').readQuota(ctx);},
   },
  );
 }
 for(const spec of specs)registry.register(spec);
 return registry;
}
