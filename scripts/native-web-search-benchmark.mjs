// Reproducible 5-run benchmark for Native Web Search V2 (local in-process mocks only).
// Explicitly does NOT represent remote Cloudflare Worker, Neon, or paid provider latency.
import {performance} from 'node:perf_hooks';
import crypto from 'node:crypto';
import {parsePluginCommand} from '../modules/plugin-core/gateway.mjs';
import {makeScopedIdempotencyKey} from '../modules/plugin-core/task-ledger.mjs';
import {
 resolveNativeCapability,
 normalizeNativeCitations,
 createNativeProtocolRegistry,
 executeNativeWebSearch,
} from '../modules/web/native-search.mjs';
import {createBoundedRefCache} from '../modules/web/engine.mjs';
import {PLUGIN_LOGGING_POLICY} from '../modules/core/ai-main-core.mjs';
import {PROFILE_VERSION} from '../modules/core/ai-profile.mjs';
import {chatRoute as rawChatRoute} from '../backend/src/plugins/chat-api.mjs';

const RUNS=5;

function percentile(sorted,p){
 if(!sorted.length)return 0;
 const idx=Math.min(sorted.length-1,Math.max(0,Math.ceil((p/100)*sorted.length)-1));
 return sorted[idx];
}

function summarize(name,scale,unit,samplesMs,opsPerRun,heapDeltaBytes){
 const sorted=[...samplesMs].sort((a,b)=>a-b);
 const median=percentile(sorted,50);
 const avg=samplesMs.reduce((a,b)=>a+b,0)/samplesMs.length;
 const opsSec=median>0?Math.round((opsPerRun/median)*1000):0;
 return {
  name,scale,unit,runs:samplesMs.length,
  min_ms:Number(sorted[0].toFixed(3)),
  p50_ms:Number(median.toFixed(3)),
  p95_ms:Number(percentile(sorted,95).toFixed(3)),
  p99_ms:Number(percentile(sorted,99).toFixed(3)),
  max_ms:Number(sorted[sorted.length-1].toFixed(3)),
  mean_ms:Number(avg.toFixed(3)),
  ops_per_sec:opsSec,
  heap_delta_kb:Number((heapDeltaBytes/1024).toFixed(1)),
 };
}

function benchSync(name,scale,iterations,fn){
 // warmup
 for(let i=0;i<Math.min(50,iterations);i++)fn(i);
 const samples=[];
 const heapBefore=process.memoryUsage().heapUsed;
 for(let r=0;r<RUNS;r++){
  const t0=performance.now();
  for(let i=0;i<iterations;i++)fn(i);
  samples.push(performance.now()-t0);
 }
 const heapAfter=process.memoryUsage().heapUsed;
 return summarize(name,scale,'ms/batch',samples,iterations,heapAfter-heapBefore);
}

async function benchAsync(name,scale,ops,fn){
 // warmup
 await fn(0);
 const samples=[];
 const heapBefore=process.memoryUsage().heapUsed;
 for(let r=0;r<RUNS;r++){
  const t0=performance.now();
  await fn(r);
  samples.push(performance.now()-t0);
 }
 const heapAfter=process.memoryUsage().heapUsed;
 return summarize(name,scale,'ms/batch',samples,ops,heapAfter-heapBefore);
}

const results=[];

// 1. Command parse (1k / 10k / 100k)
for(const n of [1000,10000,100000]){
 const cmds=['web search --query "starry sky" --mode system','web model_server calibrate --id openai-web-search --dry-run yes','web model_server test --id gemini-google-search --dry-run yes'];
 results.push(benchSync('parsePluginCommand',`${n} cmds`,n,i=>parsePluginCommand(cmds[i%3])));
}

// 2. Capability matrix resolve (3 / 30 / 300 models, hit & miss)
for(const size of [3,30,300]){
 const models=Array.from({length:size},(_,i)=>i%2===0?'gpt-4.1':`unknown-model-${i}`);
 results.push(benchSync('resolveNativeCapability',`${size} models (x1000)`,size*1000,i=>{
  resolveNativeCapability({protocol:'openai_responses',model:models[i%models.length]});
 }));
}

// 3. Schema/protocol build + parse for all 3 providers
const reg=createNativeProtocolRegistry();
const oaSample={output:[{type:'web_search_call',id:'ws1',status:'completed',action:{query:'sky',sources:[{url:'https://example.com/1',title:'E1'}]}},{type:'message',role:'assistant',content:[{type:'output_text',text:'ok',annotations:[{type:'url_citation',url:'https://example.com/1',title:'E1'}]}]}],usage:{input_tokens:10,output_tokens:5,total_tokens:15}};
const anSample={content:[{type:'server_tool_use',name:'web_search',input:{query:'sky'}},{type:'web_search_tool_result',content:[{type:'web_search_result',url:'https://example.com/1',title:'E1'}]},{type:'text',text:'ok',citations:[{type:'web_search_result_location',url:'https://example.com/1',title:'E1',cited_text:'t'}]}],usage:{input_tokens:10,output_tokens:5,server_tool_use:{web_search_requests:1}}};
const gmSample={candidates:[{content:{parts:[{text:'ok'}]},groundingMetadata:{webSearchQueries:['sky'],groundingChunks:[{web:{uri:'https://example.com/1',title:'E1'}}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:5,totalTokenCount:15}};
results.push(benchSync('transpile:openai_responses','1000 cycles',1000,()=>{const a=reg.get('openai_responses');a.buildRequest({model:'gpt-4.1',query:'sky',apiKey:'k'});a.parseResponse(oaSample,{provider:'openai'});}));
results.push(benchSync('transpile:anthropic_messages','1000 cycles',1000,()=>{const a=reg.get('anthropic_messages');a.buildRequest({model:'claude-sonnet-4',query:'sky',apiKey:'k'});a.parseResponse(anSample,{provider:'anthropic'});}));
results.push(benchSync('transpile:gemini_generate_content','1000 cycles',1000,()=>{const a=reg.get('gemini_generate_content');a.buildRequest({model:'gemini-3-flash',query:'sky',apiKey:'k'});a.parseResponse(gmSample,{provider:'google',capability:{billingUnit:'search_query'}});}));

// 4. Citation normalization + URL sanitization (10 / 100 / 1000 refs)
for(const n of [10,100,1000]){
 const refs=Array.from({length:n},(_,i)=>i%5===0?{url:'javascript:alert(1)',title:'bad'}:i%7===0?{url:'http://127.0.0.1/x',title:'ssrf'}:{url:`https://example.com/p/${i%Math.max(1,n/2)}`,title:`Doc ${i}`});
 results.push(benchSync('normalizeNativeCitations',`${n} refs (x50)`,50,()=>normalizeNativeCitations(refs,{maxItems:50,provider:'openai'})));
}

// 5. Idempotency key + bounded refCache across 1 / 10 / 100 actors
for(const actors of [1,10,100]){
 const cache=createBoundedRefCache({maxEntries:64,maxBytes:1024*1024,ttlMs:60000});
 results.push(benchSync('idempotency+boundedCache',`${actors} actors (x500)`,500,i=>{
  const a=`actor_${i%actors}`;
  const k=makeScopedIdempotencyKey({actorId:a,command:'web search --query "sky"',userKey:`k${i%10}`});
  cache.set(k,{ok:true,a});
  cache.get(k);
 }));
}

// 6. Standard 12 log encoding & secret key exclusion
results.push(benchSync('standard12LogEncode','2000 events',2000,i=>JSON.stringify({
 schema_version:PLUGIN_LOGGING_POLICY.schemaVersion,event_id:`evt_${i}`,timestamp_utc:'2026-12-23T00:00:00.000Z',
 category:'HTTP',severity:'INFO',plugin_id:'web',task_id:'native-search',status:'SUCCESS',error_code:null,
 duration_ms:12,attributes:{provider:'openai',protocol:'openai_responses',citations:3,dropped_unsafe_urls:0},
})));

// 7. Local Worker routing concurrency (1 / 4 / 16 / 64) + before/after round comparison
const env={O2_CHAT_WEB_MODEL:'gpt-4.1',O2_CHAT_WEB_KEY:'sk-bench-key',O2_NATIVE_WEB_SEARCH:'1'};
const actor={id:crypto.randomUUID(),kind:'member'};
const db={session:async()=>actor,chatUsage:async()=>0,beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs}),finishChatRound:async()=>true,logSystemEvent:async()=>true};
const mockFetch=async(url)=>{
 if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:10});
 return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',model:'gpt-4.1',output:[{type:'web_search_call',id:'ws1',status:'completed',action:{query:'sky',sources:[{url:'https://example.com/1',title:'E1'}]}},{type:'message',role:'assistant',content:[{type:'output_text',text:'ok',annotations:[{type:'url_citation',url:'https://example.com/1',title:'E1'}]}]}],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
};
for(const c of [1,4,16,64]){
 results.push(await benchAsync('worker:op=stream(inline_web_search)',`concurrency=${c}`,c,async()=>{
  await Promise.all(Array.from({length:c},async()=>{
   const req=new Request('https://cluster.test/api/v1/chat',{
    method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
    body:JSON.stringify({actorId:actor.id,op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true}),
   });
   const res=await rawChatRoute(req,env,db,{fetcher:mockFetch});
   await res.text();
  }));
 }));
}

// Before (2 model rounds + 1 tool call) vs After (1 inline round) upstream fetch counter
let beforeUpstream=0,afterUpstream=0;
const r1=await rawChatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true,plugins:{web:true}})}),{...env,O2_NATIVE_WEB_SEARCH:'0'},db,{fetcher:async(url)=>{
 beforeUpstream++;
 if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:10});
 return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',model:'gpt-4.1',output:[{type:'function_call',id:'fc_1',call_id:'call_1',name:'web_cli',arguments:JSON.stringify({command:'web search --query "sky"',payload:null})}],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
}});
if(r1.status!==200)throw new Error('bench before r1 status '+r1.status);
await r1.text();
await executeNativeWebSearch({query:'sky',agentConfig:{provider:'openai',model:'gpt-4.1'},apiKey:'k',fetcher:async()=>{beforeUpstream++;return Response.json(oaSample);}});
const r2=await rawChatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:2,messages:[{role:'user',content:'sky'},{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'web_cli',arguments:JSON.stringify({command:'web search --query "sky"',payload:null})}}]},{role:'tool',tool_call_id:'call_1',content:'{"status":"SUCCESS"}'}],contexts:[[{type:'function_call',id:'fc_1',call_id:'call_1',name:'web_cli',arguments:JSON.stringify({command:'web search --query "sky"',payload:null})}]],tools:false})}),{...env,O2_NATIVE_WEB_SEARCH:'0'},db,{fetcher:async(url)=>{beforeUpstream++;return mockFetch(url);}});
if(r2.status!==200)throw new Error('bench before r2 status '+r2.status);
await r2.text();

const ra=await rawChatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'sky'}],tools:true})}),env,db,{fetcher:async(url)=>{afterUpstream++;return mockFetch(url);}});
if(ra.status!==200)throw new Error('bench after status '+ra.status);
await ra.text();

console.log(JSON.stringify({
 environment:{node:process.version,platform:process.platform,arch:process.arch,scope:'LOCAL_IN_PROCESS_MOCK_ONLY',runs:RUNS},
 upstream_comparison:{
  two_round_client_web_cli_fetches:beforeUpstream,
  inline_native_web_search_fetches:afterUpstream,
  reduction_pct:Number((((beforeUpstream-afterUpstream)/beforeUpstream)*100).toFixed(1)),
  note:'Includes /responses/input_tokens exact pre-count on every model round.',
 },
 results,
},null,2));
