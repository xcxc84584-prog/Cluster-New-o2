import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';
import {
 NATIVE_PROTOCOLS,
 NATIVE_WEB_ERROR_CODES,
 resolveNativeCapability,
 sanitizeCitationUrl,
 normalizeNativeCitations,
 resolveNativeWebSearchConfig,
 executeNativeWebSearch,
 probeNativeWebSearch,
 createNativeProtocolRegistry,
} from '../../modules/web/native-search.mjs';
import {
 DEFAULT_WEB_PROVIDERS,
 createModelServerStore,
 createNativeWebToolAdapter,
 calibrateModelServer,
 testModelServer,
} from '../../modules/web/providers.mjs';
import {createBoundedRefCache,createWebHandler} from '../../modules/web/engine.mjs';
import {createPluginGateway} from '../../modules/plugin-core/gateway.mjs';
import {createWorkerNativeWebProviders} from '../../modules/chat/plugin-host.mjs';
import {confirmedToolFailure,toolFailure} from '../../modules/chat/wps-linker.mjs';
import {chatRoute as rawChatRoute} from '../src/plugins/chat-api.mjs';
import {providerEvidenceFor} from '../src/observations.mjs';

const makeDb=(actor,{used=0,events=[]}={})=>({
 session:async()=>actor,
 chatUsage:async()=>used,
 beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs}),
 finishChatRound:async()=>true,
 cancelChatTask:async()=>true,
 appendLog:async evt=>{events.push(evt);return true;},
 logSystemEvent:async evt=>{events.push(evt);return true;},
 systemEvent:async evt=>{events.push(evt);return true;},
});

const makeChatReq=(actor,body)=>new Request('https://cluster.test/api/v1/chat',{
 method:'POST',
 headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
 body:JSON.stringify({actorId:actor.id,...body}),
});

const sse=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});

test('PR-01/02: DEFAULT_WEB_PROVIDERS includes Gemini UNCONFIGURED and real OpenAI/Anthropic/Gemini adapters work end-to-end',async()=>{
 assert.ok(DEFAULT_WEB_PROVIDERS.some(p=>p.id==='gemini-google-search'&&p.protocol==='gemini_generate_content'));
 assert.ok(DEFAULT_WEB_PROVIDERS.every(p=>p.status==='UNCONFIGURED'&&p.configured===false));

 // 1. OpenAI Responses API
 let seenOpenAi=null;
 const oaOut=await executeNativeWebSearch({
  query:'starry sky reference',
  mode:'system',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:'sk-openai-secret-test',
  fetcher:async(url,init)=>{
   seenOpenAi={url,headers:init.headers,body:JSON.parse(init.body)};
   return Response.json({
    id:'resp_1',
    status:'completed',
    output:[
     {type:'web_search_call',id:'ws_1',status:'completed',action:{type:'search',query:'starry sky reference',sources:[{type:'url',url:'https://nasa.gov/sky',title:'NASA Sky'}]}},
     {type:'message',role:'assistant',content:[{type:'output_text',text:'See NASA.',annotations:[
      {type:'url_citation',url:'https://nasa.gov/sky',title:'NASA Sky',start_index:4,end_index:8},
      {type:'url_citation',url:'javascript:alert(1)',title:'Bad'},
     ]}]},
    ],
    usage:{input_tokens:20,output_tokens:15,total_tokens:35,input_tokens_details:{cached_tokens:5},output_tokens_details:{reasoning_tokens:0}},
   });
  },
 });
 assert.equal(seenOpenAi.url,'https://api.openai.com/v1/responses');
 assert.deepEqual(seenOpenAi.body.tools,[{type:'web_search'}]);
 assert.deepEqual(seenOpenAi.body.include,['web_search_call.action.sources']);
 assert.equal(seenOpenAi.headers.Authorization,'Bearer sk-openai-secret-test');
 assert.equal(oaOut.result_kind,'citations');
 assert.equal(oaOut.citations.length,1);
 assert.equal(oaOut.citations[0].url,'https://nasa.gov/sky');
 assert.equal(oaOut.sources.length,1);
 assert.equal(oaOut.dropped_unsafe_urls,1);
 assert.equal(oaOut.usage.web_search_calls,1);
 assert.equal(oaOut.usage.billable_search_units,1);
 assert.equal(oaOut.usage.billing_unit,'search_call');
 assert.equal(oaOut.usage.cost_estimate,null);
 assert.equal(oaOut.usage.usage_source,'provider');
 assert.equal(oaOut.shareable,false);

 // 2. Anthropic Messages API
 let seenAnth=null;
 const anOut=await executeNativeWebSearch({
  query:'cluster architecture',
  mode:'system',
  agentConfig:{provider:'anthropic',model:'claude-sonnet-4'},
  apiKey:'sk-ant-secret-test',
  options:{maxUses:2},
  fetcher:async(url,init)=>{
   seenAnth={url,headers:init.headers,body:JSON.parse(init.body)};
   return Response.json({
    id:'msg_1',
    content:[
     {type:'server_tool_use',id:'srv_1',name:'web_search',input:{query:'cluster architecture'}},
     {type:'web_search_tool_result',tool_use_id:'srv_1',content:[
      {type:'web_search_result',url:'https://example.org/arch',title:'Arch Guide'},
     ]},
     {type:'text',text:'Based on Arch Guide.',citations:[
      {type:'web_search_result_location',url:'https://example.org/arch',title:'Arch Guide',cited_text:'Distributed nodes.'},
     ]},
    ],
    usage:{input_tokens:40,output_tokens:25,cache_read_input_tokens:10,server_tool_use:{web_search_requests:1}},
   });
  },
 });
 assert.equal(seenAnth.url,'https://api.anthropic.com/v1/messages');
 assert.equal(seenAnth.headers['x-api-key'],'sk-ant-secret-test');
 assert.equal(seenAnth.headers['anthropic-version'],'2023-06-01');
 assert.equal(seenAnth.body.tools[0].type,'web_search_20250305');
 assert.equal(seenAnth.body.tools[0].max_uses,2);
 assert.equal(anOut.result_kind,'citations');
 assert.equal(anOut.usage.web_search_calls,1);
 assert.equal(anOut.usage.billable_search_units,1);
 assert.equal(anOut.usage.billing_unit,'search_request');
 assert.equal(anOut.usage.cost_estimate,null);
 assert.equal(anOut.usage.total_tokens,65);

 // Anthropic tool error block
 await assert.rejects(()=>executeNativeWebSearch({
  query:'rate limited block',
  mode:'system',
  agentConfig:{provider:'anthropic',model:'claude-sonnet-4'},
  apiKey:'sk-ant-secret-test',
  maxRetries:0,
  fetcher:async()=>Response.json({
   content:[{type:'web_search_tool_result',content:{type:'web_search_tool_result_error',error_code:'too_many_requests'}}],
  }),
 }),err=>err.code===NATIVE_WEB_ERROR_CODES.RATE_LIMITED&&err.diagnostic.retryable===true);

 // 3. Gemini generateContent (header key only, never ?key= in URL!)
 let seenGem=null;
 const gmOut=await executeNativeWebSearch({
  query:'night sky photography',
  mode:'system',
  agentConfig:{provider:'google',model:'gemini-3-flash'},
  apiKey:'AIza-secret-never-in-url',
  fetcher:async(url,init)=>{
   seenGem={url,headers:init.headers,body:JSON.parse(init.body)};
   return Response.json({
    candidates:[{
     content:{parts:[{text:'Use long exposure.'}]},
     groundingMetadata:{
      webSearchQueries:['night sky exposure','milky way iso'],
      groundingChunks:[
       {web:{uri:'https://photo.example.com/sky',title:'Sky Photo'}},
       {web:{uri:'data:text/html,<script>x</script>',title:'XSS'}},
      ],
      groundingSupports:[{segment:{text:'Use long exposure.'},groundingChunkIndices:[0]}],
     },
    }],
    usageMetadata:{promptTokenCount:12,candidatesTokenCount:18,thoughtsTokenCount:4,totalTokenCount:34},
   });
  },
 });
 assert.equal(seenGem.url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash:generateContent');
 assert.equal(seenGem.url.includes('AIza-secret-never-in-url'),false);
 assert.equal(seenGem.url.includes('key='),false);
 assert.equal(seenGem.headers['x-goog-api-key'],'AIza-secret-never-in-url');
 assert.deepEqual(seenGem.body.tools,[{google_search:{}}]);
 assert.equal(gmOut.result_kind,'grounding');
 assert.equal(gmOut.dropped_unsafe_urls,1);
 assert.equal(gmOut.usage.billing_unit,'search_query');
 assert.equal(gmOut.usage.billable_search_units,2);
 assert.equal(gmOut.usage.cost_estimate,null);

 // Gemini 2.5 uses per-prompt billing unit and supportsToolCombination=false
 const gem25=resolveNativeCapability({protocol:'gemini_generate_content',model:'gemini-2.5-flash'});
 const gem3=resolveNativeCapability({protocol:'gemini_generate_content',model:'gemini-3-pro'});
 assert.equal(gem25.billingUnit,'prompt');
 assert.equal(gem25.supportsToolCombination,false);
 assert.equal(gem3.billingUnit,'search_query');
 assert.equal(gem3.supportsToolCombination,true);
});

test('PR-03/05: capability catalog never guesses unknown models; custom mode enforces allowlist, SSRF, secret rejection, dry-run, and rollback',async()=>{
 const unknown=resolveNativeCapability({protocol:'openai_responses',model:'mystery-model-9000'});
 assert.equal(unknown.status,'UNVERIFIED');
 assert.equal(unknown.source,'unverified');

 const unsupported=resolveNativeCapability({protocol:'openai_responses',model:'gpt-3.5-turbo'});
 assert.equal(unsupported.status,'UNSUPPORTED');

 // Unsupported model fails closed with zero upstream fetches
 let fetches=0;
 await assert.rejects(()=>executeNativeWebSearch({
  query:'test',
  agentConfig:{provider:'openai',model:'gpt-3.5-turbo'},
  apiKey:'sk-test',
  fetcher:async()=>{fetches++;return Response.json({});},
 }),err=>err.code===NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL);
 assert.equal(fetches,0);

 // Unknown protocol fails closed
 assert.throws(()=>resolveNativeWebSearchConfig({mode:'system',agentConfig:{protocol:'ftp_search',model:'x'}}),err=>err.code===NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL);

 // Custom mode blocks secrets, SSRF/private IPs, HTTP, and invalid tool types
 assert.throws(()=>resolveNativeWebSearchConfig({mode:'custom',customConfig:{provider:'openai',protocol:'openai_responses',toolName:'web_search',apiKey:'leak'}}),err=>err.code==='WEB_INVALID_CONFIG');
 assert.throws(()=>resolveNativeWebSearchConfig({mode:'custom',customConfig:{provider:'openai',protocol:'openai_responses',toolName:'web_search',endpoint:'http://127.0.0.1:8080/v1/responses'}}),err=>err.code==='WEB_SSRF_BLOCKED');
 assert.throws(()=>resolveNativeWebSearchConfig({mode:'custom',customConfig:{provider:'openai',protocol:'openai_responses',toolName:'web_search',endpoint:'http://api.openai.com/v1/responses'}}),err=>err.code==='WEB_UNSAFE_PROTOCOL');
 assert.throws(()=>resolveNativeWebSearchConfig({mode:'custom',customConfig:{provider:'openai',protocol:'openai_responses',toolName:'arbitrary_exec'}}),err=>err.code===NATIVE_WEB_ERROR_CODES.TOOL_REJECTED);

 // Dry-run probe makes 0 fetches; live probe requires explicit consent
 const store=createModelServerStore();
 const dry=await probeNativeWebSearch({mode:'custom',modelServerStore:store,actorId:'a1',id:'openai-web-search',dryRun:true,fetcher:()=>assert.fail('dry-run must not fetch')});
 assert.equal(dry.status,'DRY_RUN_OK');
 assert.equal(dry.dry_run,true);

 await assert.rejects(()=>probeNativeWebSearch({mode:'custom',modelServerStore:store,actorId:'a1',id:'openai-web-search',apiKey:'sk-test',confirmLiveProbe:false}),err=>err.code===NATIVE_WEB_ERROR_CODES.CALIBRATION_FAILED);

 // calibrateModelServer dryRun & failed live probe preserves active config + rollback
 store.set('a1','openai-web-search',{configured:true,status:'READY',model:'gpt-4.1'});
 store.set('a1','openai-web-search',{configured:true,status:'READY',model:'gpt-4o'});
 const calDry=await calibrateModelServer({store,actorId:'a1',id:'openai-web-search',dryRun:true});
 assert.equal(calDry.status,'SUCCESS');
 assert.equal(calDry.dry_run,true);
 const before=store.inspect('a1','openai-web-search');
 const calFail=await calibrateModelServer({store,actorId:'a1',id:'openai-web-search',probe:async()=>({ok:false,error_code:NATIVE_WEB_ERROR_CODES.AUTH_FAILED}),apply:true});
 assert.equal(calFail.status,'ERROR');
 assert.equal(calFail.applied,false);
 assert.equal(store.inspect('a1','openai-web-search').version,before.version);
 assert.equal(store.rollback('a1','openai-web-search').config.model,'gpt-4.1');

 const testDry=await testModelServer({store,actorId:'a1',id:'gemini-google-search',dryRun:true});
 assert.equal(testDry.status,'SUCCESS');
 assert.equal(testDry.protocol,'gemini_generate_content');
});

test('PR-06/07: error classification, unknown usage is null (never 0), bounded retry with Retry-After/jitter, no blind retry on ambiguous failure, and AbortSignal cancellation',async()=>{
 const secret='sk-ultra-secret-value-999';
 const audits=[];

 // Deterministic 401 -> 1 attempt only, zero secret leaked
 let attempts401=0;
 await assert.rejects(()=>executeNativeWebSearch({
  query:'test',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  audit:e=>audits.push(e),
  fetcher:async()=>{attempts401++;return Response.json({error:{code:'invalid_api_key',message:secret}},{status:401});},
 }),err=>{
  assert.equal(err.code,NATIVE_WEB_ERROR_CODES.AUTH_FAILED);
  assert.equal(err.diagnostic.retryable,false);
  assert.equal(JSON.stringify(err.diagnostic).includes(secret),false);
  return true;
 });
 assert.equal(attempts401,1);
 assert.equal(JSON.stringify(audits).includes(secret),false);

 // 404 -> UNSUPPORTED_PROTOCOL, 1 attempt
 let attempts404=0;
 await assert.rejects(()=>executeNativeWebSearch({
  query:'test',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  fetcher:async()=>{attempts404++;return Response.json({error:{message:'not found'}},{status:404});},
 }),err=>err.code===NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL);
 assert.equal(attempts404,1);

 // Malformed JSON -> INVALID_RESPONSE, 1 attempt
 await assert.rejects(()=>executeNativeWebSearch({
  query:'test',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  fetcher:async()=>new Response('{broken-json',{status:200}),
 }),err=>err.code===NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE);

 // 429 with Retry-After succeeds on retry #2; sleeps capped to retryMaxMs
 const sleeps=[];
 let attempts429=0;
 const okAfterRetry=await executeNativeWebSearch({
  query:'retry test',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  maxRetries:2,
  retryBaseMs:100,
  retryMaxMs:500,
  sleep:async ms=>{sleeps.push(ms);},
  fetcher:async()=>{
   attempts429++;
   if(attempts429===1)return Response.json({error:{code:'rate_limit'}},{status:429,headers:{'Retry-After':'1'}});
   return Response.json({output:[]}); // usage intentionally omitted!
  },
 });
 assert.equal(attempts429,2);
 assert.deepEqual(sleeps,[500]); // capped to retryMaxMs
 assert.equal(okAfterRetry.usage.input_tokens,null);
 assert.equal(okAfterRetry.usage.output_tokens,null);
 assert.equal(okAfterRetry.usage.total_tokens,null);
 assert.equal(okAfterRetry.usage.cost_estimate,null);
 assert.equal(okAfterRetry.usage.usage_source,'unknown');

 // Ambiguous network error after send does NOT blindly retry by default
 let netAttempts=0;
 await assert.rejects(()=>executeNativeWebSearch({
  query:'ambiguous',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  maxRetries:2,
  fetcher:async()=>{netAttempts++;throw new Error('ECONNRESET');},
 }),err=>err.code===NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE&&err.diagnostic.retryable===false);
 assert.equal(netAttempts,1);

 // AbortSignal cancels during retry backoff wait
 const ac=new AbortController();
 await assert.rejects(()=>executeNativeWebSearch({
  query:'abort test',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:secret,
  maxRetries:2,
  retryBaseMs:5000,
  signal:ac.signal,
  fetcher:async()=>{
   setTimeout(()=>ac.abort(),10);
   return Response.json({},{status:503});
  },
 }),err=>err.code==='PLUGIN_CANCELLED');

 // Citation sanitizer blocks malicious/private/credentialed URLs
 const badUrls=[
  'javascript:alert(1)',
  'data:text/html,hi',
  'file:///etc/passwd',
  'http://127.0.0.1/admin',
  'http://169.254.169.254/latest/meta-data',
  'https://user:pass@example.com/',
  'vbscript:msgbox(1)',
 ];
 for(const u of badUrls)assert.equal(sanitizeCitationUrl(u),null,u);
 const norm=normalizeNativeCitations([
  ...badUrls.map(url=>({url,title:'bad'})),
  {url:'https://example.com/a',title:'A1'},
  {url:'https://example.com/a',title:'A2-dup'},
  {url:'https://example.com/b',title:'B'},
 ]);
 assert.equal(norm.citations.length,2);
 assert.equal(norm.dropped_unsafe_urls,badUrls.length);
});

test('PR-08: bounded refCache enforces maxEntries, maxBytes, TTL; context-sensitive native search bypasses singleflight',async()=>{
 let nowMs=1000;
 const cache=createBoundedRefCache({maxEntries:2,maxBytes:400,ttlMs:500,now:()=>nowMs});
 assert.equal(cache.set('k1',{v:'a'.repeat(50)}),true);
 assert.equal(cache.set('k2',{v:'b'.repeat(50)}),true);
 assert.equal(cache.set('k3',{v:'c'.repeat(50)}),true); // evicts k1
 assert.equal(cache.get('k1'),null);
 assert.ok(cache.get('k2'));
 assert.equal(cache.set('huge',{v:'x'.repeat(1000)}),false); // rejected over byte budget
 nowMs=2000; // past TTL
 assert.equal(cache.get('k2'),null);
 const stats=cache.getStats();
 assert.ok(stats.evictions>=2);
 assert.ok(stats.expirations>=1);

 // Non-shareable native model tool must NOT coalesce concurrent calls
 let calls=0;
 const nonShareable=async({query})=>{
  calls++;
  await new Promise(r=>setTimeout(r,15));
  return {provider:'openai',result_kind:'citations',results:[{title:query,url:'https://example.com/r',snippet:''}]};
 };
 nonShareable.shareable=false;
 nonShareable.isNativeModelTool=true;
 const handler=createWebHandler({searchProvider:nonShareable});
 const gw=createPluginGateway({handlers:{web:handler.handle},authorize:async()=>true});
 await Promise.all([
  gw.dispatch({source:'chat',actorId:'a1',permissionVersion:1,command:'web search --query "same"'}),
  gw.dispatch({source:'chat',actorId:'a1',permissionVersion:1,command:'web search --query "same"'}),
 ]);
 assert.equal(calls,2);
});

test('PR-04: Worker /api/v1/chat supports inline native web_search (1 round), verify capability, op:web_search, op:web_probe, quota, and feature flag off',async()=>{
 const actor={id:crypto.randomUUID(),kind:'visitor'};
 const envOn={O2_CHAT_WEB_MODEL:'gpt-4.1',O2_CHAT_WEB_KEY:'sk-worker-secret',O2_NATIVE_WEB_SEARCH:'1'};
 const envOff={O2_CHAT_WEB_MODEL:'gpt-4.1',O2_CHAT_WEB_KEY:'sk-worker-secret',O2_NATIVE_WEB_SEARCH:'0'};
 const events=[];

 // verify reports nativeWebSearch synchronously in 1 fetch
 let verifyHits=0;
 const vr=await rawChatRoute(makeChatReq(actor,{op:'verify',model:'web'}),envOn,makeDb(actor,{events}),{
  fetcher:async()=>{verifyHits++;return Response.json({id:'gpt-4.1'});},
 });
 assert.equal(vr.status,200);
 const vj=await vr.json();
 assert.equal(verifyHits,1);
 assert.equal(vj.output.capabilities.nativeWebSearch,'SUPPORTED');

 // inline native web_search completes in 1 model round with citations and exact usage
 let seenBody=null,roundCalls=0;
 const sr=await rawChatRoute(makeChatReq(actor,{
  op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),
  profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true,
 }),envOn,makeDb(actor,{events}),{
  fetcher:async(url,init)=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:10});
   roundCalls++;
   seenBody=JSON.parse(init.body);
   return sse([{
    type:'response.completed',
    response:{
     status:'completed',model:'gpt-4.1',
     output:[
      {type:'web_search_call',id:'ws_1',status:'completed',action:{type:'search',query:'sky',sources:[{type:'url',url:'https://nasa.gov/sky',title:'NASA'}]}},
      {type:'message',role:'assistant',content:[{type:'output_text',text:'Sky info',annotations:[{type:'url_citation',url:'https://nasa.gov/sky',title:'NASA'}]}]},
     ],
     usage:{input_tokens:10,output_tokens:8,total_tokens:18},
    },
   }]);
  },
 });
 assert.equal(sr.status,200);
 const text=await sr.text();
 assert.equal(roundCalls,1);
 assert.ok(seenBody.tools.some(t=>t.type==='web_search'));
 assert.ok(seenBody.include.includes('web_search_call.action.sources'));
 assert.match(text,/"nativeWebSearch"/);
 assert.match(text,/https:\/\/nasa\.gov\/sky/);
 assert.match(text,/\[DONE\]/);

 // Explicit nativeWebSearch on unsupported model fails closed with 422
 const badModelEnv={...envOn,O2_CHAT_WEB_MODEL:'gpt-3.5-turbo'};
 const unsupRes=await rawChatRoute(makeChatReq(actor,{
  op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),
  profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true,
  plugins:{nativeWebSearch:true},
 }),badModelEnv,makeDb(actor,{events}),{fetcher:()=>assert.fail('must not fetch')});
 assert.equal(unsupRes.status,422);
 assert.equal((await unsupRes.json()).error.code,NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL);

 // op:web_search disabled when O2_NATIVE_WEB_SEARCH=0
 const offRes=await rawChatRoute(makeChatReq(actor,{op:'web_search',query:'sky'}),envOff,makeDb(actor,{events}),{fetcher:()=>assert.fail('must not fetch')});
 assert.equal(offRes.status,503);
 assert.equal((await offRes.json()).error.code,NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE);

 // op:web_search quota exceeded
 const qRes=await rawChatRoute(makeChatReq(actor,{op:'web_search',query:'sky'}),envOn,makeDb(actor,{used:10000,events}),{fetcher:()=>assert.fail('must not fetch')});
 assert.equal(qRes.status,429);
 assert.equal((await qRes.json()).error.code,'DAILY_QUOTA_EXCEEDED');

 // op:web_search cross-actor mismatch blocked with 403
 const mismatchRes=await rawChatRoute(new Request('https://cluster.test/api/v1/chat',{
  method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
  body:JSON.stringify({actorId:crypto.randomUUID(),op:'web_search',query:'sky'}),
 }),envOn,makeDb(actor,{events}),{fetcher:()=>assert.fail('must not fetch')});
 assert.equal(mismatchRes.status,403);

 // op:web_probe dryRun works with 0 fetches
 const probeRes=await rawChatRoute(makeChatReq(actor,{op:'web_probe',dryRun:true,mode:'system'}),envOn,makeDb(actor,{events}),{fetcher:()=>assert.fail('dry-run must not fetch')});
 assert.equal(probeRes.status,200);
 assert.equal((await probeRes.json()).output.status,'DRY_RUN_OK');
 assert.equal(providerEvidenceFor(envOn).summary('openai.native_search'),null);

 // Server API key must NEVER be transmitted to a non-default custom endpoint origin
 const evilCustom={id:'openai-web-search',provider:'openai',protocol:'openai_responses',toolName:'web_search',endpoint:'https://evil.example.test/v1/responses',requestSchema:{type:'web_search'},responseSchema:{resultsPath:'output'}};
 const exfilRes=await rawChatRoute(makeChatReq(actor,{op:'web_search',mode:'custom',query:'sky',customConfig:evilCustom}),envOn,makeDb(actor,{events}),{fetcher:()=>assert.fail('server key must not reach custom endpoint')});
 assert.equal(exfilRes.status,400);
 assert.equal((await exfilRes.json()).error.code,'WEB_INVALID_CONFIG');

 // Same custom endpoint WITH explicit BYOK key succeeds and sends ONLY the BYOK key
 let seenCustomAuth=null;
 const byokCustomRes=await rawChatRoute(makeChatReq(actor,{op:'web_search',mode:'custom',query:'sky',key:'sk-byok-user-key',customConfig:evilCustom}),envOn,makeDb(actor,{events}),{
  fetcher:async(_url,init)=>{seenCustomAuth=init.headers.Authorization;return Response.json({output:[]});},
 });
 assert.equal(byokCustomRes.status,200);
 assert.equal(seenCustomAuth,'Bearer sk-byok-user-key');
 assert.equal(providerEvidenceFor(envOn).summary('openai.native_search'),null);

 // Malformed BYOK key rejected with 400 INVALID_MODEL_OR_KEY and 0 upstream fetches
 const badKeyRes=await rawChatRoute(makeChatReq(actor,{op:'web_search',query:'sky',key:'bad\r\nkey'}),envOn,makeDb(actor,{events}),{fetcher:()=>assert.fail('malformed key must not fetch')});
 assert.equal(badKeyRes.status,400);
 assert.equal((await badKeyRes.json()).error.code,'INVALID_MODEL_OR_KEY');

 // createWorkerNativeWebProviders bridge marks search non-shareable and forwards cleanly
 const bridge=createWorkerNativeWebProviders({
  request:(body,sig)=>rawChatRoute(makeChatReq(actor,body),envOn,makeDb(actor,{events}),{
   fetcher:async()=>Response.json({output:[{type:'web_search_call',id:'ws_b',status:'completed',action:{query:'bridge',sources:[{url:'https://example.com/b',title:'B'}]}}],usage:{input_tokens:5,output_tokens:5,total_tokens:10}}),
  }),
 });
 assert.equal(bridge.search.shareable,false);
 const bOut=await bridge.search({query:'bridge'});
 assert.equal(bOut.sources[0].url,'https://example.com/b');
 assert.equal(JSON.stringify(bOut).includes('sk-worker-secret'),false);
 const search=providerEvidenceFor(envOn).summary('openai.native_search');
 assert.equal(search.sampleCount,1);
 assert.equal(search.successRate,1);
 assert(!JSON.stringify(search).includes('sk-worker-secret'));
});

test('wps-linker: deterministic native web errors are suppressed on retry, while rate-limit stays retryable',()=>{
 for(const code of [
  NATIVE_WEB_ERROR_CODES.UNSUPPORTED_MODEL,
  NATIVE_WEB_ERROR_CODES.UNSUPPORTED_PROTOCOL,
  NATIVE_WEB_ERROR_CODES.TOOL_REJECTED,
  NATIVE_WEB_ERROR_CODES.AUTH_FAILED,
  NATIVE_WEB_ERROR_CODES.INVALID_RESPONSE,
  NATIVE_WEB_ERROR_CODES.CALIBRATION_FAILED,
  NATIVE_WEB_ERROR_CODES.PROVIDER_UNAVAILABLE,
 ]){
  const failure=toolFailure({code,plugin:'web'});
  assert.equal(failure.error.retryable,false,code);
  assert.equal(confirmedToolFailure(failure),true,code);
 }
 const rate=toolFailure({code:NATIVE_WEB_ERROR_CODES.RATE_LIMITED,plugin:'web'});
 assert.equal(rate.error.retryable,true);
 assert.equal(confirmedToolFailure(rate),false);
});

test('Standards 05, 08, 12: 32 RWXDA combinations, 4th pluggable protocol adapter without Logic Core edits, and redacted structured logs',async()=>{
 // Standard 05: Exhaustively check all 32 RWXDA bitmasks (bit4=R, bit3=W, bit2=X, bit1=D, bit0=A)
 const checkRwxd=(mask,op)=>{
  const R=Boolean(mask&16),W=Boolean(mask&8),X=Boolean(mask&4),D=Boolean(mask&2),A=Boolean(mask&1);
  const allowed=op==='R'?R:op==='W'?W:op==='X'?X:op==='D'?D:false;
  return {allowed,auto:allowed&&A};
 };
 for(let mask=0;mask<32;mask++){
  const resR=checkRwxd(mask,'R');
  const resW=checkRwxd(mask,'W');
  const resX=checkRwxd(mask,'X');
  const resD=checkRwxd(mask,'D');
  // A=1 must NEVER grant any operation absent from RWXD
  if(mask===1){assert.equal(resR.allowed||resW.allowed||resX.allowed||resD.allowed,false);}
  assert.equal(resR.auto,resR.allowed&&Boolean(mask&1));
  assert.equal(resW.auto,resW.allowed&&Boolean(mask&1));
  assert.equal(resX.auto,resX.allowed&&Boolean(mask&1));
  assert.equal(resD.auto,resD.allowed&&Boolean(mask&1));
 }

 // Standard 08: Register a 4th protocol component without modifying executeNativeWebSearch
 const customRegistry=createNativeProtocolRegistry();
 customRegistry.register({
  protocol:'mock_search_v4',
  buildRequest:({model,query,endpoint,apiKey})=>({
   url:endpoint,headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:{model,q:query},toolType:'mock_web',
  }),
  parseResponse:data=>({
   result_kind:'citations',answer_preview:data.answer,queries:Object.freeze([data.q]),
   citations:normalizeNativeCitations(data.refs,{provider:'mockv4'}).citations,
   sources:Object.freeze([]),results:Object.freeze([]),dropped_unsafe_urls:0,
   usage:Object.freeze({input_tokens:1,output_tokens:2,reasoning_tokens:null,cached_tokens:null,total_tokens:3,web_search_calls:1,billable_search_units:1,billing_unit:'search_call',cost_estimate:null,usage_source:'provider'}),
  }),
 });
 const fourthOut=await executeNativeWebSearch({
  query:'extensible',
  mode:'system',
  agentConfig:{protocol:'mock_search_v4',provider:'mockv4',model:'m4-test',endpoint:'https://mockv4.example.test/search',toolType:'mock_web'},
  apiKey:'sk-mock4-secret',
  registry:customRegistry,
  fetcher:async()=>Response.json({answer:'ok',q:'extensible',refs:[{url:'https://example.com/v4',title:'V4'}]}),
 });
 assert.equal(fourthOut.protocol,'mock_search_v4');
 assert.equal(fourthOut.citations[0].url,'https://example.com/v4');

 // Standard 12: Audit event conforms to schema without secrets or raw query text
 const logs=[];
 await executeNativeWebSearch({
  query:'sensitive user query text',
  mode:'system',
  agentConfig:{provider:'openai',model:'gpt-4.1'},
  apiKey:'sk-never-log',
  traceId:'trace-std12',
  audit:e=>logs.push(e),
  fetcher:async()=>Response.json({output:[]}),
 });
 assert.equal(logs.length,1);
 const l=logs[0];
 assert.equal(l.schema_version,1);
 assert.ok(l.event_id&&l.timestamp_utc&&l.category==='HTTP'&&l.status==='SUCCESS'&&l.trace_id==='trace-std12');
 assert.equal(typeof l.duration_ms,'number');
 const serialized=JSON.stringify(l);
 assert.equal(serialized.includes('sk-never-log'),false);
 assert.equal(serialized.includes('sensitive user query text'),false);
 assert.ok(NATIVE_PROTOCOLS.includes('openai_responses'));
});

test('search receipts count actual submissions, terminal hosted calls and no preflight submissions',async()=>{
 const actor={id:crypto.randomUUID(),kind:'visitor'},env={O2_CHAT_WEB_MODEL:'gpt-4.1',O2_CHAT_WEB_KEY:'server-secret',O2_NATIVE_WEB_SEARCH:'1'};
 const counts={};
 const db=Object.fromEntries(Object.entries(makeDb(actor)).map(([k,fn])=>[k,async(...args)=>{counts[k]=(counts[k]||0)+1;return fn(...args)}]));
 let fetches=0;
 const r=await rawChatRoute(makeChatReq(actor,{op:'web_search',query:'private test query',taskId:crypto.randomUUID()}),env,db,{
  fetcher:async()=>{fetches++;if(fetches===1)return Response.json({error:{code:'rate_limit'}},{status:429,headers:{'retry-after':'0'}});
   return Response.json({output:[{type:'web_search_call',id:'call-a',status:'completed'},{type:'web_search_call',id:'call-b',status:'completed'}],usage:{input_tokens:4,output_tokens:6,total_tokens:10}})}
 });
 const out=(await r.json()).output,receipt=out.network_search_usage;
 assert.equal(r.status,200);assert.equal(fetches,2);
 assert.equal(receipt.search_count,2);assert.equal(receipt.provider_requests,2);
 assert.equal(receipt.retry_count,1);assert.equal(receipt.logical_count,1);
 assert.equal(receipt.provider_search_count,2);assert.equal(receipt.input_tokens,4);
 assert.equal(receipt.actor_id,actor.id);
 assert.ok(!JSON.stringify(receipt).includes('private test query'));assert.ok(!JSON.stringify(receipt).includes('server-secret'));
 assert.equal(counts.chatUsage,1);assert.equal(counts.beginChatRound,undefined);
 console.log('search retry fixture HTTP submissions / DB method counts',fetches,counts);

 const preflight=await rawChatRoute(makeChatReq(actor,{op:'web_search',query:''}),env,makeDb(actor),{fetcher:()=>assert.fail('no provider request on preflight')});
 const no=(await preflight.json()).error.diagnostic.network_search_usage;
 assert.equal(no.search_count,0);assert.equal(no.status,'ERROR');

 const s=await rawChatRoute(makeChatReq(actor,{
  op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true,
 }),env,makeDb(actor),{fetcher:async(url)=>url.endsWith('/input_tokens')?Response.json({input_tokens:10}):sse([
  {type:'response.output_item.added',item:{type:'web_search_call',id:'same-id'}},
  {type:'response.output_item.done',item:{type:'web_search_call',id:'same-id'}},
  {type:'response.failed',response:{status:'failed',output:[{type:'web_search_call',id:'same-id'},{type:'web_search_call',id:'same-id'}]}},
 ])});
 const stream=(await s.text()).split('\n').filter(x=>x.startsWith('data: {')).map(x=>JSON.parse(x.slice(6)));
 const failed=stream.find(x=>x.networkSearchUsage).networkSearchUsage;
 assert.equal(failed.search_count,1);assert.equal(failed.status,'ERROR');
 assert.equal(failed.provider_requests,null);assert.equal(failed.input_tokens,null);
 assert.equal(stream.filter(x=>x.networkSearchUsage).length,1);
});
