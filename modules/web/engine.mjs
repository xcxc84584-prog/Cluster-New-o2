// S4-S5 (PRD-16, PRD-17, PRD-19, PRD-20): Unified Web Gateway Handler.
// Handles `web search`, `web fetch`, `web extract`, `web http get/post`,
// `web provider ...`, and `web model_server ...`.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {createSingleflight} from '../plugin-core/concurrency.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {safeFetch} from './ssrf.mjs';
import {extractWebContent} from './extractor.mjs';
import {calibrateModelServer,createModelServerStore,testModelServer} from './providers.mjs';
import {sanitizeCitationUrl} from './native-search.mjs';

function estimateValueBytes(value){
 try{
  if(value?.bytes instanceof Uint8Array)return value.bytes.byteLength+256;
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
 }catch{return 1024;}
}

/**
 * Bounded LRU + TTL + byte-budget cache for web references (PR-08).
 */
export function createBoundedRefCache({
 maxEntries=IMAGINE_WEB_POLICY.webRefCacheMaxEntries,
 maxBytes=IMAGINE_WEB_POLICY.webRefCacheMaxBytes,
 ttlMs=IMAGINE_WEB_POLICY.webRefCacheTtlMs,
 now=Date.now,
}={}){
 const map=new Map(); // ref -> { value, bytes, expiresAt }
 let totalBytes=0,hits=0,misses=0,evictions=0,expirations=0;
 const remove=key=>{
  const entry=map.get(key);
  if(!entry)return false;
  totalBytes=Math.max(0,totalBytes-entry.bytes);
  return map.delete(key);
 };
 const pruneExpired=ts=>{
  for(const [k,entry] of map.entries()){
   if(entry.expiresAt<=ts){remove(k);expirations++;}
  }
 };
 return Object.freeze({
  get(key){
   const entry=map.get(key);
   if(!entry){misses++;return null;}
   const ts=now();
   if(entry.expiresAt<=ts){remove(key);expirations++;misses++;return null;}
   // Refresh LRU position
   map.delete(key);map.set(key,entry);
   hits++;
   return entry.value;
  },
  set(key,value){
   const ts=now();
   pruneExpired(ts);
   const bytes=estimateValueBytes(value);
   if(map.has(key))remove(key);
   if(bytes>maxBytes){evictions++;return false;}
   while((map.size>=maxEntries||totalBytes+bytes>maxBytes)&&map.size>0){
    const oldest=map.keys().next().value;
    remove(oldest);
    evictions++;
   }
   map.set(key,{value,bytes,expiresAt:ts+ttlMs});
   totalBytes+=bytes;
   return true;
  },
  delete:remove,
  clear(){map.clear();totalBytes=0;},
  getStats:()=>Object.freeze({entries:map.size,bytes:totalBytes,max_entries:maxEntries,max_bytes:maxBytes,ttl_ms:ttlMs,hits,misses,evictions,expirations}),
 });
}

export function normalizeSearchResults(rawResults,{provider='default',queryId=null,limit=10,offset=0,resultKind='search_results',now=Date.now}={}){
 const seen=new Set();
 const items=[];
 let droppedUnsafe=0;
 for(const r of rawResults||[]){
  if(!r||typeof r.url!=='string')continue;
  const safeUrl=sanitizeCitationUrl(r.url);
  if(!safeUrl){droppedUnsafe++;continue;}
  if(seen.has(safeUrl))continue;
  seen.add(safeUrl);
  items.push(Object.freeze({
   title:String(r.title||safeUrl).slice(0,256),
   url:safeUrl,
   snippet:String(r.snippet||'').slice(0,512),
   source:r.source||provider,
   published_at:r.published_at??null,
   result_kind:r.result_kind||resultKind,
  }));
 }
 const sliced=items.slice(offset,offset+limit);
 return Object.freeze({
  query_id:queryId||`q_${crypto.randomUUID().replaceAll('-','')}`,
  provider,
  result_kind:resultKind,
  total:items.length,
  dropped_unsafe_urls:droppedUnsafe,
  offset,
  limit,
  fetched_at:new Date(now()).toISOString(),
  results:Object.freeze(sliced),
 });
}

function makeReadFlightKey(context,provider,inputObj){
 const digest=sha256(new TextEncoder().encode(JSON.stringify(inputObj))).slice(0,24);
 const mode=inputObj?.mode||'default';
 const configVersion=inputObj?.configVersion||'none';
 return `${context.actorId}:${context.permissionVersion??1}:${mode}:${configVersion}:${provider}:${digest}`;
}

export function createWebHandler({
 searchProvider=null,
 fetcher=globalThis.fetch,
 resolveHost=null,
 egressPolicy='STRICT_FAIL_CLOSED',
 trustedProxyOrigin=null,
 allowUnpinnedFetch=false,
 pinnedTransport=false,
 modelServerStore=createModelServerStore(),
 probeProvider=null,
 testRunner=null,
 singleflight=createSingleflight(),
 refCache=null,
 cacheOptions={},
 onSearchUsage=async()=>{},
 now=Date.now,
}={}){
 const boundedCache=refCache||createBoundedRefCache({...cacheOptions,now});

 return Object.freeze({
  getRef:ref=>boundedCache.get(ref),
  getSingleflightStats:()=>singleflight.getStats(),
  getCacheStats:()=>boundedCache.getStats(),
  modelServerStore,
  async handle({spec,params,payload,context,signal,onProgress}){
   const action=spec.action;
   onProgress({phase:'RESOLVING_PROVIDER',state:'running'});

   if(action==='search'){
    const started=performance.now(),eventId=crypto.randomUUID();
    let invoked=false;
    const saveUsage=async (raw,status,error_code=null,source=null)=>{
     const receipt=raw?.network_search_usage;
     const fallback={
      event_id:eventId,operation_id:context.callId||eventId,task_id:context.taskId??null,
      actor_id:context.actorId,session_id:context.agentSession??null,timestamp_utc:new Date(now()).toISOString(),
      provider:raw?.provider||params.provider||null,model:raw?.model??null,
      logical_count:1,search_count:source==='SINGLEFLIGHT'||source==='PREFLIGHT'?0:null,
      count_source:source==='SINGLEFLIGHT'?'SINGLEFLIGHT':source==='PREFLIGHT'?'OBSERVED_HTTP_SUBMISSIONS':'UNRECORDED',
      provider_requests:source==='SINGLEFLIGHT'||source==='PREFLIGHT'?0:null,
      provider_search_count:null,provider_count_source:'UNRECORDED',status,error_code,
      retry_count:source==='SINGLEFLIGHT'||source==='PREFLIGHT'?0:null,duration_ms:Math.round(performance.now()-started),
      input_tokens:null,output_tokens:null,
     };
     // Only the leader's receipt can account an upstream call; followers are
     // separate logical operations with zero new physical search submissions.
     await onSearchUsage(source?fallback:receipt||fallback);
    };
    if(typeof searchProvider!=='function'){
     await saveUsage(null,'ERROR','WEB_SEARCH_PROVIDER_UNAVAILABLE','PREFLIGHT');
     throw createLocatedError('WEB_SEARCH_PROVIDER_UNAVAILABLE','modules/web/engine.mjs:handle','No search provider configured');
    }
    const limit=Math.min(IMAGINE_WEB_POLICY.maxWebSearchResults,Math.max(1,Number(params.limit||10)));
    const offset=Math.max(0,Number(params.offset||0));
    const providerKey=params.provider||'default';
    const mode=params.mode==='custom'?'custom':'system';
    let configVersion='system:v1';
    if(mode==='custom'){
     try{configVersion=`custom:${modelServerStore.inspect(context.actorId,providerKey).version}`;}catch{configVersion='custom:none';}
    }
    onProgress({phase:'SEARCHING',state:'running'});
    const callSearch=()=>{invoked=true;return searchProvider({
     query:params.query,
     provider:params.provider,
     limit,
     offset,
     locale:params.locale,
     mode,
     actorId:context.actorId,
     modelServerStore,
     traceId:context.taskId??null,
     operationId:context.callId??null,
     signal,
    });};
    const shareable=searchProvider.shareable!==false&&!(mode==='system'&&searchProvider.isNativeModelTool===true);
    const flightKey=makeReadFlightKey(context,providerKey,{action:'search',query:params.query,limit,offset,locale:params.locale??null,mode,configVersion});
    let raw;
    try{raw=shareable?await singleflight.run(flightKey,callSearch):await callSearch();}
    catch(e){
     await saveUsage({network_search_usage:e?.networkSearchUsage},signal?.aborted?'CANCELLED':'ERROR',e?.code||'WEB_SEARCH_PROVIDER_UNAVAILABLE',invoked?null:'SINGLEFLIGHT');
     throw e;
    }
    await saveUsage(raw,'SUCCESS',null,invoked?null:'SINGLEFLIGHT');
    onProgress({phase:'NORMALIZING_RESULTS',state:'running'});
    const resultKind=raw?.result_kind||'search_results';
    const normalized=normalizeSearchResults(raw?.results,{provider:raw?.provider||providerKey,limit,offset,resultKind,now});
    const ref=`web_${crypto.randomUUID().replaceAll('-','')}`;
    const summary=Object.freeze({
     ...normalized,
     ...(Array.isArray(raw?.citations)?{citations:raw.citations}:{}),
     ...(Array.isArray(raw?.sources)?{sources:raw.sources}:{}),
     ...(Array.isArray(raw?.queries)?{queries:raw.queries}:{}),
     ...(typeof raw?.answer_preview==='string'?{answer_preview:raw.answer_preview}:{}),
     ...(raw?.mode?{mode:raw.mode}:{}),
     ...(raw?.protocol?{protocol:raw.protocol}:{}),
     ...(raw?.model?{model:raw.model}:{}),
     dropped_unsafe_urls:normalized.dropped_unsafe_urls+(Number(raw?.dropped_unsafe_urls)||0),
    });
    boundedCache.set(ref,summary);
    const usage=raw?.usage&&typeof raw.usage==='object'
     ?{provider:normalized.provider,...raw.usage,web_requests:invoked?(raw.network_search_usage?.provider_requests??null):0}
     :{web_requests:invoked?(raw?.network_search_usage?.provider_requests??null):0,provider:normalized.provider,cost_estimate:null,usage_source:'unknown'};
    return {phase:'DONE',status:'SUCCESS',result_ref:ref,summary,usage};
   }

   if(action==='fetch'||action==='extract'||action==='http.get'||action==='http.post'){
    const maxBytes=Math.min(IMAGINE_WEB_POLICY.maxWebFetchBytes,Math.max(1024,Number(params['max-bytes']||IMAGINE_WEB_POLICY.maxWebFetchBytes)));
    const timeoutMs=Math.min(IMAGINE_WEB_POLICY.webFetchTimeoutMs,Math.max(500,Number(params['timeout-ms']||IMAGINE_WEB_POLICY.webFetchTimeoutMs)));
    onProgress({phase:action==='http.post'?'CONNECTING':'FETCHING',state:'running'});
    const doFetch=()=>safeFetch({
     url:params.url,
     method:action==='http.post'?'POST':'GET',
     headers:{
      ...(params.accept?{Accept:params.accept}:{}),
      ...(params['content-type']?{'Content-Type':params['content-type']}:{}),
     },
     body:action==='http.post'?(payload?.body!==undefined?JSON.stringify(payload.body):''):undefined,
     maxBytes,
     timeoutMs,
     signal,
     fetcher,
     resolveHost,
     egressPolicy,
     trustedProxyOrigin,
     allowUnpinnedFetch,
     pinnedTransport,
    });
    const fetched=(action==='fetch'||action==='extract')
     ?await singleflight.run(makeReadFlightKey(context,'http',{action:'GET',url:params.url,maxBytes,accept:params.accept??null}),doFetch)
     :await doFetch();
    if(action==='extract'){
     onProgress({phase:'EXTRACTING',state:'running'});
     const maxChars=Math.min(IMAGINE_WEB_POLICY.maxWebExtractChars,Math.max(256,Number(params['max-chars']||IMAGINE_WEB_POLICY.maxWebExtractChars)));
     const extracted=extractWebContent(fetched.bytes,{url:fetched.url,contentType:fetched.content_type,maxChars,now});
     const ref=`web_${crypto.randomUUID().replaceAll('-','')}`;
     boundedCache.set(ref,extracted);
     return {
      phase:'DONE',
      status:'SUCCESS',
      result_ref:ref,
      summary:{
       url:extracted.url,
       title:extracted.title,
       sha256:extracted.sha256,
       truncated:extracted.truncated,
       links_count:extracted.links.length,
       preview:extracted.text.slice(0,512),
      },
      usage:{web_requests:1,bytes_fetched:fetched.size},
     };
    }
    const ref=`web_${crypto.randomUUID().replaceAll('-','')}`;
    boundedCache.set(ref,fetched);
    return {
     phase:'DONE',
     status:fetched.ok?'SUCCESS':'ERROR',
     result_ref:ref,
     summary:{url:fetched.url,http_status:fetched.status,content_type:fetched.content_type,size:fetched.size,sha256:fetched.sha256,redirects:fetched.redirects,egress_policy:fetched.egress_policy,dns_ip_bound:fetched.dns_ip_bound},
     error:fetched.ok?null:{code:`WEB_HTTP_${fetched.status}`,location:'modules/web/engine.mjs:handle',reason:`HTTP ${fetched.status}`},
     usage:{web_requests:1,bytes_fetched:fetched.size},
    };
   }

   if(action==='provider.list'){
    return {phase:'DONE',status:'SUCCESS',summary:{providers:modelServerStore.list(context.actorId)},usage:{web_requests:0}};
   }
   if(action==='provider.inspect'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.inspect(context.actorId,params.id),usage:{web_requests:0}};
   }
   if(action==='model_server.list'){
    return {phase:'DONE',status:'SUCCESS',summary:{configs:modelServerStore.list(context.actorId)},usage:{web_requests:0}};
   }
   if(action==='model_server.inspect'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.inspect(context.actorId,params.id),usage:{web_requests:0}};
   }
   if(action==='model_server.set'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.set(context.actorId,params.id,payload||{},{ifVersion:params['if-version']}),usage:{web_requests:0}};
   }
   if(action==='model_server.reset'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.reset(context.actorId,params.id,{ifVersion:params['if-version']}),usage:{web_requests:0}};
   }
   if(action==='model_server.export'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.exportConfig(context.actorId,params.id),usage:{web_requests:0}};
   }
   if(action==='model_server.import'){
    return {phase:'DONE',status:'SUCCESS',summary:modelServerStore.importConfig(context.actorId,payload,{ifVersion:params['if-version']}),usage:{web_requests:0}};
   }
   if(action==='model_server.calibrate'){
    const dryRun=params['dry-run']==='yes'||params['dry-run']==='true';
    const res=await calibrateModelServer({
     store:modelServerStore,
     actorId:context.actorId,
     id:params.id,
     probe:probeProvider,
     apply:params.apply==='yes'||params.apply==='true',
     dryRun,
     ifVersion:params['if-version'],
     onProgress,
     signal,
     traceId:context.taskId??null,
    });
    return {
     phase:'DONE',
     status:res.status,
     summary:res,
     error:res.status==='ERROR'?{code:res.error_code,location:res.location||'modules/web/providers.mjs:calibrateModelServer',reason:res.reason||res.error_code,hint:res.repair_hint??null}:null,
     usage:{web_requests:dryRun?0:1},
    };
   }
   if(action==='model_server.test'){
    const dryRun=params['dry-run']==='yes'||params['dry-run']==='true';
    const res=await testModelServer({store:modelServerStore,actorId:context.actorId,id:params.id,query:params.query,runner:testRunner,dryRun,signal,now,traceId:context.taskId??null});
    return {
     phase:'DONE',
     status:res.status,
     summary:res,
     error:res.status==='ERROR'?{code:res.error_code,location:res.location||'modules/web/providers.mjs:testModelServer',reason:res.error_code,hint:res.repair_hint??null}:null,
     usage:{web_requests:dryRun?0:1},
    };
   }

   throw createLocatedError('PLUGIN_UNSUPPORTED_CAPABILITY','modules/web/engine.mjs:handle',`Unsupported web action: ${action}`);
  },
 });
}
