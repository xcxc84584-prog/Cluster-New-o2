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

export function normalizeSearchResults(rawResults,{provider='default',queryId=null,limit=10,offset=0,now=Date.now}={}){
 const seen=new Set();
 const items=[];
 for(const r of rawResults||[]){
  if(!r||typeof r.url!=='string')continue;
  if(seen.has(r.url))continue;
  seen.add(r.url);
  items.push(Object.freeze({
   title:String(r.title||r.url).slice(0,256),
   url:r.url,
   snippet:String(r.snippet||'').slice(0,512),
   source:r.source||provider,
   published_at:r.published_at??null,
  }));
 }
 const sliced=items.slice(offset,offset+limit);
 return Object.freeze({
  query_id:queryId||`q_${crypto.randomUUID().replaceAll('-','')}`,
  provider,
  total:items.length,
  offset,
  limit,
  fetched_at:new Date(now()).toISOString(),
  results:Object.freeze(sliced),
 });
}

function makeReadFlightKey(context,provider,inputObj){
 const digest=sha256(new TextEncoder().encode(JSON.stringify(inputObj))).slice(0,24);
 return `${context.actorId}:${context.permissionVersion??1}:${provider}:${digest}`;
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
 now=Date.now,
}={}){
 const refCache=new Map(); // web_ref -> extracted / fetched record

 return Object.freeze({
  getRef:ref=>refCache.get(ref)||null,
  getSingleflightStats:()=>singleflight.getStats(),
  modelServerStore,
  async handle({spec,params,payload,context,signal,onProgress}){
   const action=spec.action;
   onProgress({phase:'RESOLVING_PROVIDER',state:'running'});

   if(action==='search'){
    if(typeof searchProvider!=='function'){
     throw createLocatedError('WEB_SEARCH_PROVIDER_UNAVAILABLE','modules/web/engine.mjs:handle','No search provider configured');
    }
    const limit=Math.min(IMAGINE_WEB_POLICY.maxWebSearchResults,Math.max(1,Number(params.limit||10)));
    const offset=Math.max(0,Number(params.offset||0));
    const providerKey=params.provider||'default';
    onProgress({phase:'SEARCHING',state:'running'});
    const flightKey=makeReadFlightKey(context,providerKey,{action:'search',query:params.query,limit,offset,locale:params.locale??null});
    const raw=await singleflight.run(flightKey,()=>
     searchProvider({query:params.query,provider:params.provider,limit,offset,locale:params.locale,signal})
    );
    onProgress({phase:'NORMALIZING_RESULTS',state:'running'});
    const normalized=normalizeSearchResults(raw?.results,{provider:raw?.provider||providerKey,limit,offset,now});
    const ref=`web_${crypto.randomUUID().replaceAll('-','')}`;
    refCache.set(ref,normalized);
    return {phase:'DONE',status:'SUCCESS',result_ref:ref,summary:normalized,usage:{web_requests:1,provider:normalized.provider}};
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
     refCache.set(ref,extracted);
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
    refCache.set(ref,fetched);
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
    const res=await calibrateModelServer({
     store:modelServerStore,
     actorId:context.actorId,
     id:params.id,
     probe:probeProvider,
     apply:params.apply==='yes'||params.apply==='true',
     ifVersion:params['if-version'],
     onProgress,
     signal,
    });
    return {
     phase:'DONE',
     status:res.status,
     summary:res,
     error:res.status==='ERROR'?{code:res.error_code,location:'modules/web/providers.mjs:calibrateModelServer',reason:res.reason||res.error_code}:null,
     usage:{web_requests:1},
    };
   }
   if(action==='model_server.test'){
    const res=await testModelServer({store:modelServerStore,actorId:context.actorId,id:params.id,query:params.query,runner:testRunner,signal,now});
    return {
     phase:'DONE',
     status:res.status,
     summary:res,
     error:res.status==='ERROR'?{code:res.error_code,location:'modules/web/providers.mjs:testModelServer',reason:res.error_code}:null,
     usage:{web_requests:1},
    };
   }

   throw createLocatedError('PLUGIN_UNSUPPORTED_CAPABILITY','modules/web/engine.mjs:handle',`Unsupported web action: ${action}`);
  },
 });
}
