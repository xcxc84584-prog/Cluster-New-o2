// S1 (PRD-02, PRD-03, PRD-04, PRD-05): Unified Plugin Gateway for CLI, Chat, and MCP.
// Enforces command parsing, actor/room/task scope, RWXD + consent authorization,
// resource & quota accounting, cancellation, and normalized execution contracts.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError,createLogTransmitter} from '../artifact/text-security.mjs';
import {defaultPluginRegistry} from './registry.mjs';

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
 // Try 3-token path first (e.g., `web http get`, `web model_server calibrate`), then 2-token path (`imagine generate`).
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
  throw createLocatedError('PLUGIN_UNKNOWN_COMMAND','modules/plugin-core/gateway.mjs:parsePluginCommand',`Unknown plugin command: ${tokens.slice(0,2).map(t=>t.value).join(' ')}`);
 }
 const params=Object.create(null);
 const allowed=new Set([...spec.required,...spec.optional]);
 for(let i=depth;i<tokens.length;i+=2){
  const flag=tokens[i],val=tokens[i+1];
  if(!flag||flag.quoted||!flag.value.startsWith('--')){
   throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand',`Invalid flag token: ${flag?.value}`);
  }
  const key=flag.value.slice(2);
  if(!allowed.has(key)||!val||(!val.quoted&&val.value.startsWith('--'))||Object.hasOwn(params,key)){
   throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand',`Invalid or duplicate flag --${key}`);
  }
  params[key]=val.value;
 }
 for(const req of spec.required){
  if(!Object.hasOwn(params,req)||params[req]===''){
   throw createLocatedError('PLUGIN_INVALID_ARGUMENTS','modules/plugin-core/gateway.mjs:parsePluginCommand',`Missing required flag --${req}`);
  }
 }
 // Reject large inline Base64 directly inside CLI command arguments (PRD-03).
 for(const [k,v] of Object.entries(params)){
  if(v.length>1024&&/^(?:data:image\/|[A-Za-z0-9+/]{1024,})/.test(v)){
   throw createLocatedError('PLUGIN_INLINE_BINARY_REJECTED','modules/plugin-core/gateway.mjs:parsePluginCommand',`Large Base64 payload not allowed in --${k}; pass a reference instead`);
  }
 }
 return Object.freeze({spec,params:Object.freeze(params)});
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
 error=null,
}){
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
  error_code:error?.code??null,
  error:error?{code:error.code,location:error.location??null,reason:error.reason??error.code}:null,
 };
 // Guard against accidentally returning huge inline Base64 blobs in tool result JSON.
 const encoded=JSON.stringify(normalized);
 if(encoded.length>512*1024&&/data:image\/[^;]+;base64,/.test(encoded)){
  throw createLocatedError('PLUGIN_RESULT_TOO_LARGE','modules/plugin-core/gateway.mjs:normalizePluginResult','Tool result must return a result_ref instead of large inline Base64');
 }
 return normalized;
}

/**
 * Create the unified Plugin Gateway shared by CLI, Chat, and MCP.
 */
export function createPluginGateway({
 registry=defaultPluginRegistry,
 handlers={},
 authorize=async()=>true,
 audit=()=>true,
 quota=null,
 now=Date.now,
}={}){
 const transmitter=createLogTransmitter({pluginId:'plugin-gateway',sink:audit,now});

 return Object.freeze({
  registry,
  async dispatch(input){
   const started=now();
   const operationId='op_'+crypto.randomUUID().replaceAll('-','');
   const taskId=typeof input?.taskId==='string'&&IDENT.test(input.taskId)?input.taskId:'task_'+crypto.randomUUID().replaceAll('-','');
   let spec=null,params=null;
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
     attributes:{source:input.source,room_id:input.roomId??null,rwxd:spec.rwxd},
    });

    // Enforce RWXD + mount/consent authorization (never trust model-supplied flags).
    const ctx=Object.freeze({
     source:input.source,
     actorId:input.actorId,
     roomId:input.roomId??null,
     taskId,
     operationId,
     agentSession:input.agentSession??null,
     commandId:spec.id,
     plugin:spec.plugin,
     action:spec.action,
     rwxd:spec.rwxd,
     requiresConsent:spec.requiresConsent,
     params,
    });
    const permitted=await authorize(ctx);
    if(permitted!==true){
     const code=typeof permitted==='string'?permitted:'PLUGIN_PERMISSION_DENIED';
     throw createLocatedError(code,'modules/plugin-core/gateway.mjs:dispatch',`Authorization denied for ${spec.path}`);
    }
    if(input.signal?.aborted){
     throw createLocatedError('PLUGIN_CANCELLED','modules/plugin-core/gateway.mjs:dispatch','Task cancelled after authorization');
    }

    // Reserve quota if configured (PRD-05: retries must not double-bill successful outputs).
    if(quota&&typeof quota.check==='function'){
     await quota.check(ctx);
    }

    const handler=handlers[spec.plugin];
    if(typeof handler!=='function'){
     throw createLocatedError('PLUGIN_UNAVAILABLE','modules/plugin-core/gateway.mjs:dispatch',`No handler registered for plugin ${spec.plugin}`);
    }

    const progressEmit=evt=>{
     try{input.onProgress?.({task_id:taskId,operation_id:operationId,plugin:spec.plugin,action:spec.action,...evt});}catch{}
    };

    const output=await handler({
     spec,
     params,
     payload:input.payload??null,
     context:ctx,
     signal:input.signal??null,
     onProgress:progressEmit,
     limits:IMAGINE_WEB_POLICY,
    });

    if(quota&&typeof quota.record==='function'&&output?.usage){
     await quota.record(ctx,output.usage);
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
     message:`Completed ${spec.path}`,
    });
    return normalized;
   }catch(err){
    const code=err?.code||err?.artifactCode||'PLUGIN_EXECUTION_FAILED';
    const location=err?.location||'modules/plugin-core/gateway.mjs:dispatch';
    const cancelled=code==='PLUGIN_CANCELLED'||input?.signal?.aborted;
    const finalCode=cancelled?'PLUGIN_CANCELLED':code;
    transmitter.error(finalCode,location,err?.message||finalCode,{
     category:'EC',
     event_type:'TASK_END',
     plugin_id:spec?.plugin||'plugin-gateway',
     task_id:spec?.action||'unknown',
     operation_id:operationId,
     actor_id:input?.actorId??null,
     status:cancelled?'CANCELLED':'ERROR',
     duration_ms:Math.max(0,now()-started),
    });
    return normalizePluginResult({
     taskId,
     operationId,
     plugin:spec?.plugin??'unknown',
     action:spec?.action??'unknown',
     phase:cancelled?'CANCELLED':'FAILED',
     status:cancelled?'CANCELLED':'ERROR',
     error:{code:finalCode,location,reason:err?.message||finalCode},
    });
   }
  },
 });
}
