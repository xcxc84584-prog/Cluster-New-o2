// S5 (PRD-21..PRD-25): Default Web Provider Catalog, `web model_server` store,
// controlled calibration state machine, reproducible diagnostics, and rollback safety.
import {createLocatedError} from '../artifact/text-security.mjs';

export const DEFAULT_WEB_PROVIDERS=Object.freeze([
 Object.freeze({
  id:'openai-web-search',
  kind:'NATIVE_WEB_TOOL',
  provider:'openai',
  toolName:'web_search',
  schemaVersion:1,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,citations:true,domains:true}),
  requestSchema:Object.freeze({type:'web_search',queryField:'query'}),
  responseSchema:Object.freeze({resultsPath:'output.results',titleField:'title',urlField:'url',snippetField:'snippet'}),
 }),
 Object.freeze({
  id:'anthropic-web-search',
  kind:'NATIVE_WEB_TOOL',
  provider:'anthropic',
  toolName:'web_search_20250305',
  schemaVersion:1,
  configured:false,
  status:'UNCONFIGURED',
  capabilities:Object.freeze({search:true,citations:true,maxUses:true}),
  requestSchema:Object.freeze({type:'web_search_20250305',queryField:'query'}),
  responseSchema:Object.freeze({resultsPath:'content',titleField:'title',urlField:'url',snippetField:'encrypted_content'}),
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

const SECRET_FIELDS=new Set(['apiKey','api_key','token','secret','authorization','bearer']);

function stripSecrets(obj){
 if(!obj||typeof obj!=='object')return obj;
 if(Array.isArray(obj))return obj.map(stripSecrets);
 const out={};
 for(const [k,v] of Object.entries(obj)){
  if(SECRET_FIELDS.has(k))continue;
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
}

/**
 * PRD-22 / PRD-25: Versioned model_server config store with actor isolation,
 * CAS versioning, rollback history, and secret-free export.
 */
export function createModelServerStore({defaults=DEFAULT_WEB_PROVIDERS,now=Date.now}={}){
 const defaultMap=new Map(defaults.map(d=>[d.id,structuredClone(d)]));
 const overrides=new Map(); // `${actorId}:${id}` -> { version, active, lastGood, calibrationDraft, history }

 const key=(actorId,id)=>`${actorId}:${id}`;
 const baseFor=id=>defaultMap.get(id)||null;

 function getRecord(actorId,id){
  const rec=overrides.get(key(actorId,id));
  if(rec)return rec;
  const def=baseFor(id);
  if(!def)return null;
  return {version:0,active:structuredClone(def),lastGood:null,calibrationDraft:null,history:[]};
 }

 return Object.freeze({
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
   const merged={...structuredClone(current.active),...structuredClone(patch),id};
   validateConfigShape(merged);
   const nextVersion=current.version+1;
   const nextRec={
    version:nextVersion,
    active:merged,
    lastGood:current.version>0?{version:current.version,config:structuredClone(current.active)}:current.lastGood,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:structuredClone(current.active)}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   };
   overrides.set(key(actorId,id),nextRec);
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
    return Object.freeze({id,reset:true,version:0});
   }
   const nextVersion=current.version+1;
   overrides.set(key(actorId,id),{
    version:nextVersion,
    active:structuredClone(def),
    lastGood:current.lastGood,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:structuredClone(current.active)}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   });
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
    lastGood:current?{version:current.version,config:structuredClone(current.active)}:null,
    calibrationDraft:null,
    history:current?[...current.history,{version:current.version,config:structuredClone(current.active)}].slice(-10):[],
    updatedAt:new Date(now()).toISOString(),
   });
   return this.inspect(actorId,id);
  },
  saveCalibrationDraft(actorId,id,draft){
   const current=getRecord(actorId,id);
   if(!current)throw createLocatedError('WEB_PROVIDER_NOT_FOUND','modules/web/providers.mjs:saveCalibrationDraft',`Unknown model_server ${id}`);
   current.calibrationDraft=structuredClone(draft);
   overrides.set(key(actorId,id),current);
  },
  rollback(actorId,id){
   const current=getRecord(actorId,id);
   if(!current||!current.lastGood){
    throw createLocatedError('WEB_NO_ROLLBACK_TARGET','modules/web/providers.mjs:rollback','No previous valid configuration to roll back to');
   }
   const nextVersion=current.version+1;
   overrides.set(key(actorId,id),{
    version:nextVersion,
    active:structuredClone(current.lastGood.config),
    lastGood:null,
    calibrationDraft:null,
    history:[...current.history,{version:current.version,config:structuredClone(current.active)}].slice(-10),
    updatedAt:new Date(now()).toISOString(),
   });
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
 ifVersion=null,
 onProgress=()=>{},
 signal=null,
}){
 onProgress({phase:'LOADING_DEFAULT',state:'running'});
 const current=store.inspect(actorId,id);
 const stages=[];
 try{
  onProgress({phase:'VALIDATING_SCHEMA',state:'running'});
  validateConfigShape(current.config);
  stages.push({stage:'VALIDATING_SCHEMA',ok:true});

  if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/web/providers.mjs:calibrateModelServer','Calibration cancelled');
  onProgress({phase:'PROBING_PROVIDER',state:'running'});
  if(typeof probe!=='function'){
   throw createLocatedError('WEB_PROBE_UNAVAILABLE','modules/web/providers.mjs:calibrateModelServer','Provider probe hook is unavailable');
  }
  const probeResult=await probe(current.config,signal);
  stages.push({stage:'PROBING_PROVIDER',ok:Boolean(probeResult?.ok),error_code:probeResult?.error_code??null});
  if(!probeResult?.ok){
   return Object.freeze({
    status:'ERROR',
    stage:'PROBING_PROVIDER',
    schema_valid:true,
    live_probe_ok:false,
    applied:false,
    error_code:probeResult?.error_code||'WEB_PROBE_FAILED',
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
   stage:stages.at(-1)?.stage||'LOADING_DEFAULT',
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
export async function testModelServer({store,actorId,id,query='cluster test',runner,signal=null,now=Date.now}){
 const started=now();
 const info=store.inspect(actorId,id);
 if(typeof runner!=='function'){
  return Object.freeze({status:'ERROR',id,provider:info.config.provider,tool:info.config.toolName,error_code:'WEB_UNSUPPORTED_TOOL',suggestion:'Configure a provider runner before testing',duration_ms:Math.max(0,now()-started)});
 }
 try{
  const res=await runner({config:info.config,query,signal});
  const duration_ms=Math.max(0,now()-started);
  if(!res||res.ok===false){
   const code=res?.error_code||'WEB_TEST_FAILED';
   const suggestions={
    UNSUPPORTED_TOOL:'Verify toolName and provider capabilities',
    AUTH_FAILED:'Check API credentials in server environment',
    RATE_LIMITED:'Retry after provider rate-limit cooldown',
    EMPTY_RESULT:'Try a broader test query or inspect responseSchema',
    INVALID_RESPONSE_SCHEMA:'Run web model_server calibrate to update responseSchema',
   };
   return Object.freeze({status:'ERROR',id,provider:info.config.provider,tool:info.config.toolName,error_code:code,suggestion:suggestions[code]||'Inspect provider response',duration_ms});
  }
  return Object.freeze({
   status:'SUCCESS',
   id,
   provider:info.config.provider,
   tool:info.config.toolName,
   result_count:Array.isArray(res.results)?res.results.length:0,
   duration_ms,
   error_code:null,
  });
 }catch(err){
  return Object.freeze({
   status:'ERROR',
   id,
   provider:info.config.provider,
   tool:info.config.toolName,
   error_code:err?.code||'WEB_TEST_FAILED',
   duration_ms:Math.max(0,now()-started),
  });
 }
}
