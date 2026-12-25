// S1 (PRD-01, PRD-02, PRD-03, PRD-05): Unified Fail-Closed Plugin Gateway for CLI, Chat, and MCP.
// Enforces:
// - Explicit authorization hook (fails closed with PLUGIN_AUTH_NOT_CONFIGURED if omitted)
// - Safe per-task authorization snapshot cache invalidated on permissionVersion changes
// - Idempotent quota reserve / settle / release lifecycle (no double-charging on retries)
// - Structured execution trace (entry -> registry -> gateway -> provider -> result_ref)
// - Explicit PLUGIN_UNAVAILABLE when a handler is absent or disabled
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError,createLogTransmitter} from '../artifact/text-security.mjs';
import {defaultPluginRegistry} from './registry.mjs';
import {sanitizeStreamDiagnostic} from '../imagine/stream-diagnostic.mjs';

const SOURCES=new Set(['cli','chat','mcp','web']);
const IDENT=/^[A-Za-z0-9_.:@-]{1,180}$/;
const MAX_COMMAND_CHARS=2048;

function tokenizeCommand(input){
 if(typeof input!=='string'||!input.trim()||input.length>MAX_COMMAND_CHARS||/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(input)){
  throw createLocatedError('PLUGIN_INVALID_COMMAND','modules/plugin-core/gateway.mjs:tokenizeCommand','Invalid or oversized plugin command');
 }
 const out=[];
 let i=0;
 while(i<input.length){
  if(/[ \t]/.test(input[i])){i++;continue;}
  const quote=input[i]==='"'||input[i]==="'"?input[i++]:null;
  let value='';
  if(quote){
   for(;i<input.length&&input[i]!==quote;i++){
    if(input[i]==='\\'&&input[i+1]===quote)i++;
    value+=input[i];
   }
   if(input[i++]!==quote||(i<input.length&&!/[ \t]/.test(input[i]))){
    throw createLocatedError('PLUGIN_INVALID_COMMAND','modules/plugin-core/gateway.mjs:tokenizeCommand','Unterminated quoted argument');
   }
  }else{
   for(;i<input.length&&!/[ \t]/.test(input[i]);i++){
    if(/["'\\;|&<>]/.test(input[i])){
     throw createLocatedError('PLUGIN_INVALID_COMMAND','modules/plugin-core/gateway.mjs:tokenizeCommand','Disallowed shell metacharacter in command');
    }
    value+=input[i];
   }
  }
  out.push({value,quoted:Boolean(quote)});
  if(out.length>32)throw createLocatedError('PLUGIN_INVALID_COMMAND','modules/plugin-core/gateway.mjs:tokenizeCommand','Too many command tokens');
 }
 return out;
}

/**
 * Parse and validate an `imagine ...` or `web ...` command against the shared registry.
 */
export function parsePluginCommand(input,registry=defaultPluginRegistry){
 const tokens=tokenizeCommand(input);
 if(tokens.length<2||tokens[0].quoted)throw createLocatedError('PLUGIN_INVALID_COMMAND','modules/plugin-core/gateway.mjs:parsePluginCommand','Missing plugin command');
 let depth=2;
 let spec=null;
 if(tokens.length>=3&&!tokens[1].quoted&&!tokens[2].quoted){
  spec=registry.resolve(tokens.slice(0,3).map(t=>t.value).join(' '));
  if(spec)depth=3;
 }
 if(!spec&&!tokens[1].quoted){
  spec=registry.resolve(tokens.slice(0,2).map(t=>t.value).join(' '));
 }
 if(!spec){
  throw createLocatedError('PLUGIN_UNKNOWN_COMMAND','modules/plugin-core/gateway.mjs:parsePluginCommand','Unknown plugin command');
 }
 const params=Object.create(null);
 const allowed=new Set([...spec.required,...spec.optional]);
 for(let i=depth;i<tokens.length;i+=2){
  const flag=tokens[i],val=tokens[i+1];
  if(!flag||flag.quoted||!flag.value.startsWith('--')){
   throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand','Invalid flag token',null,{command:spec.path,diagnostic:{command:spec.path,schema_version:spec.version??1,reason_code:'INVALID_FLAG_TOKEN',invalid_fields:[],expected_types:{flag:'--name value'}}});
  }
  const key=flag.value.slice(2).slice(0,48);
  if(!allowed.has(key)||!val||(!val.quoted&&val.value.startsWith('--'))||Object.hasOwn(params,key)){
   const reason=!allowed.has(key)?'UNKNOWN_FLAG':Object.hasOwn(params,key)?'DUPLICATE_FLAG':'MISSING_FLAG_VALUE';
   throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand','Invalid or duplicate flag',null,{command:spec.path,...(!val&&spec.required.includes(key)?{missing:[key]}:{}),diagnostic:{command:spec.path,schema_version:spec.version??1,reason_code:reason,invalid_fields:[key],missing:!val&&spec.required.includes(key)?[key]:[],expected_types:Object.fromEntries([key].map(k=>[k,'string']))}});
  }
  params[key]=val.value;
 }
 const missing=spec.required.filter(req=>!Object.hasOwn(params,req)||params[req]==='');
 if(missing.length)throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand','Missing required flags',null,{command:spec.path,missing,diagnostic:{command:spec.path,schema_version:spec.version??1,reason_code:'MISSING_REQUIRED_FLAGS',missing,invalid_fields:[],expected_types:Object.fromEntries(missing.map(k=>[k,'non-empty string']))}});

 for(const [k,v] of Object.entries(params)){
  if(v.length>1024&&/^(?:data:image\/|[A-Za-z0-9+/]{1024,})/.test(v)){
   throw createLocatedError('PLUGIN_INLINE_BINARY_REJECTED','modules/plugin-core/gateway.mjs:parsePluginCommand',`Large Base64 payload not allowed in --${k}; pass a reference instead`);
  }
 }
 return Object.freeze({spec,params:Object.freeze(params)});
}

const safeErrorCode=value=>typeof value==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(value)?value:'PLUGIN_EXECUTION_FAILED';
function safePluginError(error){
 if(!error)return null;
 const code=safeErrorCode(error.code);
 const spec=defaultPluginRegistry.resolve(error.command);
 const missing=spec&&Array.isArray(error.missing)?error.missing.filter(k=>spec.required.includes(k)):null;
 const location=typeof error.location==='string'&&/^modules\/[a-z0-9/_-]+\.(mjs|js)(?::[A-Za-z0-9_.-]+)?$/.test(error.location)?error.location:null;
 // Provider exceptions and invalid arguments can contain credentials or full
 // URLs. Never copy raw exception text into model/RPC outputs or audit logs.
 const raw=error.diagnostic||error;
 // Only typed, bounded Imagine diagnostic fields survive the gateway. Never
 // copy arbitrary upstream reason text, URLs, or unrecognized model IDs.
 const stage=/^(PREFLIGHT|PROVIDER_RESOLUTION|PROVIDER_REQUEST|PROVIDER_RESPONSE|PUBLISH)$/.test(raw.stage||'')?raw.stage:null;
 const imageCode=code.startsWith('IMAGINE_');
 const imageDiag=imageCode&&stage?{
  error_code:code,stage,module:location?.split(':')[0]??null,
  provider:raw.provider==='openai'?'openai':null,
  model:IMAGINE_WEB_POLICY.imagineModels.includes(raw.model)?raw.model:null,
  retryable:false,
  ...(typeof raw.reason_code==='string'&&/^[A-Z_]{1,64}$/.test(raw.reason_code)?{reason_code:raw.reason_code}:{}),
  ...(typeof raw.provider_request_submitted==='boolean'?{provider_request_submitted:raw.provider_request_submitted}:{}),
  ...(sanitizeStreamDiagnostic(raw)||{}),
 }:{};
 const imageHints={
  IMAGINE_PROVIDER_NOT_CONFIGURED:'Bind a personal ModelServer API key.',
  IMAGINE_MODEL_UNSUPPORTED:'Select a supported image model, not a Chat model.',
  IMAGINE_AUTH_FAILED:'Verify API key access to the image model.',
  IMAGINE_BUDGET_EXCEEDED:'Shared-model allowance cannot pay for image generation; check BYOK and resource limits.',
  IMAGINE_PROVIDER_TIMEOUT:'Provider outcome may be unknown; do not retry automatically.',
  IMAGINE_QUOTA_EXCEEDED:'Check image provider quota and billing.',
  IMAGINE_INVALID_ARGUMENTS:'Verify size, quality, format, count and model.',
 };
 const reason=missing?.length?'Missing required flags: '+missing.map(k=>'--'+k).join(', '):
  /PROVIDER_UNAVAILABLE$|PROBE_UNAVAILABLE$/.test(code)?'Configure the required provider before retrying.':code;
 return {code,location,reason,...imageDiag,...(imageCode?{repair_hint:imageHints[code]||reason}:{}),...(spec?{command:spec.path}:{}),...(missing?.length?{missing}:{} )};
}

/**
 * Validate normalized execution contract (PRD-03).
 */
export function normalizePluginResult({
 taskId,
 operationId,
 plugin,
 action,
 phase='DONE',
 status='SUCCESS',
 progress=null,
 resultRef=null,
 summary=null,
 usage=null,
 trace=null,
 error=null,
}){
 const diagnostic=safePluginError(error);
 const normalized={
  task_id:taskId,
  operation_id:operationId,
  plugin,
  action,
  phase,
  status,
  progress:progress?{done:progress.done??null,total:progress.total??null,unit:progress.unit??null}:null,
  result_ref:resultRef,
  summary:summary??null,
  usage:usage??null,
  ...(trace?{trace:Object.freeze(trace.slice(0,16))}:{}),
  error_code:diagnostic?.code??null,
  error:diagnostic,
 };
 const encoded=JSON.stringify(normalized);
 if(encoded.length>512*1024&&/data:image\/[^;]+;base64,/.test(encoded)){
  throw createLocatedError('PLUGIN_RESULT_TOO_LARGE','modules/plugin-core/gateway.mjs:normalizePluginResult','Tool result must return a result_ref instead of large inline Base64');
 }
 return normalized;
}

/**
 * Create the unified Fail-Closed Plugin Gateway shared by CLI, Chat, and MCP.
 */
export function createPluginGateway({
 registry=defaultPluginRegistry,
 handlers={},
 authorize=null,
 getPermissionVersion=()=>1,
 audit=()=>true,
 quota=null,
 now=Date.now,
}={}){
 const transmitter=createLogTransmitter({pluginId:'plugin-gateway',sink:audit,now});
 // Per-task authorization snapshot cache (PRD-03 perf). Invalidated on permissionVersion change.
 const authCache=new Map();
 let authHits=0,authMisses=0;
 // Idempotent quota settlement tracking (PRD-03: retries never double-charge).
 const settledQuotaKeys=new Set();

 function resourceKeyFor(params){
  return params?.['source-ref']||params?.url||params?.id||'room';
 }

 return Object.freeze({
  registry,
  getAuthStats:()=>Object.freeze({hits:authHits,misses:authMisses,cached_entries:authCache.size}),
  clearAuthCache:()=>authCache.clear(),
  async dispatch(input){
   const started=now();
   const operationId='op_'+crypto.randomUUID().replaceAll('-','');
   const taskId=typeof input?.taskId==='string'&&IDENT.test(input.taskId)?input.taskId:'task_'+crypto.randomUUID().replaceAll('-','');
   const trace=['entry'];
   const scope=input?.collabScope;
   const scopeFields=scope?{chain_id:'CHAT_V2',chain_run_id:taskId,trace_id:scope.treeId,parent_span_id:scope.modelRunId}: {chain_id:input?.source==='chat'?'CHAT_V2':null,chain_run_id:taskId};
   const scopeAttrs=scope?{tree_id:scope.treeId,agent_id:scope.agentId,parent_agent_id:scope.parentAgentId,collab_task_id:scope.taskId}:{};
   let spec=null,params=null,quotaReservedKey=null,quotaReservation=null;
   try{
    if(!input||!SOURCES.has(input.source)||typeof input.actorId!=='string'||!input.actorId){
     throw createLocatedError('PLUGIN_INVALID_REQUEST','modules/plugin-core/gateway.mjs:dispatch','Missing valid source or actorId');
    }
    if(input.source==='mcp'&&!input.agentSession){
     throw createLocatedError('PLUGIN_INVALID_REQUEST','modules/plugin-core/gateway.mjs:dispatch','MCP calls require a verified agentSession');
    }
    if(input.roomId!=null&&(typeof input.roomId!=='string'||!IDENT.test(input.roomId))){
     throw createLocatedError('PLUGIN_INVALID_REQUEST','modules/plugin-core/gateway.mjs:dispatch','Invalid roomId');
    }
    if(input.signal?.aborted){
     throw createLocatedError('PLUGIN_CANCELLED','modules/plugin-core/gateway.mjs:dispatch','Task cancelled before execution');
    }
    const parsed=parsePluginCommand(input.command,registry);
    spec=parsed.spec;
    params=parsed.params;
    if(input.source==='mcp'&&!input.roomId&&!spec.sources?.mcp)throw createLocatedError('PLUGIN_MCP_UNAVAILABLE','modules/plugin-core/gateway.mjs:dispatch');
    if(spec.required.includes('body-ref')&&(!input.payload||!Object.hasOwn(input.payload,'body'))||spec.required.includes('config-ref')&&(!input.payload||typeof input.payload!=='object'||Array.isArray(input.payload)))throw createLocatedError('PLUGIN_PAYLOAD_REQUIRED','modules/plugin-core/gateway.mjs:dispatch');
    trace.push('registry');

    transmitter.emit({
     category:'EC',
     event_type:'TASK_START',
     plugin_id:spec.plugin,
     task_id:spec.action,
     operation_id:operationId,
     actor_id:input.actorId,
     session_id:input.agentSession??null,
     status:'STARTED',
     message:`Dispatch ${spec.path} (${input.source})`,
     ...scopeFields,attributes:{source:input.source,room_id:input.roomId??null,rwxd:spec.rwxd,...scopeAttrs},
    });

    // Fail closed if no explicit authorize hook is configured (PRD-03).
    if(typeof authorize!=='function'){
     throw createLocatedError('PLUGIN_AUTH_NOT_CONFIGURED','modules/plugin-core/gateway.mjs:dispatch','Explicit authorize hook is required (fail-closed)');
    }

    const permVersion=input.permissionVersion??getPermissionVersion(input.actorId);
    const resourceKey=resourceKeyFor(params);
    const ctx=Object.freeze({
     source:input.source,
     actorId:input.actorId,
     roomId:input.roomId??null,
     taskId,
     operationId,
     callId:input.callId??null,
     agentSession:input.agentSession??null,
     commandId:spec.id,
     plugin:spec.plugin,
     action:spec.action,
     rwxd:spec.rwxd,
     requiresConsent:spec.requiresConsent,
     permissionVersion:permVersion,
     resourceKey,
     idempotencyKey:input.idempotencyKey??null,
     signal:input.signal??null,
     params,collabScope:input.collabScope??null,
    });

    // Reuse authorization snapshot strictly within the same task + actor + permissionVersion
    // for non-consent read operations; consent/mutating actions always re-verify live.
    const cacheable=!spec.requiresConsent&&spec.rwxd==='R';
    const authCacheKey=`${taskId}:${input.actorId}:${permVersion}:${spec.id}:${resourceKey}`;
    let permitted;
    if(cacheable&&authCache.has(authCacheKey)){
     authHits++;
     permitted=authCache.get(authCacheKey);
    }else{
     authMisses++;
     permitted=await authorize(ctx);
     if(cacheable&&permitted===true){
      authCache.set(authCacheKey,true);
      if(authCache.size>256)authCache.delete(authCache.keys().next().value);
     }
    }
    const guard=typeof permitted==='function'?permitted:()=>true;
    if(permitted!==true&&typeof permitted!=='function'){
     const code=typeof permitted==='string'?permitted:'PLUGIN_PERMISSION_DENIED';
     throw createLocatedError(code,'modules/plugin-core/gateway.mjs:dispatch',`Authorization denied for ${spec.path}`);
    }
    guard();input.onAuthorized?.(guard);
    trace.push('gateway');

    if(input.signal?.aborted){
     throw createLocatedError('PLUGIN_CANCELLED','modules/plugin-core/gateway.mjs:dispatch','Task cancelled after authorization');
    }

    // Check handler availability before reserving quota (explicit PLUGIN_UNAVAILABLE).
    const handler=handlers[spec.plugin];
    if(typeof handler!=='function'){
     throw createLocatedError('PLUGIN_UNAVAILABLE','modules/plugin-core/gateway.mjs:dispatch',`No handler registered for plugin ${spec.plugin}`);
    }

    // Idempotent quota lifecycle: reserve -> settle / release.
    const idemKey=input.idempotencyKey?`${input.actorId}:${spec.id}:${input.idempotencyKey}`:null;
    if(quota){
     if(typeof quota.reserve==='function'){
      quotaReservation=await quota.reserve(ctx);
      quotaReservedKey=idemKey||operationId;
     }else if(typeof quota.check==='function'){
      await quota.check(ctx);
     }
    }

    const progressEmit=evt=>{
     guard();
     try{input.onProgress?.({task_id:taskId,operation_id:operationId,plugin:spec.plugin,action:spec.action,started_at:started,...evt});}catch{}
    };

    await input.verifyExecution?.();guard();trace.push('provider');
    const output=await handler({
     spec,
     params,
     payload:input.payload??null,
     context:ctx,
     signal:input.signal??null,
     onProgress:progressEmit,
     limits:IMAGINE_WEB_POLICY,
    });

    await input.verifyExecution?.();guard();
    if(output?.result_ref)trace.push(`result_ref:${output.result_ref}`);

    // Idempotent settlement: never double-bill a retried idempotencyKey.
    if(quota){
     const settleKey=idemKey||operationId;
     if(!settledQuotaKeys.has(settleKey)){
      if(output?.status==='ERROR'||output?.status==='CANCELLED'){
       if(typeof quota.release==='function')await quota.release(ctx,quotaReservation,output?.error?.code||output.status);
      }else{
       if(typeof quota.settle==='function')await quota.settle(ctx,quotaReservation,output?.usage??null);
       else if(typeof quota.record==='function'&&output?.usage)await quota.record(ctx,output.usage);
       if(idemKey){
        settledQuotaKeys.add(idemKey);
        if(settledQuotaKeys.size>1024)settledQuotaKeys.delete(settledQuotaKeys.values().next().value);
       }
      }
      quotaReservedKey=null;
     }
    }

    const normalized=normalizePluginResult({
     taskId,
     operationId,
     plugin:spec.plugin,
     action:spec.action,
     phase:output?.phase??'DONE',
     status:output?.status??'SUCCESS',
     progress:output?.progress??null,
     resultRef:output?.result_ref??null,
     summary:output?.summary??null,
     usage:output?.usage??null,
     trace,
     error:output?.error??null,
    });

    transmitter.emit({
     category:'EC',
     event_type:'TASK_END',
     plugin_id:spec.plugin,
     task_id:spec.action,
     operation_id:operationId,
     actor_id:input.actorId,
     session_id:input.agentSession??null,
     status:normalized.status,
     duration_ms:Math.max(0,now()-started),
     error_code:normalized.error_code,
     message:`Completed ${spec.path}`,...scopeFields,attributes:scopeAttrs,
    });
    return normalized;
   }catch(err){
    if(quotaReservedKey&&quota&&typeof quota.release==='function'){
     try{await quota.release({actorId:input?.actorId,commandId:spec?.id,operationId},quotaReservation,err?.code||'ERROR');}catch{}
    }
    const code=safeErrorCode(err?.code||err?.artifactCode);
    const location=err?.location||'modules/plugin-core/gateway.mjs:dispatch';
    const cancelled=code==='PLUGIN_CANCELLED'||input?.signal?.aborted;
    const finalCode=cancelled?'PLUGIN_CANCELLED':code;
    const diagnostic=safePluginError({code:finalCode,location,command:spec?.path||err?.command,missing:err?.missing,diagnostic:err?.diagnostic});
    transmitter.error(finalCode,diagnostic.location||'modules/plugin-core/gateway.mjs:dispatch',diagnostic.reason,{
     category:'EC',
     event_type:'TASK_END',
     plugin_id:spec?.plugin||'plugin-gateway',
     task_id:spec?.action||'unknown',
     operation_id:operationId,
     actor_id:input?.actorId??null,
     status:cancelled?'CANCELLED':'ERROR',
     duration_ms:Math.max(0,now()-started),...scopeFields,attributes:{...scopeAttrs,...(diagnostic.reason_code?{reason_code:diagnostic.reason_code}:{}),...(finalCode.startsWith('IMAGINE_')?sanitizeStreamDiagnostic(diagnostic)||{}:{})},
    });
    return normalizePluginResult({
     taskId,
     operationId,
     plugin:spec?.plugin??'unknown',
     action:spec?.action??'unknown',
     phase:cancelled?'CANCELLED':'FAILED',
     status:cancelled?'CANCELLED':'ERROR',
     trace,
     error:diagnostic,
    });
   }
  },
 });
}
