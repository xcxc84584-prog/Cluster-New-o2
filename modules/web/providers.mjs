// S5 (PRD-21..PRD-25): Default Web Provider Catalog, `web model_server` store,
// controlled calibration state machine, reproducible diagnostics, and rollback safety.
import {createLocatedError} from '../artifact/text-security.mjs';
import {assertSafeHttpUrl,safeFetch} from './ssrf.mjs';
import {NATIVE_PROTOCOLS,executeNativeWebSearch,probeNativeWebSearch} from './native-search.mjs';

export const DEFAULT_WEB_PROVIDERS=Object.freeze([
 Object.freeze({
  id:'openai-web-search',
  kind:'NATIVE_WEB_TOOL',
  provider:'openai',
  protocol:'openai_responses',
  toolName:'web_search',
  schemaVersion:2,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,citations:true,sources:true,domains:true}),
  requestSchema:Object.freeze({type:'web_search',protocol:'openai_responses',queryField:'input'}),
  responseSchema:Object.freeze({resultsPath:'output',titleField:'title',urlField:'url',snippetField:'snippet'}),
 }),
 Object.freeze({
  id:'anthropic-web-search',
  kind:'NATIVE_WEB_TOOL',
  provider:'anthropic',
  protocol:'anthropic_messages',
  toolName:'web_search_20250305',
  schemaVersion:2,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,citations:true,maxUses:true,domains:true}),
  requestSchema:Object.freeze({type:'web_search_20250305',protocol:'anthropic_messages',queryField:'messages'}),
  responseSchema:Object.freeze({resultsPath:'content',titleField:'title',urlField:'url',snippetField:'cited_text'}),
 }),
 Object.freeze({
  id:'gemini-google-search',
  kind:'NATIVE_WEB_TOOL',
  provider:'google',
  protocol:'gemini_generate_content',
  toolName:'google_search',
  schemaVersion:2,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,grounding:true,citations:true}),
  requestSchema:Object.freeze({type:'google_search',protocol:'gemini_generate_content',queryField:'contents'}),
  responseSchema:Object.freeze({resultsPath:'candidates.0.groundingMetadata.groundingChunks',titleField:'title',urlField:'uri',snippetField:'snippet'}),
 }),
 Object.freeze({
  id:'external-search-api',
  kind:'EXTERNAL_SEARCH_API',
  provider:'custom_http',
  toolName:'http_search',
  schemaVersion:1,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,pagination:true,locale:true}),
  requestSchema:Object.freeze({method:'GET',queryParam:'q'}),
  responseSchema:Object.freeze({resultsPath:'results',titleField:'title',urlField:'url',snippetField:'snippet'}),
 }),
]);

const SECRET_FIELDS=new Set(['apikey','api_key','token','secret','authorization','bearer','x-api-key','x-goog-api-key','x-auth-token']);

function stripSecrets(obj){
 if(!obj||typeof obj!=='object')return obj;
 if(Array.isArray(obj))return obj.map(stripSecrets);
 const out={};
 for(const [k,v] of Object.entries(obj)){
  if(SECRET_FIELDS.has(String(k).toLowerCase()))continue;
  out[k]=stripSecrets(v);
 }
 return out;
}

function validateConfigShape(cfg){
 if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)){
  throw createLocatedError('WEB_INVALID_CONFIG','modules/web/providers.mjs:validateConfigShape','Config must be a plain object');
 }
 if(typeof cfg.id!=='string'||!/^[a-z0-9._-]{2,64}$/i.test(cfg.id)){
  throw createLocatedError('WEB_INVALID_CONFIG','modules/web/providers.mjs:validateConfigShape','Invalid model_server id');
 }
 if(typeof cfg.toolName!=='string'||!cfg.toolName.trim()){
  throw createLocatedError('WEB_INVALID_CONFIG','modules/web/providers.mjs:validateConfigShape','toolName is required');
 }
 if(!cfg.requestSchema||typeof cfg.requestSchema!=='object'||!cfg.responseSchema||typeof cfg.responseSchema!=='object'){
  throw createLocatedError('WEB_INVALID_CONFIG','modules/web/providers.mjs:validateConfigShape','requestSchema and responseSchema must be objects');
 }
 if(cfg.protocol!==undefined&&cfg.kind==='NATIVE_WEB_TOOL'&&!NATIVE_PROTOCOLS.includes(cfg.protocol)){
  throw createLocatedError('WEB_NATIVE_UNSUPPORTED_PROTOCOL','modules/web/providers.mjs:validateConfigShape',`Unsupported native protocol: ${String(cfg.protocol)}`);
 }
 if(cfg.endpoint!==undefined&&cfg.endpoint!==null&&cfg.endpoint!==''){
  const parsed=assertSafeHttpUrl(String(cfg.endpoint));
  if(parsed.protocol!=='https:'){
   throw createLocatedError('WEB_UNSAFE_PROTOCOL','modules/web/providers.mjs:validateConfigShape','Custom endpoint must use HTTPS');
  }
 }
}

/**
 * PRD-04 / PRD-22 / PRD-25: Versioned model_server config store with actor isolation,
 * optional persistent storage, CAS versioning, rollback history, write-time secret
 * stripping, and lightweight cross-tab invalidation callbacks (signal-only, no secrets).
 */
export function createModelServerStore({
 defaults=DEFAULT_WEB_PROVIDERS,
 storage=null,
 namespace='cluster:model-servers:v1',
 onInvalidate=null,
 now=Date.now,
}={}){
 const defaultMap=new Map(defaults.map(d=>[d.id,structuredClone(d)]));
 const overrides=new Map(); // `${actorId}:${id}` -> { version, active, lastGood, calibrationDraft, history, updatedAt }
 const hasPersistentStorage=Boolean(storage&&typeof storage.getItem==='function'&&typeof storage.setItem==='function');

 const key=(actorId,id)=>`${actorId}:${id}`;
 const baseFor=id=>defaultMap.get(id)||null;

 function persist(){
  if(!hasPersistentStorage)return;
  const entries=[];
  for(const [k,v] of overrides.entries()){
   entries.push([k,{
    version:v.version,
    active:stripSecrets(v.active),
    lastGood:v.lastGood?{version:v.lastGood.version,config:stripSecrets(v.lastGood.config)}:null,
    calibrationDraft:v.calibrationDraft?stripSecrets(v.calibrationDraft):null,
    history:(v.history||[]).map(h=>({version:h.version,config:stripSecrets(h.config)})),
    updatedAt:v.updatedAt??null,
   }]);
  }
  storage.setItem(namespace,JSON.stringify({schema:1,entries}));
 }

 function hydrate(){
  if(!hasPersistentStorage)return;
  try{
   const raw=storage.getItem(namespace);
   if(!raw)return;
   const parsed=JSON.parse(raw);
   if(parsed?.schema!==1||!Array.isArray(parsed.entries))return;
   for(const pair of parsed.entries){
    if(Array.isArray(pair)&&typeof pair[0]==='string'&&pair[1]&&typeof pair[1]==='object'){
     overrides.set(pair[0],{
      version:Number(pair[1].version)||0,
      active:stripSecrets(pair[1].active),
      lastGood:pair[1].lastGood?{version:Number(pair[1].lastGood.version)||0,config:stripSecrets(pair[1].lastGood.config)}:null,
      calibrationDraft:pair[1].calibrationDraft?stripSecrets(pair[1].calibrationDraft):null,
      history:Array.isArray(pair[1].history)?pair[1].history.map(h=>({version:Number(h.version)||0,config:stripSecrets(h.config)})):[],
      updatedAt:pair[1].updatedAt??null,
     });
    }
   }
  }catch{/* Ignore corrupt local cache; defaults remain safe. */}
 }

 function notify(id,version){
  if(typeof onInvalidate==='function'){
   try{onInvalidate(Object.freeze({kind:'model_server',id,version}));}catch{}
  }
 }

 hydrate();

 function getRecord(actorId,id){
  const rec=overrides.get(key(actorId,id));
  if(rec)return rec;
  const def=baseFor(id);
  if(!def)return null;
  return {version:0,active:structuredClone(def),lastGood:null,calibrationDraft:null,history:[]};
 }

 return Object.freeze({
  hasPersistentStorage,
  reload(){
   overrides.clear();
   hydrate();
  },
  list(actorId){
   const ids=new Set(defaultMap.keys());
   for(const k of overrides.keys()){
    if(k.startsWith(`${actorId}:`))ids.add(k.slice(actorId.length+1));
   }
   return Object.freeze([...ids].map(id=>{
    const rec=getRecord(actorId,id);
    return Object.freeze({...stripSecrets(rec.active),version:rec.version,has_last_good:Boolean(rec.lastGood)});
   }));
  },
  inspect(actorId,id){
   const rec=getRecord(actorId,id);
   if(!rec)throw createLocatedError('WEB_PROVIDER_NOT_FOUND','modules/web/providers.mjs:inspect',`Unknown model_server ${id}`);
   return Object.freeze({
    version:rec.version,
    config:stripSecrets(rec.active),
    last_good_version:rec.lastGood?.version??null,
    has_calibration_draft:Boolean(rec.calibrationDraft),
    updated_at:rec.updatedAt??null,
   });
  },
  set(actorId,id,patch,{ifVersion=null}={}){
   const current=getRecord(actorId,id);
   if(!current)throw createLocatedError('WEB_PROVIDER_NOT_FOUND','modules/web/providers.mjs:set',`Unknown model_server ${id}`);
   if(ifVersion!==null&&ifVersion!==undefined&&Number(ifVersion)!==current.version){
    throw createLocatedError('WEB_CONFIG_VERSION_CONFLICT','modules/web/providers.mjs:set',`Expected version ${ifVersion}, actual ${current.version}`);
   }
   // Strip secrets at write time so API keys never enter store, history, or persistence.
   const sanitizedPatch=stripSecrets(structuredClone(patch));
   const merged=stripSecrets({...structuredClone(current.active),...sanitizedPatch,id});
   validateConfigShape(merged);
   const nextVersion=current.version+1;
   const nextRec={
    version:nextVersion,
    active:merged,
    lastGood:current.version>0?{version:current.version,config:stripSecrets(structuredClone(current.active))}:current.lastGood,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:stripSecrets(structuredClone(current.active))}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   };
   overrides.set(key(actorId,id),nextRec);
   persist();
   notify(id,nextVersion);
   return this.inspect(actorId,id);
  },
  reset(actorId,id,{ifVersion=null}={}){
   const current=getRecord(actorId,id);
   if(!current)throw createLocatedError('WEB_PROVIDER_NOT_FOUND','modules/web/providers.mjs:reset',`Unknown model_server ${id}`);
   if(ifVersion!==null&&ifVersion!==undefined&&Number(ifVersion)!==current.version){
    throw createLocatedError('WEB_CONFIG_VERSION_CONFLICT','modules/web/providers.mjs:reset',`Expected version ${ifVersion}, actual ${current.version}`);
   }
   const def=baseFor(id);
   if(!def){
    overrides.delete(key(actorId,id));
    persist();
    notify(id,0);
    return Object.freeze({id,reset:true,version:0});
   }
   const nextVersion=current.version+1;
   overrides.set(key(actorId,id),{
    version:nextVersion,
    active:structuredClone(def),
    lastGood:current.lastGood,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:stripSecrets(structuredClone(current.active))}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   });
   persist();
   notify(id,nextVersion);
   return this.inspect(actorId,id);
  },
  exportConfig(actorId,id){
   const info=this.inspect(actorId,id);
   return Object.freeze({schema:1,version:info.version,config:stripSecrets(info.config)});
  },
  importConfig(actorId,imported,{ifVersion=null}={}){
   if(!imported||typeof imported!=='object'||!imported.config)throw createLocatedError('WEB_INVALID_CONFIG','modules/web/providers.mjs:importConfig','Import payload must include config');
   validateConfigShape(imported.config);
   const id=imported.config.id;
   const current=getRecord(actorId,id);
   if(current&&ifVersion!==null&&ifVersion!==undefined&&Number(ifVersion)!==current.version){
    throw createLocatedError('WEB_CONFIG_VERSION_CONFLICT','modules/web/providers.mjs:importConfig',`Expected version ${ifVersion}, actual ${current.version}`);
   }
   const sanitized=stripSecrets(imported.config);
   const nextVersion=(current?.version??0)+1;
   overrides.set(key(actorId,id),{
    version:nextVersion,
    active:sanitized,
    lastGood:current?{version:current.version,config:stripSecrets(structuredClone(current.active))}:null,
    calibrationDraft:null,
    history:current?[...current.history,{version:current.version,config:stripSecrets(structuredClone(current.active))}].slice(-10):[],
    updatedAt:new Date(now()).toISOString(),
   });
   persist();
   notify(id,nextVersion);
   return this.inspect(actorId,id);
  },
  saveCalibrationDraft(actorId,id,draft){
   const current=getRecord(actorId,id);
   if(!current)throw createLocatedError('WEB_PROVIDER_NOT_FOUND','modules/web/providers.mjs:saveCalibrationDraft',`Unknown model_server ${id}`);
   current.calibrationDraft=stripSecrets(structuredClone(draft));
   overrides.set(key(actorId,id),current);
   persist();
  },
  rollback(actorId,id){
   const current=getRecord(actorId,id);
   if(!current||!current.lastGood){
    throw createLocatedError('WEB_NO_ROLLBACK_TARGET','modules/web/providers.mjs:rollback','No previous valid configuration to roll back to');
   }
   const nextVersion=current.version+1;
   overrides.set(key(actorId,id),{
    version:nextVersion,
    active:stripSecrets(structuredClone(current.lastGood.config)),
    lastGood:null,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:stripSecrets(structuredClone(current.active))}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   });
   persist();
   notify(id,nextVersion);
   return this.inspect(actorId,id);
  },
 });
}

/**
 * PRD-23: Autonomous calibration workflow.
 * Never overwrites active valid configuration on failure.
 */
export async function calibrateModelServer({
 store,
 actorId,
 id,
 probe,
 apply=false,
 dryRun=false,
 ifVersion=null,
 onProgress=()=>{},
 signal=null,
 traceId=null,
}){
 onProgress({phase:'LOADING_DEFAULT',state:'running'});
 const current=store.inspect(actorId,id);
 const stages=[];
 try{
  onProgress({phase:'VALIDATING_SCHEMA',state:'running'});
  validateConfigShape(current.config);
  stages.push({stage:'VALIDATING_SCHEMA',ok:true});

  if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/web/providers.mjs:calibrateModelServer','Calibration cancelled');
  if(dryRun){
   if(current.config.kind==='NATIVE_WEB_TOOL'||NATIVE_PROTOCOLS.includes(current.config.protocol)){
    const dry=await probeNativeWebSearch({
     mode:'custom',modelServerStore:store,actorId,id,dryRun:true,traceId,signal,
    });
    stages.push({stage:'DRY_RUN_VALIDATED',ok:true});
    return Object.freeze({
     status:'SUCCESS',
     stage:'DONE',
     dry_run:true,
     schema_valid:true,
     live_probe_ok:false,
     applied:false,
     provider:dry.provider,
     protocol:dry.protocol,
     model:dry.model,
     capability:dry.capability,
     request_preview:dry.request_preview,
     stages:Object.freeze(stages),
    });
   }
   stages.push({stage:'DRY_RUN_VALIDATED',ok:true});
   return Object.freeze({
    status:'SUCCESS',
    stage:'DONE',
    dry_run:true,
    schema_valid:true,
    live_probe_ok:false,
    applied:false,
    provider:current.config.provider,
    stages:Object.freeze(stages),
   });
  }

  onProgress({phase:'PROBING_PROVIDER',state:'running'});
  if(typeof probe!=='function'){
   throw createLocatedError('WEB_PROBE_UNAVAILABLE','modules/web/providers.mjs:calibrateModelServer','Provider probe hook is unavailable');
  }
  const probeResult=await probe(current.config,signal);
  stages.push({stage:'PROBING_PROVIDER',ok:Boolean(probeResult?.ok),error_code:probeResult?.error_code??null});
  if(!probeResult?.ok){
   const errCode=probeResult?.error_code||'WEB_CALIBRATION_FAILED';
   const hints={
    AUTH_FAILED:'Verify API key is configured on the server/trusted execution host (never in exported config)',
    WEB_PROVIDER_AUTH_FAILED:'Verify API key is configured on the server/trusted execution host (never in exported config)',
    RATE_LIMITED:'Wait for provider rate-limit reset before retrying calibration',
    WEB_PROVIDER_RATE_LIMITED:'Wait for provider rate-limit reset before retrying calibration',
    UNSUPPORTED_TOOL:'Check toolName matches the provider capability schema',
    WEB_NATIVE_TOOL_REJECTED:'Check toolName matches the provider capability schema',
    WEB_NATIVE_UNSUPPORTED_MODEL:'Select a model verified to support native web search',
    WEB_NATIVE_UNSUPPORTED_PROTOCOL:'Verify the configured native web search protocol',
    INVALID_RESPONSE_SCHEMA:'Inspect raw provider response and adjust responseSchema.resultsPath',
    WEB_NATIVE_INVALID_RESPONSE:'Inspect raw provider response format',
   };
   return Object.freeze({
    status:'ERROR',
    stage:'PROBING_PROVIDER',
    provider:current.config.provider,
    protocol:current.config.protocol??null,
    model:current.config.model??null,
    retryable:Boolean(probeResult?.retryable??/RATE_LIMITED/.test(errCode)),
    location:'modules/web/providers.mjs:calibrateModelServer',
    repair_hint:probeResult?.repair_hint||hints[errCode]||'Inspect provider endpoint, credentials, and network egress policy',
    schema_valid:true,
    live_probe_ok:false,
    applied:false,
    error_code:errCode,
    stages:Object.freeze(stages),
   });
  }

  onProgress({phase:'ANALYZING_RESPONSE',state:'running'});
  const proposedPatch={
   configured:true,
   status:'READY',
   ...(probeResult.detectedToolName?{toolName:probeResult.detectedToolName}:{}),
   ...(probeResult.detectedResponseSchema?{responseSchema:probeResult.detectedResponseSchema}:{}),
  };
  stages.push({stage:'ANALYZING_RESPONSE',ok:true});

  onProgress({phase:'PROPOSING_MAPPING',state:'running'});
  store.saveCalibrationDraft(actorId,id,{proposedPatch,evidence:stripSecrets(probeResult.evidence||{})});
  stages.push({stage:'PROPOSING_MAPPING',ok:true});

  let appliedVersion=null;
  if(apply){
   onProgress({phase:'APPLYING_ON_CONFIRMATION',state:'running'});
   const updated=store.set(actorId,id,proposedPatch,{ifVersion:ifVersion??current.version});
   appliedVersion=updated.version;
   stages.push({stage:'APPLYING_ON_CONFIRMATION',ok:true});
  }

  return Object.freeze({
   status:'SUCCESS',
   stage:'DONE',
   schema_valid:true,
   live_probe_ok:true,
   applied:Boolean(apply),
   applied_version:appliedVersion,
   proposed_patch:proposedPatch,
   stages:Object.freeze(stages),
  });
 }catch(err){
  return Object.freeze({
   status:'ERROR',
   stage:err?.diagnostic?.stage||stages.at(-1)?.stage||'LOADING_DEFAULT',
   provider:current.config.provider,
   protocol:current.config.protocol??null,
   model:current.config.model??null,
   retryable:Boolean(err?.diagnostic?.retryable??false),
   location:err?.location||'modules/web/providers.mjs:calibrateModelServer',
   repair_hint:err?.diagnostic?.repair_hint||'Verify provider configuration schema and probe hook availability',
   schema_valid:stages.some(s=>s.stage==='VALIDATING_SCHEMA'&&s.ok),
   live_probe_ok:false,
   applied:false,
   error_code:err?.code||'WEB_CALIBRATION_FAILED',
   reason:err?.message||'Calibration failed',
   stages:Object.freeze(stages),
  });
 }
}

/**
 * PRD-24: Reproducible diagnostic test for a configured model_server.
 */
export async function testModelServer({store,actorId,id,query='cluster test',runner,dryRun=false,signal=null,now=Date.now,traceId=null}){
 const started=now();
 const info=store.inspect(actorId,id);
 if(dryRun){
  try{
   validateConfigShape(info.config);
   if(info.config.kind==='NATIVE_WEB_TOOL'||NATIVE_PROTOCOLS.includes(info.config.protocol)){
    const dry=await probeNativeWebSearch({mode:'custom',modelServerStore:store,actorId,id,dryRun:true,traceId,signal});
    return Object.freeze({
     status:'SUCCESS',
     dry_run:true,
     id,
     provider:dry.provider,
     protocol:dry.protocol,
     model:dry.model,
     tool:info.config.toolName,
     capability:dry.capability,
     request_preview:dry.request_preview,
     duration_ms:Math.max(0,now()-started),
     error_code:null,
    });
   }
   return Object.freeze({
    status:'SUCCESS',dry_run:true,id,provider:info.config.provider,tool:info.config.toolName,
    duration_ms:Math.max(0,now()-started),error_code:null,
   });
  }catch(err){
   return Object.freeze({
    status:'ERROR',dry_run:true,id,provider:info.config.provider,protocol:info.config.protocol??null,
    model:info.config.model??null,tool:info.config.toolName,retryable:false,
    error_code:err?.code||'WEB_CALIBRATION_FAILED',
    location:err?.location||'modules/web/providers.mjs:testModelServer',
    repair_hint:err?.diagnostic?.repair_hint||err?.message||'Inspect provider configuration',
    duration_ms:Math.max(0,now()-started),
   });
  }
 }
 if(typeof runner!=='function'){
  return Object.freeze({
   status:'ERROR',
   id,
   provider:info.config.provider,
   protocol:info.config.protocol??null,
   model:info.config.model??null,
   tool:info.config.toolName,
   retryable:false,
   error_code:'WEB_UNSUPPORTED_TOOL',
   location:'modules/web/providers.mjs:testModelServer',
   suggestion:'Configure a provider runner before testing',
   repair_hint:'Pass a real Search or Native Web Tool runner into the plugin host',
   duration_ms:Math.max(0,now()-started),
  });
 }
 try{
  const res=await runner({config:info.config,query,signal});
  const duration_ms=Math.max(0,now()-started);
  if(!res||res.ok===false){
   const code=res?.error_code||'WEB_TEST_FAILED';
   const suggestions={
    UNSUPPORTED_TOOL:'Verify toolName and provider capabilities',
    WEB_NATIVE_TOOL_REJECTED:'Verify toolName and provider capabilities',
    WEB_NATIVE_UNSUPPORTED_MODEL:'Select a model verified to support native web search',
    AUTH_FAILED:'Check API credentials in server environment',
    WEB_PROVIDER_AUTH_FAILED:'Check API credentials in server environment',
    RATE_LIMITED:'Retry after provider rate-limit cooldown',
    WEB_PROVIDER_RATE_LIMITED:'Retry after provider rate-limit cooldown',
    EMPTY_RESULT:'Try a broader test query or inspect responseSchema',
    INVALID_RESPONSE_SCHEMA:'Run web model_server calibrate to update responseSchema',
    WEB_NATIVE_INVALID_RESPONSE:'Run web model_server calibrate to verify provider response shape',
   };
   const hint=res?.repair_hint||suggestions[code]||'Inspect provider response';
   return Object.freeze({
    status:'ERROR',
    id,
    provider:info.config.provider,
    protocol:info.config.protocol??null,
    model:info.config.model??null,
    tool:info.config.toolName,
    retryable:Boolean(res?.retryable??/RATE_LIMITED/.test(code)),
    error_code:code,
    location:'modules/web/providers.mjs:testModelServer',
    suggestion:hint,
    repair_hint:hint,
    duration_ms,
   });
  }
  return Object.freeze({
   status:'SUCCESS',
   id,
   provider:info.config.provider,
   protocol:info.config.protocol??null,
   model:info.config.model??null,
   tool:info.config.toolName,
   result_count:Array.isArray(res.results)?res.results.length:(Array.isArray(res.citations)?res.citations.length:0),
   result_kind:res.result_kind??null,
   usage:res.usage??null,
   duration_ms,
   error_code:null,
  });
 }catch(err){
  return Object.freeze({
   status:'ERROR',
   id,
   provider:info.config.provider,
   protocol:info.config.protocol??null,
   model:info.config.model??null,
   tool:info.config.toolName,
   retryable:Boolean(err?.diagnostic?.retryable??false),
   error_code:err?.code||'WEB_TEST_FAILED',
   location:err?.location||'modules/web/providers.mjs:testModelServer',
   repair_hint:err?.diagnostic?.repair_hint||err?.message||'Inspect provider connectivity and credentials',
   duration_ms:Math.max(0,now()-started),
  });
 }
}

function readByPath(obj,path){
 if(!obj||!path)return undefined;
 return String(path).split('.').reduce((acc,part)=>acc&&typeof acc==='object'?acc[part]:undefined,obj);
}

/**
 * PRD-09: Real External Search HTTP Adapter. Uses `safeFetch` with explicit
 * egress policy so untrusted endpoints fail closed unless pinned or proxied.
 */

export function createExternalSearchAdapter({
 endpoint=null,
 apiKeyHeader='Authorization',
 apiKey=null,
 queryParam='q',
 resultsPath='results',
 titleField='title',
 urlField='url',
 snippetField='snippet',
 fetcher=globalThis.fetch,
 resolveHost=null,
 egressPolicy='STRICT_FAIL_CLOSED',
 trustedProxyOrigin=null,
 allowUnpinnedFetch=false,
 pinnedTransport=false,
}={}){
 return async function externalSearch({query,provider='external-search-api',limit=10,offset=0,locale=null,signal=null}={}){
  if(!endpoint){
   throw createLocatedError('WEB_SEARCH_PROVIDER_UNAVAILABLE','modules/web/providers.mjs:createExternalSearchAdapter','External search endpoint is not configured');
  }
  const u=new URL(endpoint);
  u.searchParams.set(queryParam,String(query||''));
  u.searchParams.set('limit',String(limit));
  if(offset>0)u.searchParams.set('offset',String(offset));
  if(locale)u.searchParams.set('locale',String(locale));
  const headers={Accept:'application/json'};
  if(apiKey){
   headers[apiKeyHeader]=apiKeyHeader.toLowerCase()==='authorization'&&!/^bearer\s/i.test(apiKey)?`Bearer ${apiKey}`:apiKey;
  }
  const res=await safeFetch({
   url:u.toString(),
   method:'GET',
   headers,
   signal,
   fetcher,
   resolveHost,
   egressPolicy,
   trustedProxyOrigin,
   allowUnpinnedFetch,
   pinnedTransport,
  });
  if(!res.ok){
   const code=res.status===401||res.status===403?'AUTH_FAILED':res.status===429?'RATE_LIMITED':`WEB_HTTP_${res.status}`;
   throw createLocatedError(code,'modules/web/providers.mjs:createExternalSearchAdapter',`Search API returned HTTP ${res.status}`);
  }
  let parsed;
  try{parsed=JSON.parse(new TextDecoder().decode(res.bytes));}catch{
   throw createLocatedError('INVALID_RESPONSE_SCHEMA','modules/web/providers.mjs:createExternalSearchAdapter','Search API returned invalid JSON');
  }
  const rawList=readByPath(parsed,resultsPath);
  if(!Array.isArray(rawList)){
   throw createLocatedError('INVALID_RESPONSE_SCHEMA','modules/web/providers.mjs:createExternalSearchAdapter',`Missing array at response path "${resultsPath}"`);
  }
  return {
   provider,
   results:rawList.map(r=>({
    title:r?.[titleField]??r?.[urlField]??'',
    url:r?.[urlField],
    snippet:r?.[snippetField]??'',
    source:r?.source??provider,
    published_at:r?.published_at??null,
   })).filter(r=>typeof r.url==='string'),
  };
 };
}

/**
 * PRD-09: Model-native Web Tool Adapter backed by `modelServerStore` configuration.
 */
export function createNativeWebToolAdapter({
 modelServerStore,
 actorId,
 id='openai-web-search',
 protocol=null,
 model=null,
 mode='custom',
 endpoint=null,
 apiKey=null,
 strictProtocol=false,
 fetcher=globalThis.fetch,
 audit=null,
}={}){
 const nativeWebSearch=async function nativeWebSearch({query,signal=null,traceId=null,operationId=null,options={}}={}){
  if(!endpoint||!apiKey){
   throw createLocatedError('WEB_SEARCH_PROVIDER_UNAVAILABLE','modules/web/providers.mjs:createNativeWebToolAdapter','Native web tool endpoint and apiKey are required');
  }
  const info=modelServerStore.inspect(actorId,id);
  const cfg=info.config;
  const resolvedProtocol=protocol||cfg.protocol||null;
  const useStrict=strictProtocol||Boolean(protocol||model||cfg.model);
  if(useStrict&&resolvedProtocol&&NATIVE_PROTOCOLS.includes(resolvedProtocol)){
   return executeNativeWebSearch({
    query,
    mode,
    customConfig:{...cfg,protocol:resolvedProtocol,...(model?{model}:{}),endpoint},
    modelServerStore,
    actorId,
    id,
    apiKey,
    fetcher,
    signal,
    traceId,
    operationId,
    audit,
    options,
   });
  }
  // Legacy custom endpoint compatibility (e.g. pre-V2 mock returning `{output:{results:[...]}}`).
  const safeUrl=assertSafeHttpUrl(endpoint);
  if(safeUrl.protocol!=='https:'){
   throw createLocatedError('WEB_UNSAFE_PROTOCOL','modules/web/providers.mjs:createNativeWebToolAdapter','Native web tool endpoint must use HTTPS');
  }
  const queryField=cfg.requestSchema?.queryField||'query';
  const res=await fetcher(safeUrl.href,{
   method:'POST',
   headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},
   body:JSON.stringify({tool:cfg.toolName,[queryField]:String(query||'')}),
   redirect:'manual',
   signal,
  });
  if(!res.ok){
   const code=res.status===401||res.status===403?'WEB_PROVIDER_AUTH_FAILED':res.status===429?'WEB_PROVIDER_RATE_LIMITED':`WEB_HTTP_${res.status}`;
   throw createLocatedError(code,'modules/web/providers.mjs:createNativeWebToolAdapter',`Native web tool returned HTTP ${res.status}`);
  }
  const data=await res.json();
  const path=cfg.responseSchema?.resultsPath==='output'?'output.results':(cfg.responseSchema?.resultsPath||'output.results');
  const rawList=readByPath(data,path);
  if(!Array.isArray(rawList)){
   throw createLocatedError('WEB_NATIVE_INVALID_RESPONSE','modules/web/providers.mjs:createNativeWebToolAdapter',`Missing array at response path "${path}"`);
  }
  const titleField=cfg.responseSchema?.titleField||'title';
  const urlField=cfg.responseSchema?.urlField||'url';
  const snippetField=cfg.responseSchema?.snippetField||'snippet';
  return {
   provider:cfg.provider||id,
   result_kind:'citations',
   results:rawList.map(r=>({
    title:r?.[titleField]??r?.[urlField]??'',
    url:r?.[urlField],
    snippet:r?.[snippetField]??'',
    source:cfg.provider||id,
    published_at:r?.published_at??null,
   })).filter(r=>typeof r.url==='string'),
  };
 };
 nativeWebSearch.shareable=false;
 nativeWebSearch.isNativeModelTool=true;
 return nativeWebSearch;
}
