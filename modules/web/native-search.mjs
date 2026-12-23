// Native Web Search V2: Protocol-agnostic Logic Core + pluggable provider transpilers.
// Implements Standards 03, 04, 06, 07, 08, 09, 11, 12 using MainCore constants.
// Contains zero secrets, zero second search engine, and zero SQL dependencies.
import {IMAGINE_WEB_POLICY,PLUGIN_LOGGING_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {assertSafeHttpUrl} from './ssrf.mjs';

export const NATIVE_PROTOCOLS=Object.freeze([
 'openai_responses',
 'anthropic_messages',
 'gemini_generate_content',
]);

export const DEFAULT_NATIVE_ENDPOINTS=Object.freeze({
 openai_responses:'https://api.openai.com/v1/responses',
 anthropic_messages:'https://api.anthropic.com/v1/messages',
 gemini_generate_content:'https://generativelanguage.googleapis.com/v1beta/models',
});

export const ALLOWED_NATIVE_TOOL_TYPES=Object.freeze({
 openai_responses:Object.freeze(['web_search','web_search_preview']),
 anthropic_messages:Object.freeze(['web_search_20250305','web_search_20260209','web_search_20260318']),
 gemini_generate_content:Object.freeze(['google_search']),
});

export const NATIVE_WEB_ERROR_CODES=Object.freeze({
 UNSUPPORTED_MODEL:'WEB_NATIVE_UNSUPPORTED_MODEL',
 UNSUPPORTED_PROTOCOL:'WEB_NATIVE_UNSUPPORTED_PROTOCOL',
 TOOL_REJECTED:'WEB_NATIVE_TOOL_REJECTED',
 AUTH_FAILED:'WEB_PROVIDER_AUTH_FAILED',
 RATE_LIMITED:'WEB_PROVIDER_RATE_LIMITED',
 INVALID_RESPONSE:'WEB_NATIVE_INVALID_RESPONSE',
 CALIBRATION_FAILED:'WEB_CALIBRATION_FAILED',
 PROVIDER_UNAVAILABLE:'WEB_SEARCH_PROVIDER_UNAVAILABLE',
});

export const DETERMINISTIC_NATIVE_WEB_ERRORS=new Set([
 NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,
 NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,
 NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,
 NATIVE_WEB_ERROR_CODES.AUTH_FAILED,
 NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,
 NATIVE_WEB_ERROR_CODES.CALIBRATION_FAILED,
 NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,
 'PLUGIN_PERMISSION_DENIED',
 'WEB_SSRF_BLOCKED',
 'WEB_INVALID_CONFIG',
 'WEB_INVALID_URL',
 'WEB_UNSAFE_PROTOCOL',
 'WEB_URL_CREDENTIALS_FORBIDDEN',
]);

const SECRET_CONFIG_KEYS=new Set([
 'apikey','api_key','token','secret','authorization','bearer','x-api-key','x-goog-api-key','x-auth-token','cookie','password','private_key',
]);

const SAFE_TOKEN_RE=/^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_MODEL_RE=/^[A-Za-z0-9._-]{1,128}$/;

const safeToken=v=>typeof v==='string'&&SAFE_TOKEN_RE.test(v)?v:null;
const validInt=v=>Number.isSafeInteger(v)&&v>=0?v:null;

const PROTOCOL_DEFAULT_PROVIDER=Object.freeze({
 openai_responses:'openai',
 anthropic_messages:'anthropic',
 gemini_generate_content:'google',
});

// Exact & prefix capability entries. Unknown models return UNVERIFIED, never assumed SUPPORTED.
const RAW_CAPABILITY_ENTRIES=[
 // OpenAI Responses API web_search
 ...['gpt-4o','gpt-4o-mini','gpt-4.1','gpt-4.1-mini','gpt-4.1-nano','gpt-5','gpt-5-mini','gpt-5-nano','gpt-6-luna','gpt-6.2-sol','o3','o4-mini'].map(model=>({
  protocol:'openai_responses',model,match:'prefix',status:'SUPPORTED',toolType:'web_search',
  supportsSourcesInclude:true,supportsToolCombination:true,billingUnit:'search_call',
  notes:'OpenAI Responses API hosted web_search tool; search call charges separate from token usage.',
 })),
 ...['gpt-3.5-turbo','text-embedding-3-small','text-embedding-3-large','whisper-1','tts-1','dall-e-3','gpt-image-1'].map(model=>({
  protocol:'openai_responses',model,match:'prefix',status:'UNSUPPORTED',toolType:'web_search',
  supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'unknown',
  notes:'Model does not support Responses API hosted web_search.',
 })),
 // Anthropic Messages API web_search server tool
 ...['claude-3-5-sonnet','claude-3-7-sonnet','claude-sonnet-4','claude-opus-4','claude-haiku-4','claude-sonnet-4-5','claude-opus-4-5','claude-opus-5'].map(model=>({
  protocol:'anthropic_messages',model,match:'prefix',status:'SUPPORTED',toolType:'web_search_20250305',
  supportsSourcesInclude:false,supportsToolCombination:true,billingUnit:'search_request',
  notes:'Anthropic Messages API server tool web_search_20250305; billed per web_search_requests.',
 })),
 ...['claude-2','claude-2.1','claude-instant-1.2'].map(model=>({
  protocol:'anthropic_messages',model,match:'prefix',status:'UNSUPPORTED',toolType:'web_search_20250305',
  supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'unknown',
  notes:'Legacy Claude model does not support web_search server tool.',
 })),
 // Gemini generateContent google_search grounding
 ...['gemini-2.0-flash','gemini-2.5-flash','gemini-2.5-pro'].map(model=>({
  protocol:'gemini_generate_content',model,match:'prefix',status:'SUPPORTED',toolType:'google_search',
  supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'prompt',
  notes:'Gemini 2.x grounding billed per prompt; cannot mix google_search with function calling in one call.',
 })),
 ...['gemini-3','gemini-3.0','gemini-4'].map(model=>({
  protocol:'gemini_generate_content',model,match:'prefix',status:'SUPPORTED',toolType:'google_search',
  supportsSourcesInclude:false,supportsToolCombination:true,billingUnit:'search_query',
  notes:'Gemini 3+ grounding billed per unique non-empty web search query; supports tool combinations.',
 })),
 ...['text-embedding-004','embedding-001','imagen-3','aqa'].map(model=>({
  protocol:'gemini_generate_content',model,match:'prefix',status:'UNSUPPORTED',toolType:'google_search',
  supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'unknown',
  notes:'Model does not support Google Search grounding.',
 })),
];

export const NATIVE_CAPABILITY_CATALOG=Object.freeze(RAW_CAPABILITY_ENTRIES.map(e=>Object.freeze(e)));

const CAPABILITY_EXACT=new Map();
const CAPABILITY_PREFIX_BY_PROTOCOL=new Map(NATIVE_PROTOCOLS.map(p=>[p,[]]));
for(const entry of NATIVE_CAPABILITY_CATALOG){
 CAPABILITY_EXACT.set(`${entry.protocol}:${entry.model}`,entry);
 if(entry.match==='prefix'){
  CAPABILITY_PREFIX_BY_PROTOCOL.get(entry.protocol)?.push(entry);
 }
}
// Sort longest prefix first so more specific entries (e.g. gpt-4o-mini) match before shorter prefixes.
for(const list of CAPABILITY_PREFIX_BY_PROTOCOL.values()){
 list.sort((a,b)=>b.model.length-a.model.length);
}

/**
 * Create a located, safe-diagnostic error for Native Web Search failures.
 * Never includes secrets, raw Authorization headers, or raw upstream bodies.
 */
export function createNativeWebError(code,{
 stage='NATIVE_WEB',
 provider=null,
 model=null,
 protocol=null,
 retryable=null,
 location='modules/web/native-search.mjs',
 repair_hint=null,
 trace_id=null,
 http_status=null,
 provider_error=null,
 retry_after_ms=null,
 message=null,
}={}){
 const isDeterministic=DETERMINISTIC_NATIVE_WEB_ERRORS.has(code);
 const effectiveRetryable=typeof retryable==='boolean'?retryable:!isDeterministic;
 const err=createLocatedError(code,location,message||code);
 err.diagnostic=Object.freeze({
  code,
  stage:safeToken(stage)||'NATIVE_WEB',
  ...(provider?{provider:safeToken(String(provider))||null}:{}),
  ...(protocol?{protocol:safeToken(String(protocol))||null}:{}),
  ...(model?{model:SAFE_MODEL_RE.test(String(model))?String(model):null}:{}),
  retryable:effectiveRetryable,
  location:String(location||'modules/web/native-search.mjs').slice(0,PLUGIN_LOGGING_POLICY.maxLocationChars),
  ...(repair_hint?{repair_hint:String(repair_hint).slice(0,240)}:{}),
  ...(trace_id?{trace_id:String(trace_id).slice(0,128)}:{}),
  ...(Number.isInteger(http_status)?{http_status}:{}),
  ...(provider_error?{provider_error:safeToken(String(provider_error))}:{}),
  ...(Number.isFinite(retry_after_ms)&&retry_after_ms>=0?{retry_after_ms:Math.round(retry_after_ms)}:{}),
 });
 return err;
}

/**
 * Resolve native web search capability for a (protocol, model) pair.
 * Never guesses protocol solely by model name; unknown models return UNVERIFIED.
 */
export function resolveNativeCapability({protocol,model,verifiedCapabilities=null}={}){
 if(!NATIVE_PROTOCOLS.includes(protocol)){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,{
   stage:'CAPABILITY',protocol,model,location:'modules/web/native-search.mjs:resolveNativeCapability',
   repair_hint:`Use one of: ${NATIVE_PROTOCOLS.join(', ')}.`,
  });
 }
 const normalizedModel=typeof model==='string'?model.trim().toLowerCase():'';
 if(!normalizedModel){
  return Object.freeze({
   protocol,model:'',status:'UNVERIFIED',
   toolType:ALLOWED_NATIVE_TOOL_TYPES[protocol][0],
   supportsSourcesInclude:protocol==='openai_responses',
   supportsToolCombination:protocol!=='gemini_generate_content',
   billingUnit:'unknown',
   source:'unverified',
  });
 }
 // Live-verified runtime capability override takes precedence over static catalog.
 const liveKey=`${protocol}:${normalizedModel}`;
 if(verifiedCapabilities&&typeof verifiedCapabilities==='object'){
  const live=verifiedCapabilities instanceof Map?verifiedCapabilities.get(liveKey):verifiedCapabilities[liveKey];
  if(live&&['SUPPORTED','UNSUPPORTED','UNVERIFIED'].includes(live.status)){
   return Object.freeze({
    protocol,model:normalizedModel,status:live.status,
    toolType:ALLOWED_NATIVE_TOOL_TYPES[protocol].includes(live.toolType)?live.toolType:ALLOWED_NATIVE_TOOL_TYPES[protocol][0],
    supportsSourcesInclude:Boolean(live.supportsSourcesInclude??protocol==='openai_responses'),
    supportsToolCombination:Boolean(live.supportsToolCombination??protocol!=='gemini_generate_content'),
    billingUnit:safeToken(live.billingUnit)||'unknown',
    source:'live_verified',
   });
  }
 }
 let hit=CAPABILITY_EXACT.get(liveKey)||null;
 if(!hit){
  const list=CAPABILITY_PREFIX_BY_PROTOCOL.get(protocol)||[];
  for(const entry of list){
   if(normalizedModel===entry.model||normalizedModel.startsWith(entry.model+'-')||normalizedModel.startsWith(entry.model+'.')){
    hit=entry;break;
   }
  }
 }
 if(hit){
  return Object.freeze({
   protocol,model:normalizedModel,status:hit.status,toolType:hit.toolType,
   supportsSourcesInclude:hit.supportsSourcesInclude,
   supportsToolCombination:hit.supportsToolCombination,
   billingUnit:hit.billingUnit,
   source:'catalog',
  });
 }
 return Object.freeze({
  protocol,model:normalizedModel,status:'UNVERIFIED',
  toolType:ALLOWED_NATIVE_TOOL_TYPES[protocol][0],
  supportsSourcesInclude:protocol==='openai_responses',
  supportsToolCombination:protocol!=='gemini_generate_content',
  billingUnit:'unknown',
  source:'unverified',
 });
}

/**
 * Validate and normalize a citation/grounding URL.
 * Rejects non-HTTP(S), javascript:, data:, file:, embedded credentials, control chars,
 * and private/local/metadata hosts by default.
 */
export function sanitizeCitationUrl(rawUrl,{allowPrivate=false}={}){
 if(typeof rawUrl!=='string')return null;
 const trimmed=rawUrl.trim();
 if(!trimmed||/[\u0000-\u001f\u007f]/.test(trimmed))return null;
 let parsed;
 try{parsed=new URL(trimmed);}catch{return null;}
 if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')return null;
 if(parsed.username||parsed.password)return null;
 if(!allowPrivate){
  try{assertSafeHttpUrl(parsed.href);}catch{return null;}
 }
 return parsed.href;
}

/**
 * O(n) single-pass citation/source sanitization & deduplication using a Set.
 */
export function normalizeNativeCitations(rawItems,{
 maxItems=IMAGINE_WEB_POLICY.nativeWebMaxCitations,
 provider='unknown',
 resultKind='citations',
 allowPrivate=false,
}={}){
 const seen=new Set();
 const citations=[];
 let droppedUnsafe=0;
 let totalRaw=0;
 const cap=Math.max(1,Math.min(5000,Number(maxItems)||IMAGINE_WEB_POLICY.nativeWebMaxCitations));
 for(const item of rawItems||[]){
  totalRaw++;
  if(!item||typeof item!=='object')continue;
  const url=sanitizeCitationUrl(item.url??item.uri,{allowPrivate});
  if(!url){droppedUnsafe++;continue;}
  if(seen.has(url))continue;
  seen.add(url);
  if(citations.length>=cap)continue;
  citations.push(Object.freeze({
   title:String(item.title||url).slice(0,256),
   url,
   snippet:String(item.snippet||item.cited_text||'').slice(0,512),
   source:safeToken(String(item.source||provider))||String(provider||'unknown').slice(0,64),
   start_index:validInt(item.start_index),
   end_index:validInt(item.end_index),
   citation_type:safeToken(String(item.citation_type||'url_citation'))||'url_citation',
  }));
 }
 return Object.freeze({
  result_kind:resultKind,
  citations:Object.freeze(citations),
  dropped_unsafe_urls:droppedUnsafe,
  total_raw:totalRaw,
 });
}

function assertNoSecretFields(obj,location){
 if(!obj||typeof obj!=='object')return;
 if(Array.isArray(obj)){
  for(const item of obj)assertNoSecretFields(item,location);
  return;
 }
 for(const [k,v] of Object.entries(obj)){
  if(SECRET_CONFIG_KEYS.has(String(k).toLowerCase())){
   throw createNativeWebError('WEB_INVALID_CONFIG',{
    stage:'CONFIG',location,repair_hint:'Remove secret/API key fields from model_server config.',
   });
  }
  assertNoSecretFields(v,location);
 }
}

function assertSafeNativeEndpoint(rawUrl,location){
 if(typeof rawUrl!=='string'||!rawUrl.trim()){
  throw createNativeWebError('WEB_INVALID_URL',{
   stage:'CONFIG',location,repair_hint:'Provide a valid HTTPS endpoint URL.',
  });
 }
 const parsed=assertSafeHttpUrl(rawUrl);
 if(parsed.protocol!=='https:'){
  throw createNativeWebError('WEB_UNSAFE_PROTOCOL',{
   stage:'CONFIG',location,repair_hint:'Native web search endpoints must use HTTPS.',
  });
 }
 if(parsed.search&&/[?&](key|api_key|apikey|token|access_token)=/i.test(parsed.search)){
  throw createNativeWebError('WEB_INVALID_CONFIG',{
   stage:'CONFIG',location,repair_hint:'Do not pass API keys in endpoint URL query parameters; use headers.',
  });
 }
 return parsed.href;
}

function safeModelName(model,protocol){
 if(typeof model!=='string'||!SAFE_MODEL_RE.test(model.trim())){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,{
   stage:'CONFIG',protocol,location:'modules/web/native-search.mjs:safeModelName',
   repair_hint:'Provide a valid model identifier.',
  });
 }
 return model.trim();
}

function validateToolType(protocol,requested){
 const allowed=ALLOWED_NATIVE_TOOL_TYPES[protocol];
 const toolType=requested||allowed[0];
 if(!allowed.includes(toolType)){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,{
   stage:'CONFIG',protocol,location:'modules/web/native-search.mjs:validateToolType',
   repair_hint:`Allowed tool types for ${protocol}: ${allowed.join(', ')}.`,
  });
 }
 return toolType;
}

/**
 * Shared OpenAI Responses native web_search output normalizer.
 * Reused by both `openai_responses` adapter and `backend/src/plugins/chat-api.mjs` (DUP-01).
 */
export function normalizeOpenAiNativeOutput(outputItems,{provider='openai',maxCitations=IMAGINE_WEB_POLICY.nativeWebMaxCitations}={}){
 const queries=[];
 const rawSources=[];
 const rawCitations=[];
 const textParts=[],searchIds=new Set();
 let webSearchCalls=0;
 if(!Array.isArray(outputItems)){
  return Object.freeze({
   result_kind:'citations',
   answer_preview:'',
   queries:Object.freeze([]),
   citations:Object.freeze([]),
   sources:Object.freeze([]),
   dropped_unsafe_urls:0,
   web_search_calls:0,
  });
 }
 for(const item of outputItems){
  if(!item||typeof item!=='object')continue;
  if(item.type==='web_search_call'){
   if(!item.id||!searchIds.has(item.id)){webSearchCalls++;if(item.id)searchIds.add(item.id);}
   const q=item.action?.query;
   if(typeof q==='string'&&q.trim()&&!queries.includes(q.trim()))queries.push(q.trim().slice(0,256));
   if(Array.isArray(item.action?.sources)){
    for(const src of item.action.sources){
     if(src&&typeof src==='object'&&typeof src.url==='string'){
      rawSources.push({url:src.url,title:src.title||src.url,snippet:'',source:provider,citation_type:'search_source'});
     }
    }
   }
  }else if(item.type==='message'&&Array.isArray(item.content)){
   for(const block of item.content){
    if(block?.type==='output_text'&&typeof block.text==='string'){
     textParts.push(block.text);
     if(Array.isArray(block.annotations)){
      for(const ann of block.annotations){
       if(ann?.type==='url_citation'&&typeof ann.url==='string'){
        rawCitations.push({
         url:ann.url,
         title:ann.title||ann.url,
         snippet:'',
         start_index:ann.start_index,
         end_index:ann.end_index,
         source:provider,
         citation_type:'url_citation',
        });
       }
      }
     }
    }
   }
  }
 }
 const citNorm=normalizeNativeCitations(rawCitations,{maxItems:maxCitations,provider,resultKind:'citations'});
 const srcNorm=normalizeNativeCitations(rawSources,{maxItems:maxCitations,provider,resultKind:'citations'});
 return Object.freeze({
  result_kind:'citations',
  answer_preview:textParts.join('\n').slice(0,1024),
  queries:Object.freeze(queries),
  citations:citNorm.citations,
  sources:srcNorm.citations,
  dropped_unsafe_urls:citNorm.dropped_unsafe_urls+srcNorm.dropped_unsafe_urls,
  web_search_calls:webSearchCalls,
 });
}

function createOpenAiResponsesAdapter(){
 return Object.freeze({
  protocol:'openai_responses',
  buildRequest({model,query,endpoint,apiKey,toolType,options={}}){
   const validModel=safeModelName(model,'openai_responses');
   const validTool=validateToolType('openai_responses',toolType);
   const target=assertSafeNativeEndpoint(endpoint||DEFAULT_NATIVE_ENDPOINTS.openai_responses,'modules/web/native-search.mjs:openai.buildRequest');
   const tool={type:validTool};
   if(options.allowedDomains&&Array.isArray(options.allowedDomains)&&options.allowedDomains.length){
    tool.filters={allowed_domains:options.allowedDomains.slice(0,20).map(d=>String(d).trim()).filter(Boolean)};
   }
   if(['low','medium','high'].includes(options.searchContextSize)){
    tool.search_context_size=options.searchContextSize;
   }
   const body={
    model:validModel,
    input:[{role:'user',content:query}],
    tools:[tool],
    include:['web_search_call.action.sources'],
    store:false,
    ...(validInt(options.maxOutputTokens)?{max_output_tokens:options.maxOutputTokens}:{}),
   };
   return {
    url:target,
    headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},
    body,
    toolType:validTool,
   };
  },
  parseResponse(data,{provider='openai'}={}){
   if(!data||typeof data!=='object'||Array.isArray(data)){
    throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
     stage:'PARSE',provider,protocol:'openai_responses',
     repair_hint:'Expected JSON object from OpenAI Responses API.',
    });
   }
   if(data.status==='failed'||data.error){
    const pe=safeToken(data.error?.code||data.error?.type);
    const code=pe==='unsupported_tool'||pe==='invalid_tool'?NATIVE_WEB_ERROR_CODES.TOOL_REJECTED:NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE;
    throw createNativeWebError(code,{
     stage:'PROVIDER_RESPONSE',provider,protocol:'openai_responses',provider_error:pe,
     repair_hint:'Check model and web_search tool compatibility in Responses API.',
    });
   }
   if(!Array.isArray(data.output)){
    throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
     stage:'PARSE',provider,protocol:'openai_responses',
     repair_hint:'Missing output array in OpenAI Responses API response.',
    });
   }
   const normalized=normalizeOpenAiNativeOutput(data.output,{provider});
   const u=data.usage;
   const inputTokens=validInt(u?.input_tokens);
   const outputTokens=validInt(u?.output_tokens);
   const cachedTokens=validInt(u?.input_tokens_details?.cached_tokens);
   const reasoningTokens=validInt(u?.output_tokens_details?.reasoning_tokens);
   const totalTokens=validInt(u?.total_tokens);
   const hasUsage=u&&typeof u==='object'&&(inputTokens!==null||outputTokens!==null||totalTokens!==null);
   const results=(normalized.citations.length?normalized.citations:normalized.sources).map(c=>Object.freeze({
    title:c.title,url:c.url,snippet:c.snippet,source:c.source,published_at:null,result_kind:'citations',
   }));
   return {
    result_kind:'citations',
    answer_preview:normalized.answer_preview,
    queries:normalized.queries,
    citations:normalized.citations,
    sources:normalized.sources,
    results:Object.freeze(results),
    dropped_unsafe_urls:normalized.dropped_unsafe_urls,
    usage:Object.freeze({
     input_tokens:inputTokens,
     output_tokens:outputTokens,
     reasoning_tokens:reasoningTokens,
     cached_tokens:cachedTokens,
     total_tokens:totalTokens,
     web_search_calls:normalized.web_search_calls,
     billable_search_units:normalized.web_search_calls,
     billing_unit:'search_call',
     cost_estimate:null,
     usage_source:hasUsage?'provider':'unknown',
    }),
   };
  },
 });
}

function createAnthropicMessagesAdapter(){
 return Object.freeze({
  protocol:'anthropic_messages',
  buildRequest({model,query,endpoint,apiKey,toolType,options={}}){
   const validModel=safeModelName(model,'anthropic_messages');
   const validTool=validateToolType('anthropic_messages',toolType);
   const target=assertSafeNativeEndpoint(endpoint||DEFAULT_NATIVE_ENDPOINTS.anthropic_messages,'modules/web/native-search.mjs:anthropic.buildRequest');
   const tool={type:validTool,name:'web_search'};
   if(validInt(options.maxUses)&&options.maxUses>0)tool.max_uses=Math.min(20,options.maxUses);
   if(Array.isArray(options.allowedDomains)&&options.allowedDomains.length){
    tool.allowed_domains=options.allowedDomains.slice(0,20).map(d=>String(d).trim()).filter(Boolean);
   }
   if(Array.isArray(options.blockedDomains)&&options.blockedDomains.length){
    tool.blocked_domains=options.blockedDomains.slice(0,20).map(d=>String(d).trim()).filter(Boolean);
   }
   const body={
    model:validModel,
    max_tokens:validInt(options.maxOutputTokens)&&options.maxOutputTokens>0?options.maxOutputTokens:1024,
    messages:[{role:'user',content:query}],
    tools:[tool],
   };
   return {
    url:target,
    headers:{
     'Content-Type':'application/json',
     'x-api-key':apiKey,
     'anthropic-version':typeof options.anthropicVersion==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(options.anthropicVersion)?options.anthropicVersion:'2023-06-01',
    },
    body,
    toolType:validTool,
   };
  },
  parseResponse(data,{provider='anthropic'}={}){
   if(!data||typeof data!=='object'||Array.isArray(data)||!Array.isArray(data.content)){
    throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
     stage:'PARSE',provider,protocol:'anthropic_messages',
     repair_hint:'Missing content array in Anthropic Messages response.',
    });
   }
   const queries=[];
   const rawSources=[];
   const rawCitations=[];
   const textParts=[];
   let toolUseBlocks=0;
   for(const block of data.content){
    if(!block||typeof block!=='object')continue;
    if(block.type==='server_tool_use'&&block.name==='web_search'){
     toolUseBlocks++;
     const q=block.input?.query;
     if(typeof q==='string'&&q.trim()&&!queries.includes(q.trim()))queries.push(q.trim().slice(0,256));
    }else if(block.type==='web_search_tool_result'){
     if(block.content&&!Array.isArray(block.content)&&block.content.type==='web_search_tool_result_error'){
      const errType=safeToken(block.content.error_code||block.content.error_type);
      const isRate=errType==='too_many_requests';
      throw createNativeWebError(isRate?NATIVE_WEB_ERROR_CODES.RATE_LIMITED:NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,{
       stage:'PROVIDER_RESPONSE',provider,protocol:'anthropic_messages',provider_error:errType,
       retryable:isRate,
       repair_hint:isRate?'Wait before retrying Anthropic web_search.':'Verify Anthropic web_search tool configuration and domain filters.',
      });
     }
     if(Array.isArray(block.content)){
      for(const r of block.content){
       if(r?.type==='web_search_result'&&typeof r.url==='string'){
        rawSources.push({
         url:r.url,
         title:r.title||r.url,
         snippet:'',
         source:provider,
         citation_type:'web_search_result',
        });
       }
      }
     }
    }else if(block.type==='text'&&typeof block.text==='string'){
     textParts.push(block.text);
     if(Array.isArray(block.citations)){
      for(const c of block.citations){
       if(c?.type==='web_search_result_location'&&typeof c.url==='string'){
        rawCitations.push({
         url:c.url,
         title:c.title||c.url,
         snippet:c.cited_text||'',
         source:provider,
         citation_type:'web_search_result_location',
        });
       }
      }
     }
    }
   }
   const citNorm=normalizeNativeCitations(rawCitations,{provider,resultKind:'citations'});
   const srcNorm=normalizeNativeCitations(rawSources,{provider,resultKind:'citations'});
   const u=data.usage;
   const inputTokens=validInt(u?.input_tokens);
   const outputTokens=validInt(u?.output_tokens);
   const cachedTokens=validInt(u?.cache_read_input_tokens);
   const totalTokens=(inputTokens!==null&&outputTokens!==null)?inputTokens+outputTokens:null;
   const providerSearchReqs=validInt(u?.server_tool_use?.web_search_requests);
   const webSearchCalls=providerSearchReqs!==null?providerSearchReqs:(toolUseBlocks>0?toolUseBlocks:null);
   const hasUsage=u&&typeof u==='object'&&(inputTokens!==null||outputTokens!==null||providerSearchReqs!==null);
   const results=(citNorm.citations.length?citNorm.citations:srcNorm.citations).map(c=>Object.freeze({
    title:c.title,url:c.url,snippet:c.snippet,source:c.source,published_at:null,result_kind:'citations',
   }));
   return {
    result_kind:'citations',
    answer_preview:textParts.join('\n').slice(0,1024),
    queries:Object.freeze(queries),
    citations:citNorm.citations,
    sources:srcNorm.citations,
    results:Object.freeze(results),
    dropped_unsafe_urls:citNorm.dropped_unsafe_urls+srcNorm.dropped_unsafe_urls,
    usage:Object.freeze({
     input_tokens:inputTokens,
     output_tokens:outputTokens,
     reasoning_tokens:null,
     cached_tokens:cachedTokens,
     total_tokens:totalTokens,
     web_search_calls:webSearchCalls,
     billable_search_units:providerSearchReqs,
     billing_unit:'search_request',
     cost_estimate:null,
     usage_source:hasUsage?'provider':'unknown',
    }),
   };
  },
 });
}

function createGeminiGenerateContentAdapter(){
 return Object.freeze({
  protocol:'gemini_generate_content',
  buildRequest({model,query,endpoint,apiKey,toolType,options={}}){
   const validModel=safeModelName(model,'gemini_generate_content');
   validateToolType('gemini_generate_content',toolType);
   const base=endpoint||DEFAULT_NATIVE_ENDPOINTS.gemini_generate_content;
   const fullUrl=base.includes(':generateContent')?base:`${base.replace(/\/+$/,'')}/${encodeURIComponent(validModel)}:generateContent`;
   // CRITICAL SECURITY: Pass Gemini API key exclusively via header, NEVER in URL ?key=.
   const target=assertSafeNativeEndpoint(fullUrl,'modules/web/native-search.mjs:gemini.buildRequest');
   const body={
    contents:[{role:'user',parts:[{text:query}]}],
    tools:[{google_search:{}}],
    ...(validInt(options.maxOutputTokens)&&options.maxOutputTokens>0?{generationConfig:{maxOutputTokens:options.maxOutputTokens}}:{}),
   };
   return {
    url:target,
    headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},
    body,
    toolType:'google_search',
   };
  },
  parseResponse(data,{provider='google',capability=null}={}){
   if(!data||typeof data!=='object'||Array.isArray(data)||!Array.isArray(data.candidates)||!data.candidates.length){
    throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
     stage:'PARSE',provider,protocol:'gemini_generate_content',
     repair_hint:'Missing candidates array in Gemini generateContent response.',
    });
   }
   const candidate=data.candidates[0]||{};
   const parts=Array.isArray(candidate.content?.parts)?candidate.content.parts:[];
   const textParts=parts.map(p=>typeof p?.text==='string'?p.text:'').filter(Boolean);
   const gm=candidate.groundingMetadata&&typeof candidate.groundingMetadata==='object'?candidate.groundingMetadata:null;
   const queries=[];
   if(Array.isArray(gm?.webSearchQueries)){
    for(const q of gm.webSearchQueries){
     if(typeof q==='string'&&q.trim()&&!queries.includes(q.trim()))queries.push(q.trim().slice(0,256));
    }
   }
   const rawChunks=[];
   if(Array.isArray(gm?.groundingChunks)){
    for(const ch of gm.groundingChunks){
     if(ch?.web&&typeof ch.web.uri==='string'){
      rawChunks.push({
       url:ch.web.uri,
       title:ch.web.title||ch.web.uri,
       snippet:'',
       source:provider,
       citation_type:'grounding_chunk',
      });
     }
    }
   }
   const supports=Array.isArray(gm?.groundingSupports)?gm.groundingSupports.map(s=>({
    text:typeof s?.segment?.text==='string'?s.segment.text.slice(0,512):'',
    chunk_indices:Array.isArray(s?.groundingChunkIndices)?s.groundingChunkIndices.filter(validInt):[],
   })):[];
   const chunkNorm=normalizeNativeCitations(rawChunks,{provider,resultKind:'grounding'});
   const um=data.usageMetadata;
   const inputTokens=validInt(um?.promptTokenCount);
   const outputTokens=validInt(um?.candidatesTokenCount);
   const reasoningTokens=validInt(um?.thoughtsTokenCount);
   const cachedTokens=validInt(um?.cachedContentTokenCount);
   const totalTokens=validInt(um?.totalTokenCount);
   const hasUsage=um&&typeof um==='object'&&(inputTokens!==null||outputTokens!==null||totalTokens!==null);
   const billingUnit=capability?.billingUnit||'unknown';
   const billableUnits=!gm?null:(billingUnit==='search_query'?queries.length:(billingUnit==='prompt'?(queries.length>0?1:0):null));
   const results=chunkNorm.citations.map(c=>Object.freeze({
    title:c.title,url:c.url,snippet:c.snippet,source:c.source,published_at:null,result_kind:'grounding',
   }));
   return {
    result_kind:'grounding',
    answer_preview:textParts.join('\n').slice(0,1024),
    queries:Object.freeze(queries),
    citations:chunkNorm.citations,
    sources:chunkNorm.citations,
    grounding_supports:Object.freeze(supports),
    results:Object.freeze(results),
    dropped_unsafe_urls:chunkNorm.dropped_unsafe_urls,
    usage:Object.freeze({
     input_tokens:inputTokens,
     output_tokens:outputTokens,
     reasoning_tokens:reasoningTokens,
     cached_tokens:cachedTokens,
     total_tokens:totalTokens,
     web_search_calls:gm?queries.length:null,
     billable_search_units:billableUnits,
     billing_unit:billingUnit,
     cost_estimate:null,
     usage_source:hasUsage?'provider':'unknown',
    }),
   };
  },
 });
}

/**
 * Standard 08 extensible protocol transpiler registry.
 * Adding a 4th protocol component does not require changing executeNativeWebSearch.
 */
export function createNativeProtocolRegistry(initialAdapters=[
 createOpenAiResponsesAdapter(),
 createAnthropicMessagesAdapter(),
 createGeminiGenerateContentAdapter(),
]){
 const adapters=new Map();
 for(const adapter of initialAdapters){
  if(adapter&&typeof adapter.protocol==='string')adapters.set(adapter.protocol,adapter);
 }
 return Object.freeze({
  get:protocol=>adapters.get(protocol)||null,
  has:protocol=>adapters.has(protocol),
  list:()=>Object.freeze([...adapters.keys()]),
  register(adapter){
   if(!adapter||typeof adapter.protocol!=='string'||typeof adapter.buildRequest!=='function'||typeof adapter.parseResponse!=='function'){
    throw createNativeWebError('WEB_INVALID_CONFIG',{
     stage:'REGISTRY',location:'modules/web/native-search.mjs:register',
     repair_hint:'Adapter must expose protocol, buildRequest, and parseResponse.',
    });
   }
   adapters.set(adapter.protocol,Object.freeze(adapter));
  },
 });
}

export const defaultNativeProtocolRegistry=createNativeProtocolRegistry();

/**
 * Resolve `system` vs `custom` Native Web Search config (PR-03).
 * Never guesses protocol solely from model name; fails closed on unsupported protocols/models/configs.
 */
export function resolveNativeWebSearchConfig({
 mode='system',
 agentConfig=null,
 customConfig=null,
 modelServerStore=null,
 actorId=null,
 id=null,
 verifiedCapabilities=null,
 registry=defaultNativeProtocolRegistry,
}={}){
 if(mode!=='system'&&mode!=='custom'){
  throw createNativeWebError('WEB_INVALID_CONFIG',{
   stage:'MODE_RESOLVE',repair_hint:'mode must be "system" or "custom".',
  });
 }
 if(mode==='system'){
  const cfg=agentConfig&&typeof agentConfig==='object'?agentConfig:{};
  let protocol=cfg.protocol||null;
  if(!protocol){
   if(cfg.provider==='openai'||cfg.modelMode==='web')protocol='openai_responses';
   else if(cfg.provider==='anthropic')protocol='anthropic_messages';
   else if(cfg.provider==='google'||cfg.provider==='gemini')protocol='gemini_generate_content';
  }
  if(!protocol||(!NATIVE_PROTOCOLS.includes(protocol)&&!registry.has(protocol))){
   throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,{
    stage:'MODE_RESOLVE',provider:cfg.provider??null,protocol,model:cfg.model??null,
    repair_hint:'Specify an explicit supported protocol (openai_responses, anthropic_messages, or gemini_generate_content).',
   });
  }
  const model=safeModelName(cfg.model||'',protocol);
  const endpoint=assertSafeNativeEndpoint(cfg.endpoint||DEFAULT_NATIVE_ENDPOINTS[protocol],'modules/web/native-search.mjs:resolveNativeWebSearchConfig');
  const capability=NATIVE_PROTOCOLS.includes(protocol)
   ?resolveNativeCapability({protocol,model,verifiedCapabilities})
   :Object.freeze({protocol,model:model.toLowerCase(),status:'UNVERIFIED',toolType:cfg.toolType||protocol,supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'unknown',source:'unverified'});
  const toolType=NATIVE_PROTOCOLS.includes(protocol)?validateToolType(protocol,cfg.toolType||capability.toolType):(cfg.toolType||capability.toolType);
  return Object.freeze({
   mode:'system',
   provider:cfg.provider||PROTOCOL_DEFAULT_PROVIDER[protocol]||protocol,
   protocol,
   model,
   endpoint,
   toolType,
   keyHandle:typeof cfg.keyHandle==='string'?cfg.keyHandle:`system:${protocol}`,
   configVersion:typeof cfg.configVersion==='string'?cfg.configVersion:'system:v1',
   capability,
   shareable:false,
  });
 }
 // custom mode: strictly validated, allowlisted, secret-free config from modelServerStore or customConfig.
 let raw=customConfig;
 let configVersion='custom:inline:v1';
 if(!raw&&modelServerStore&&typeof modelServerStore.inspect==='function'){
  const targetId=id||'openai-web-search';
  const info=modelServerStore.inspect(actorId,targetId);
  raw=info?.config||null;
  configVersion=`custom:${targetId}:v${info?.version??0}`;
 }
 if(!raw||typeof raw!=='object'||Array.isArray(raw)){
  throw createNativeWebError('WEB_INVALID_CONFIG',{
   stage:'MODE_RESOLVE',repair_hint:'Provide a valid custom model_server config.',
  });
 }
 assertNoSecretFields(raw,'modules/web/native-search.mjs:resolveNativeWebSearchConfig');
 const protocol=raw.protocol||raw.requestSchema?.protocol||(
  raw.provider==='openai'?'openai_responses':
  raw.provider==='anthropic'?'anthropic_messages':
  (raw.provider==='google'||raw.provider==='gemini')?'gemini_generate_content':null
 );
 if(!protocol||(!NATIVE_PROTOCOLS.includes(protocol)&&!registry.has(protocol))){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,{
   stage:'MODE_RESOLVE',provider:raw.provider??null,protocol,model:raw.model??null,
   repair_hint:`Custom config protocol must be one of: ${NATIVE_PROTOCOLS.join(', ')}.`,
  });
 }
 const rawTool=raw.requestSchema?.type||raw.toolName;
 const toolType=NATIVE_PROTOCOLS.includes(protocol)?validateToolType(protocol,rawTool):String(rawTool||protocol);
 const endpoint=assertSafeNativeEndpoint(raw.endpoint||DEFAULT_NATIVE_ENDPOINTS[protocol],'modules/web/native-search.mjs:resolveNativeWebSearchConfig');
 const model=raw.model?safeModelName(raw.model,protocol):(
  protocol==='openai_responses'?'gpt-4.1':
  protocol==='anthropic_messages'?'claude-sonnet-4':
  'gemini-2.5-flash'
 );
 const capability=NATIVE_PROTOCOLS.includes(protocol)
  ?resolveNativeCapability({protocol,model,verifiedCapabilities})
  :Object.freeze({protocol,model:model.toLowerCase(),status:'UNVERIFIED',toolType,supportsSourcesInclude:false,supportsToolCombination:false,billingUnit:'unknown',source:'unverified'});
 return Object.freeze({
  mode:'custom',
  provider:raw.provider||PROTOCOL_DEFAULT_PROVIDER[protocol]||protocol,
  protocol,
  model,
  endpoint,
  toolType,
  keyHandle:typeof raw.keyHandle==='string'?raw.keyHandle:`custom:${raw.id||protocol}`,
  configVersion,
  capability,
  shareable:false,
 });
}

function parseRetryAfterMs(headerVal,capMs){
 if(!headerVal)return null;
 const trimmed=String(headerVal).trim();
 if(/^\d+(\.\d+)?$/.test(trimmed)){
  const ms=Math.round(Number(trimmed)*1000);
  return Math.max(0,Math.min(capMs,ms));
 }
 const dateMs=Date.parse(trimmed);
 if(Number.isFinite(dateMs)){
  return Math.max(0,Math.min(capMs,dateMs-Date.now()));
 }
 return null;
}

async function readBoundedText(res,maxBytes,signal){
 if(!res?.body||typeof res.body.getReader!=='function'){
  const text=await res.text();
  if(new TextEncoder().encode(text).byteLength>maxBytes){
   throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
    stage:'RESPONSE_READ',repair_hint:'Provider response exceeded allowed size limit.',
   });
  }
  return text;
 }
 const reader=res.body.getReader();
 const decoder=new TextDecoder();
 let bytes=0,text='';
 try{
  while(true){
   signal?.throwIfAborted();
   const {value,done}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>maxBytes){
    await reader.cancel().catch(()=>{});
    throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
     stage:'RESPONSE_READ',repair_hint:'Provider response exceeded allowed size limit.',
    });
   }
   text+=decoder.decode(value,{stream:true});
  }
  text+=decoder.decode();
 }finally{
  try{reader.releaseLock();}catch{}
 }
 return text;
}

async function sleepWithAbort(ms,signal,customSleep){
 if(ms<=0)return;
 if(typeof customSleep==='function'){
  signal?.throwIfAborted();
  await customSleep(ms,signal);
  signal?.throwIfAborted();
  return;
 }
 await new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(createNativeWebError('PLUGIN_CANCELLED',{stage:'RETRY_WAIT',retryable:false}));return;}
  const onAbort=()=>{clearTimeout(timer);reject(createNativeWebError('PLUGIN_CANCELLED',{stage:'RETRY_WAIT',retryable:false}));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);
  signal?.addEventListener('abort',onAbort,{once:true});
 });
}

function classifyHttpFailure(status,bodyText,{provider,protocol,model,traceId,retryAfterMs}){
 let providerErr=null;
 let hint=null;
 try{
  const parsed=JSON.parse(bodyText);
  providerErr=safeToken(parsed?.error?.code||parsed?.error?.type||parsed?.error?.status||parsed?.code);
  const msg=typeof parsed?.error?.message==='string'?parsed.error.message.toLowerCase():'';
  if(status===400||status===422){
   if(/model.*not.*support|unsupported.*model|does not support/.test(msg)){
    return createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,{
     stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
     retryable:false,repair_hint:'Select a model verified to support native web search.',
    });
   }
   if(/tool|web_search|google_search|unknown parameter|invalid.*type/.test(msg)){
    return createNativeWebError(NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,{
     stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
     retryable:false,repair_hint:'Check tool schema version and allowed parameters for this provider.',
    });
   }
  }
 }catch{}
 if(status>=300&&status<400){
  return createNativeWebError(NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,{
   stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,retryable:false,
   repair_hint:'Upstream redirect blocked to protect API credentials.',
  });
 }
 if(status===401||status===403){
  return createNativeWebError(NATIVE_WEB_ERROR_CODES.AUTH_FAILED,{
   stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
   retryable:false,repair_hint:'Verify provider API key and web search permissions.',
  });
 }
 if(status===404||status===405||status===501){
  return createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,{
   stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
   retryable:false,repair_hint:'Endpoint does not support the configured native web search protocol.',
  });
 }
 if(status===429){
  return createNativeWebError(NATIVE_WEB_ERROR_CODES.RATE_LIMITED,{
   stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
   retryable:true,retry_after_ms:retryAfterMs,
   repair_hint:'Provider rate-limited native web search; wait before retrying.',
  });
 }
 if(status>=500){
  return createNativeWebError(NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,{
   stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
   retryable:true,repair_hint:'Provider returned a temporary server error; retry later.',
  });
 }
 return createNativeWebError(NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,{
  stage:'HTTP',provider,protocol,model,trace_id:traceId,http_status:status,provider_error:providerErr,
  retryable:false,repair_hint:hint||'Provider rejected native web search request.',
 });
}

function emitAudit(audit,event){
 if(typeof audit!=='function')return;
 try{
  audit(Object.freeze({
   schema_version:PLUGIN_LOGGING_POLICY.schemaVersion,
   event_id:crypto.randomUUID(),
   timestamp_utc:new Date().toISOString(),
   ...event,
  }));
 }catch{}
}

/**
 * Execute a Native Web Search request with bounded retries, jitter, Retry-After,
 * strict timeout (clearable AbortController), cancellation, SSRF safety, and
 * structured Standard 12 audit events. Never logs secrets or raw query text.
 */
export async function executeNativeWebSearch({
 query,
 mode='system',
 agentConfig=null,
 customConfig=null,
 modelServerStore=null,
 actorId=null,
 id=null,
 apiKey=null,
 fetcher=globalThis.fetch,
 signal=null,
 traceId=null,
 operationId=null,
 verifiedCapabilities=null,
 registry=defaultNativeProtocolRegistry,
 maxRetries=IMAGINE_WEB_POLICY.nativeWebMaxRetries,
 retryBaseMs=IMAGINE_WEB_POLICY.nativeWebRetryBaseMs,
 retryMaxMs=IMAGINE_WEB_POLICY.nativeWebRetryMaxMs,
 timeoutMs=IMAGINE_WEB_POLICY.nativeWebTimeoutMs,
 allowUnverifiedModel=true,
 random=Math.random,
 sleep=null,
 audit=null,
 options={},
}={}){
 const started=performance.now();
 const tid=traceId||crypto.randomUUID();
 const oid=operationId||crypto.randomUUID();
 const cleanQuery=typeof query==='string'?query.trim():'';
 if(!cleanQuery||cleanQuery.length>IMAGINE_WEB_POLICY.nativeWebMaxQueryChars){
  throw createNativeWebError('WEB_INVALID_CONFIG',{
   stage:'VALIDATE_INPUT',trace_id:tid,
   repair_hint:`Provide a non-empty query of at most ${IMAGINE_WEB_POLICY.nativeWebMaxQueryChars} characters.`,
  });
 }
 const resolved=resolveNativeWebSearchConfig({
  mode,agentConfig,customConfig,modelServerStore,actorId,id,verifiedCapabilities,registry,
 });
 if(resolved.capability.status==='UNSUPPORTED'){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,{
   stage:'CAPABILITY',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
   repair_hint:'Switch to a model that supports native web search.',
  });
 }
 if(resolved.capability.status==='UNVERIFIED'&&!allowUnverifiedModel){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,{
   stage:'CAPABILITY',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
   repair_hint:'Calibrate or allow unverified models before executing native web search.',
  });
 }
 if(typeof apiKey!=='string'||!apiKey.trim()||/[\r\n]/.test(apiKey)){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,{
   stage:'CREDENTIALS',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
   repair_hint:'Configure a valid provider API key on the trusted backend.',
  });
 }
 const adapter=registry.get(resolved.protocol);
 if(!adapter){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,{
   stage:'REGISTRY',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
  });
 }
 const built=adapter.buildRequest({
  model:resolved.model,query:cleanQuery,endpoint:resolved.endpoint,apiKey:apiKey.trim(),toolType:resolved.toolType,options,
 });
 const boundedRetries=Math.max(0,Math.min(5,Number.isInteger(maxRetries)?maxRetries:IMAGINE_WEB_POLICY.nativeWebMaxRetries));
 const bodyStr=JSON.stringify(built.body);
 let lastError=null;
 let attempts=0;

 for(let attempt=0;attempt<=boundedRetries;attempt++){
  if(signal?.aborted){
   throw createNativeWebError('PLUGIN_CANCELLED',{
    stage:'CANCELLED',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,retryable:false,
   });
  }
  attempts=attempt+1;
  const controller=new AbortController();
  let timedOut=false;
  const onParentAbort=()=>controller.abort(signal.reason);
  signal?.addEventListener('abort',onParentAbort,{once:true});
  const timer=setTimeout(()=>{timedOut=true;controller.abort(new Error('TIMEOUT'));},Math.max(50,timeoutMs));
  let res;
  try{
   res=await fetcher(built.url,{
    method:'POST',
    headers:built.headers,
    body:bodyStr,
    redirect:'manual',
    signal:controller.signal,
   });
  }catch(e){
   clearTimeout(timer);
   signal?.removeEventListener('abort',onParentAbort);
   if(signal?.aborted){
    throw createNativeWebError('PLUGIN_CANCELLED',{
     stage:'CANCELLED',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,retryable:false,
    });
   }
   // Standard 07.6: Never blindly retry ambiguous post-send timeouts/network failures.
   const err=createNativeWebError(NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,{
    stage:'FETCH',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
    retryable:Boolean(options.retryAmbiguous),
    repair_hint:timedOut?'Native web search request timed out; outcome unknown.':'Could not reach provider; outcome unknown.',
   });
   emitAudit(audit,{
    category:'HTTP',severity:'ERROR',plugin_id:'web',task_id:'native-search',
    trace_id:tid,operation_id:oid,status:'ERROR',error_code:err.code,
    message:timedOut?'Native web search request timed out.':'Native web search fetch failed.',
    duration_ms:Math.round(performance.now()-started),
    attributes:{provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,attempt:attempts,http_status:null,timeout:timedOut},
   });
   if(options.retryAmbiguous&&attempt<boundedRetries){
    const waitMs=Math.min(retryMaxMs,Math.round(retryBaseMs*(2**attempt)*(0.5+0.5*random())));
    lastError=err;
    await sleepWithAbort(waitMs,signal,sleep);
    continue;
   }
   throw err;
  }

  let bodyText='';
  try{
   bodyText=await readBoundedText(res,IMAGINE_WEB_POLICY.nativeWebMaxResponseBytes,controller.signal);
  }catch(readErr){
   clearTimeout(timer);
   signal?.removeEventListener('abort',onParentAbort);
   if(signal?.aborted){
    throw createNativeWebError('PLUGIN_CANCELLED',{stage:'CANCELLED',trace_id:tid,retryable:false});
   }
   if(readErr?.diagnostic)throw readErr;
   throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
    stage:'RESPONSE_READ',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
    http_status:res.status,repair_hint:'Failed to read provider response stream.',
   });
  }finally{
   clearTimeout(timer);
   signal?.removeEventListener('abort',onParentAbort);
  }

  if(!res.ok){
   const retryAfterMs=parseRetryAfterMs(res.headers?.get?.('retry-after'),retryMaxMs);
   const err=classifyHttpFailure(res.status,bodyText,{
    provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,traceId:tid,retryAfterMs,
   });
   const canRetry=(res.status===429||res.status>=500)&&attempt<boundedRetries&&err.diagnostic.retryable;
   emitAudit(audit,{
    category:'HTTP',severity:canRetry?'WARN':'ERROR',plugin_id:'web',task_id:canRetry?'RETRY':'native-search',
    trace_id:tid,operation_id:oid,status:canRetry?'RETRY':'ERROR',error_code:err.code,
    message:`Native web search HTTP ${res.status}`,
    duration_ms:Math.round(performance.now()-started),
    attributes:{provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,attempt:attempts,http_status:res.status,retrying:canRetry},
   });
   if(canRetry){
    lastError=err;
    const expMs=Math.min(retryMaxMs,retryBaseMs*(2**attempt));
    const waitMs=retryAfterMs!==null?Math.min(retryMaxMs,retryAfterMs):Math.round(expMs*(0.5+0.5*random()));
    await sleepWithAbort(waitMs,signal,sleep);
    continue;
   }
   throw err;
  }

  let data;
  try{data=JSON.parse(bodyText);}catch{
   throw createNativeWebError(NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,{
    stage:'PARSE',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
    http_status:res.status,repair_hint:'Provider returned malformed JSON.',
   });
  }
  const parsed=adapter.parseResponse(data,{model:resolved.model,provider:resolved.provider,capability:resolved.capability});
  emitAudit(audit,{
   category:'HTTP',severity:'INFO',plugin_id:'web',task_id:'native-search',
   trace_id:tid,operation_id:oid,status:'SUCCESS',error_code:null,
   message:'Native web search completed.',
   duration_ms:Math.round(performance.now()-started),
   attributes:{
    provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,
    attempt:attempts,http_status:res.status,result_kind:parsed.result_kind,
    citations:parsed.citations.length,dropped_unsafe_urls:parsed.dropped_unsafe_urls,
    web_search_calls:parsed.usage.web_search_calls,
   },
  });
  return Object.freeze({
   mode:resolved.mode,
   provider:resolved.provider,
   protocol:resolved.protocol,
   model:resolved.model,
   config_version:resolved.configVersion,
   ...parsed,
   capability:resolved.capability,
   attempts,
   trace_id:tid,
   operation_id:oid,
   shareable:false,
  });
 }
 throw lastError||createNativeWebError(NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,{stage:'RETRY',trace_id:tid});
}

/**
 * Probe / calibrate a Native Web Search provider safely.
 * `dryRun: true` validates config, SSRF, tool allowlist, and capability without network calls.
 * Live probes require explicit `confirmLiveProbe: true` and execute at most 1 bounded attempt.
 */
export async function probeNativeWebSearch({
 mode='system',
 agentConfig=null,
 customConfig=null,
 modelServerStore=null,
 actorId=null,
 id=null,
 apiKey=null,
 dryRun=false,
 confirmLiveProbe=false,
 fetcher=globalThis.fetch,
 signal=null,
 traceId=null,
 registry=defaultNativeProtocolRegistry,
 audit=null,
}={}){
 const tid=traceId||crypto.randomUUID();
 const resolved=resolveNativeWebSearchConfig({
  mode,agentConfig,customConfig,modelServerStore,actorId,id,registry,
 });
 if(dryRun){
  return Object.freeze({
   status:'DRY_RUN_OK',
   ok:true,
   dry_run:true,
   mode:resolved.mode,
   provider:resolved.provider,
   protocol:resolved.protocol,
   model:resolved.model,
   config_version:resolved.configVersion,
   capability:resolved.capability,
   request_preview:Object.freeze({
    endpoint:resolved.endpoint,
    method:'POST',
    tool_type:resolved.toolType,
    headers_redacted:Object.freeze(
     resolved.protocol==='anthropic_messages'?['Content-Type','x-api-key','anthropic-version']:
     resolved.protocol==='gemini_generate_content'?['Content-Type','x-goog-api-key']:
     ['Content-Type','Authorization']
    ),
   }),
   trace_id:tid,
  });
 }
 if(!confirmLiveProbe){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.CALIBRATION_FAILED,{
   stage:'CONSENT',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
   retryable:false,repair_hint:'Live calibration sends a billed provider call; pass confirmLiveProbe: true or use dryRun: true.',
  });
 }
 if(resolved.capability.status==='UNSUPPORTED'){
  throw createNativeWebError(NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,{
   stage:'CAPABILITY',provider:resolved.provider,protocol:resolved.protocol,model:resolved.model,trace_id:tid,
   retryable:false,repair_hint:'Select a model that supports native web search.',
  });
 }
 const res=await executeNativeWebSearch({
  query:'connectivity check',
  mode,agentConfig,customConfig,modelServerStore,actorId,id,apiKey,fetcher,signal,traceId:tid,registry,audit,
  maxRetries:0,
  allowUnverifiedModel:true,
  options:{maxOutputTokens:IMAGINE_WEB_POLICY.nativeWebProbeMaxTokens,maxUses:1},
 });
 return Object.freeze({
  status:'OK',
  ok:true,
  dry_run:false,
  mode:res.mode,
  provider:res.provider,
  protocol:res.protocol,
  model:res.model,
  config_version:res.config_version,
  result_kind:res.result_kind,
  usage:res.usage,
  capability:Object.freeze({...res.capability,status:'SUPPORTED',source:'live_verified'}),
  trace_id:tid,
 });
}
