import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute,imagineTool,parseOutputCaps,webTool} from '../src/plugins/chat-api.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';
import {streamResponse} from '../../modules/chat/ai-chat-interface/task.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {describeCall,toolFailure} from '../../modules/chat/wps-linker.mjs';
import {createChatPlugins} from '../../modules/chat/plugin-host.mjs';

const actor={id:crypto.randomUUID(),kind:'visitor'};
const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
const roomId=crypto.randomUUID();

const makeReq=body=>new Request('https://cluster.test/api/v1/chat',{
 method:'POST',
 headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
 body:JSON.stringify({
  actorId:actor.id,
  ...(body.op==='stream'?{taskId:crypto.randomUUID(),roomId,profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,requestId:crypto.randomUUID(),model:'web',tools:false}:{}),
  ...body,
 }),
});

function makeDb(){
 const state={admitted:0,settled:[]};
 return {
  state,
  db:{
   session:async()=>actor,
   chatUsage:async()=>0,
   beginChatRound:async x=>{state.admitted++;return {decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs};},
   finishChatRound:async x=>{state.settled.push(x);return true;},
  },
 };
}

const sse=events=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});

function assertOpenAiStrictSchema(tool){
 assert.equal(tool.type,'function');
 assert.equal(tool.strict,true);
 const checkObj=schema=>{
  assert.equal(schema.type,'object',`tool ${tool.name} must use object schema`);
  assert.equal(schema.additionalProperties,false,`tool ${tool.name} must set additionalProperties:false`);
  const propKeys=Object.keys(schema.properties||{});
  assert.deepEqual([...(schema.required||[])].sort(),[...propKeys].sort(),`tool ${tool.name} strict required must match all properties`);
  for(const [k,v] of Object.entries(schema.properties||{})){
   const types=Array.isArray(v.type)?v.type:[v.type];
   assert.ok(!types.includes('object'),`tool ${tool.name}.${k} cannot use unconstrained object with strict:true`);
  }
 };
 checkObj(tool.parameters);
}

test('PR-01/06: all 4 advertised Chat tools satisfy OpenAI strict:true schema rules and describeCall supports JSON-string or object payloads',async()=>{
 const {db}=makeDb();
 let capturedTools=null;
 const res=await chatRoute(makeReq({op:'stream',tools:true,plugins:{imagine:true,web:true},messages:[{role:'user',content:'Hi'}]}),env,db,{
  fetcher:async(url,init)=>{
   if(url.endsWith('/responses/input_tokens')){
    capturedTools=JSON.parse(init.body).tools;
    return Response.json({input_tokens:5});
   }
   return sse([{type:'response.output_text.delta',delta:'Hi'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{input_tokens:5,output_tokens:2,total_tokens:7}}}]);
  },
 });
 assert.equal(res.status,200);
 await res.text();
 assert.deepEqual(capturedTools.map(t=>t.name),['wps','artifact_cli','imagine_cli','web_cli']);
 for(const t of capturedTools)assertOpenAiStrictSchema(t);
 assertOpenAiStrictSchema(imagineTool);
 assertOpenAiStrictSchema(webTool);

 // describeCall accepts null, object (legacy), and JSON-encoded string (strict:true)
 const asObj=describeCall({function:{name:'web_cli',arguments:JSON.stringify({command:'web http post --url https://example.com --body-ref body',payload:{a:1}})}});
 assert.deepEqual(asObj.payload,{a:1});
 const asStr=describeCall({function:{name:'web_cli',arguments:JSON.stringify({command:'web http post --url https://example.com --body-ref body',payload:'{"a":1}'})}});
 assert.deepEqual(asStr.payload,{a:1});
 const asNull=describeCall({function:{name:'imagine_cli',arguments:JSON.stringify({command:'imagine generate --prompt "sky"',payload:null})}});
 assert.equal(asNull.payload,null);
 assert.throws(()=>describeCall({function:{name:'web_cli',arguments:JSON.stringify({command:'web http post --url https://example.com --body-ref body',payload:'{not-json'})}}),{code:'PLUGIN_INVALID_ARGUMENTS'});
 assert.throws(()=>describeCall({function:{name:'web_cli',arguments:JSON.stringify({command:'web http post --url https://example.com --body-ref body',payload:'[1,2]'})}}),{code:'PLUGIN_INVALID_ARGUMENTS'});

 // Transient retry hints include retry_after_ms; new deterministic codes stay non-retryable
 assert.equal(toolFailure({code:'MODEL_RATE_LIMITED'}).diagnostic.retry_after_ms,1000);
 assert.equal(toolFailure({code:'WEB_TIMEOUT'}).diagnostic.retry_after_ms,500);
 assert.equal(toolFailure({code:'WEB_INVALID_CONFIG'}).diagnostic.retryable,false);
 assert.equal(toolFailure({code:'IMAGINE_MIME_MISMATCH'}).diagnostic.retryable,false);
});

test('PR-01/02/03: parseOutputCaps, verify capabilities probe, and precise /responses/input_tokens error classification without skipping counting',async()=>{
 assert.deepEqual(parseOutputCaps(undefined),{});
 assert.deepEqual(parseOutputCaps({m:4096}),{m:4096});
 assert.deepEqual(parseOutputCaps('{"m":8192}'),{m:8192});
 assert.equal(parseOutputCaps('{bad-json'),null);
 assert.equal(parseOutputCaps('[1,2]'),null);

 const badCapDb=makeDb();
 const badCapRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),{...env,AI_OUTPUT_CAPS:'{broken'},badCapDb.db,{fetcher:()=>assert.fail('must fail before fetch')});
 assert.equal(badCapRes.status,503);
 assert.equal((await badCapRes.json()).error.code,'INVALID_MODEL_CAP');

 const {db}=makeDb();
 // Default verify keeps single upstream fetch and reports unverified capabilities honestly
 let verifyCalls=0;
 const vDefault=await chatRoute(makeReq({op:'verify',model:'web'}),env,db,{
  fetcher:async url=>{verifyCalls++;assert.match(url,/\/models\//);return Response.json({id:'fixture-model'});},
 });
 assert.equal(vDefault.status,200);
 const vDefBody=await vDefault.json();
 assert.equal(verifyCalls,1);
 assert.equal(vDefBody.output.capabilities.modelsEndpoint,'SUPPORTED');
 assert.equal(vDefBody.output.capabilities.inputTokensEndpoint,'UNVERIFIED');
 assert.equal(vDefBody.output.capabilities.responsesApi,'UNVERIFIED');

 // probeTokenCount reports real 404 unsupported status
 const vProbe=await chatRoute(makeReq({op:'verify',model:'web',probeTokenCount:true}),env,db,{
  fetcher:async url=>url.endsWith('/responses/input_tokens')?new Response(null,{status:404}):Response.json({id:'fixture-model'}),
 });
 assert.equal((await vProbe.json()).output.capabilities.inputTokensEndpoint,'MODEL_TOKEN_COUNT_UNSUPPORTED');

 // probeCapabilities verifies input_tokens, responsesApi, streaming, functionCalling, reasoning, usage
 const vFull=await chatRoute(makeReq({op:'verify',model:'web',probeCapabilities:true}),env,db,{
  fetcher:async url=>{
   if(url.endsWith('/models/fixture-model'))return Response.json({id:'fixture-model'});
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:3});
   return sse([{type:'response.completed',response:{status:'completed',usage:{input_tokens:3,output_tokens:2,total_tokens:5}}}]);
  },
 });
 const fullCaps=(await vFull.json()).output.capabilities;
 assert.equal(fullCaps.inputTokensEndpoint,'SUPPORTED');
 assert.equal(fullCaps.responsesApi,'SUPPORTED');
 assert.equal(fullCaps.streaming,'SUPPORTED');
 assert.equal(fullCaps.functionCalling,'SUPPORTED');
 assert.equal(fullCaps.reasoningEncryptedContent,'SUPPORTED');
 assert.equal(fullCaps.usageReporting,'SUPPORTED');

 // Token counting failures never admit a round or generate, and extract safe provider_error only
 const cases=[
  [()=>new Response(JSON.stringify({error:{code:'invalid_request_error',message:'SECRET_MSG'}}),{status:400}),422,'MODEL_TOKEN_COUNT_INVALID_REQUEST',false,'invalid_request_error'],
  [()=>new Response(null,{status:401}),422,'API_KEY_INVALID',false,null],
  [()=>new Response(null,{status:403}),422,'MODEL_ACCESS_DENIED',false,null],
  [()=>new Response(null,{status:404}),422,'MODEL_TOKEN_COUNT_UNSUPPORTED',false,null],
  [()=>new Response(null,{status:429}),429,'MODEL_RATE_LIMITED',true,null],
  [()=>new Response(null,{status:503}),503,'MODEL_TOKEN_COUNT_UNAVAILABLE',true,null],
  [()=>new Response('not-json',{status:200}),502,'MODEL_TOKEN_COUNT_INVALID_RESPONSE',false,null],
  [()=>Response.json({input_tokens:-1}),502,'MODEL_TOKEN_COUNT_INVALID_COUNT',false,null],
  [()=>{throw new DOMException('timeout','TimeoutError');},503,'MODEL_CONNECTION_TIMEOUT',true,null],
 ];
 for(const [countResp,expectedStatus,expectedCode,retryable,expectedPe] of cases){
  const f=makeDb();
  const r=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,f.db,{
   fetcher:async url=>{
    if(url.endsWith('/responses/input_tokens'))return countResp();
    assert.fail('must not call /responses when token counting fails');
   },
  });
  assert.equal(r.status,expectedStatus);
  const text=await r.text();
  assert.ok(!text.includes('SECRET_MSG'));
  const body=JSON.parse(text);
  assert.equal(body.error.code,expectedCode);
  assert.equal(body.error.diagnostic.stage,'TOKEN_COUNT');
  assert.equal(body.error.diagnostic.retryable,retryable);
  if(expectedPe)assert.equal(body.error.diagnostic.provider_error,expectedPe);
  assert.equal(f.state.admitted,0);
 }
});

test('PR-03/04: Hi normal response, MODEL_OUTPUT_LIMIT_REACHED with reasoning_exhausted, content_filter MODEL_INCOMPLETE, response.failed ordering, and HTTP classification',async()=>{
 // 1. Normal "Hi" succeeds with budgetSource, modelOutputCap, and settled usage
 const ok=makeDb();
 const okRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,ok.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([
    {type:'response.output_text.delta',delta:'Hello!'},
    {type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Hello!'}]}],usage:{input_tokens:5,output_tokens:3,total_tokens:8}}},
   ]);
  },
 });
 const okText=await okRes.text();
 assert.match(okText,/"budgetSource":"ACCOUNT"/);
 assert.match(okText,/"requestOutputLimit":9995/);
 assert.match(okText,/"modelOutputCap":65536/);
 assert.match(okText,/Hello!/);
 assert.match(okText,/\[DONE\]/);
 assert.equal(ok.state.settled[0].outcome,'COMPLETE');
 assert.equal(ok.state.settled[0].actual,8);

 // 1b. Google member (100000 quota > 16384 L3 outputTokens) -> budgetSource PROFILE
 const mem=makeDb();
 mem.db.session=async()=>({...actor,kind:'google'});
 const memRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,mem.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([
    {type:'response.output_text.delta',delta:'Hi member'},
    {type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{input_tokens:5,output_tokens:2,total_tokens:7}}},
   ]);
  },
 });
 const memText=await memRes.text();
 assert.match(memText,/"budgetSource":"PROFILE"/);
 assert.match(memText,/"requestOutputLimit":16384/);

 // 2. response.incomplete + max_output_tokens (member, NOT quota-bound) -> MODEL_OUTPUT_LIMIT_REACHED + reasoning_exhausted
 const cap=makeDb();
 cap.db.session=async()=>({...actor,kind:'google'});
 const capRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,cap.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([
    {type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:{input_tokens:5,output_tokens:256,output_tokens_details:{reasoning_tokens:256},total_tokens:261}}},
   ]);
  },
 });
 const capText=await capRes.text();
 assert.match(capText,/MODEL_OUTPUT_LIMIT_REACHED/);
 assert.match(capText,/"reasoning_exhausted":true/);
 assert.match(capText,/"budget_source":"PROFILE"/);
 assert.doesNotMatch(capText,/DAILY_QUOTA_EXCEEDED|\[DONE\]/);
 assert.equal(cap.state.settled[0].actual,261);
 assert.equal(cap.state.settled[0].outcome,'FAILED');

 // 3. response.incomplete + content_filter -> MODEL_INCOMPLETE with safe reason
 const cf=makeDb();
 const cfRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,cf.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([
    {type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'content_filter'},usage:{input_tokens:5,output_tokens:1,total_tokens:6}}},
   ]);
  },
 });
 const cfText=await cfRes.text();
 assert.match(cfText,/MODEL_INCOMPLETE/);
 assert.match(cfText,/"reason":"content_filter"/);
 assert.equal(cf.state.settled[0].actual,6);

 // 4. SSE error event WITHOUT usage -> MODEL_PROVIDER_FAILED (NOT MODEL_USAGE_UNAVAILABLE), UNKNOWN_OUTCOME settlement, no private detail leak
 const pf=makeDb();
 const pfRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,pf.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([{type:'error',error:{code:'server_error',message:'PRIVATE_UPSTREAM_DETAIL'}}]);
  },
 });
 const pfText=await pfRes.text();
 assert.match(pfText,/MODEL_PROVIDER_FAILED/);
 assert.doesNotMatch(pfText,/MODEL_USAGE_UNAVAILABLE/);
 assert.match(pfText,/"provider_error":"server_error"/);
 assert.ok(!pfText.includes('PRIVATE_UPSTREAM_DETAIL'));
 assert.equal(pf.state.settled[0].outcome,'UNKNOWN_OUTCOME');
 assert.equal(pf.state.settled[0].actual,null);

 // 5. response.failed WITH consistent usage -> MODEL_PROVIDER_FAILED, FAILED settlement
 const rf=makeDb();
 const rfRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,rf.db,{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([{type:'response.failed',response:{status:'failed',error:{code:'overloaded'},usage:{input_tokens:5,output_tokens:0,total_tokens:5}}}]);
  },
 });
 const rfText=await rfRes.text();
 assert.match(rfText,/MODEL_PROVIDER_FAILED/);
 assert.match(rfText,/"provider_error":"overloaded"/);
 assert.match(rfText,/"retryable":true/);
 assert.equal(rf.state.settled[0].outcome,'FAILED');
 assert.equal(rf.state.settled[0].actual,5);

 // 6. Non-OK HTTP status on /responses is classified with safe provider_error
 for(const [status,expectedStatus,expectedCode] of [[404,422,'MODEL_ENDPOINT_UNSUPPORTED'],[429,429,'MODEL_RATE_LIMITED'],[503,503,'PROVIDER_UNAVAILABLE']]){
  const h=makeDb();
  const r=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,h.db,{
   fetcher:async url=>url.endsWith('/responses/input_tokens')?Response.json({input_tokens:5}):new Response(JSON.stringify({error:{code:'upstream_code',message:'RAW_SECRET'}}),{status}),
  });
  assert.equal(r.status,expectedStatus);
  const raw=await r.text();
  assert.ok(!raw.includes('RAW_SECRET'));
  const parsed=JSON.parse(raw);
  assert.equal(parsed.error.code,expectedCode);
  assert.equal(parsed.error.diagnostic.provider_error,'upstream_code');
 }
});

test('PR-05: SSE chunk split across multi-byte UTF-8, trailing [DONE] without newline, malformed JSON, interrupted stream, and AbortSignal',async()=>{
 const encoder=new TextEncoder();
 const payload='data: '+JSON.stringify({choices:[{delta:{content:'星空圖片參考'}}]})+'\n\ndata: [DONE]';
 const bytes=encoder.encode(payload);
 const stream=new ReadableStream({
  start(c){
   for(let i=0;i<bytes.length;i+=2)c.enqueue(bytes.slice(i,i+2));
   c.close();
  },
 });
 const events=[];
 for await(const ev of streamResponse(new Response(stream,{headers:{'Content-Type':'text/event-stream'}})))events.push(ev);
 assert.equal(events.map(e=>e.choices?.[0]?.delta?.content||'').join(''),'星空圖片參考');

 // Malformed JSON fails with MODEL_STREAM_INVALID_JSON
 const badResp=new Response('data: {bad json\n\n',{headers:{'Content-Type':'text/event-stream'}});
 await assert.rejects(async()=>{for await(const _ of streamResponse(badResp)){}},{code:'MODEL_STREAM_INVALID_JSON'});

 // Missing [DONE] fails with STREAM_INTERRUPTED
 const cutResp=new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',{headers:{'Content-Type':'text/event-stream'}});
 await assert.rejects(async()=>{for await(const _ of streamResponse(cutResp)){}},{code:'STREAM_INTERRUPTED'});

 // AbortSignal stops active stream cleanly
 const ac=new AbortController();
 const slow=new ReadableStream({start(c){c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));}});
 await assert.rejects(async()=>{
  for await(const _ of streamResponse(new Response(slow,{headers:{'Content-Type':'text/event-stream'}}),ac.signal)){
   ac.abort();
  }
 });

 // Worker upstream malformed JSON emits MODEL_STREAM_INVALID_JSON instead of throwing raw SyntaxError
 const badUp=makeDb();
 const badUpRes=await chatRoute(makeReq({op:'stream',messages:[{role:'user',content:'Hi'}]}),env,badUp.db,{
  fetcher:async url=>url.endsWith('/responses/input_tokens')?Response.json({input_tokens:5}):new Response('data: {broken\n\n',{headers:{'Content-Type':'text/event-stream'}}),
 });
 const badUpText=await badUpRes.text();
 assert.match(badUpText,/MODEL_STREAM_INVALID_JSON/);
 assert.doesNotMatch(badUpText,/\[DONE\]/);
});

test('PR-08/09/10: linker emits round-scoped usage, marks known errors FAILED (not UNKNOWN_OUTCOME), and routes web search missing-provider cleanly',async()=>{
 const checkpoints=[],emitted=[],usageEvents=[];
 const linker=createChatLinker({
  request:async()=>Response.json({error:{code:'MODEL_TOKEN_COUNT_UNSUPPORTED',diagnostic:{stage:'TOKEN_COUNT',retryable:false,hint:'Switch provider.'}}},{status:422}),
  tool:()=>assert.fail(),
 });
 await assert.rejects(
  linker.run({
   messages:[{role:'user',text:'Hi'}],
   config:{model:'web',profileLevel:'L3'},
   signal:new AbortController().signal,
   runId:'r-fail',
   checkpoint:async s=>checkpoints.push(s),
   emit:e=>emitted.push(e),
   publish:async()=>assert.fail(),
   getOutput:()=>'',
  }),
  {code:'MODEL_TOKEN_COUNT_UNSUPPORTED'}
 );
 assert.equal(checkpoints.at(-1).status,'FAILED');
 const errEvt=emitted.find(e=>e.type==='error');
 assert.equal(errEvt.code,'MODEL_TOKEN_COUNT_UNSUPPORTED');
 assert.equal(errEvt.diagnostic.stage,'TOKEN_COUNT');

 // Missing Web provider returns WEB_SEARCH_PROVIDER_UNAVAILABLE (not INVALID_TOOL_ARGUMENT) and emits round on usage
 const host=createChatPlugins({actorId:'a1',roomId:'r1',authorize:async()=>true});
 const toolResults=[];
 let round=0;
 const webLinker=createChatLinker({
  request:async body=>{
   if(round++===0){
    return sse([
     {choices:[{delta:{tool_calls:[{index:0,id:'c1',function:{name:'wps',arguments:JSON.stringify({command:'web search --query "星空圖片參考"'})}}]},finish_reason:'tool_calls'}]},
     {usage:{prompt_tokens:10,completion_tokens:4},choices:[]},
     '[DONE]',
    ]);
   }
   toolResults.push(JSON.parse(body.messages.at(-1).content));
   return sse([
    {choices:[{delta:{content:'Provider not configured.'},finish_reason:'stop'}]},
    {usage:{prompt_tokens:14,completion_tokens:5},choices:[]},
    '[DONE]',
   ]);
  },
  tool:()=>assert.fail('must route to plugin host, not WPS core'),
 });
 await webLinker.run({
  messages:[{role:'user',text:'搜尋星空圖片參考'}],
  config:{model:'web',profileLevel:'L3'},
  signal:new AbortController().signal,
  runId:'r-web',
  plugin:opts=>host.run(opts),
  emit:e=>{if(e.type==='usage')usageEvents.push(e);},
  publish:async()=>{},
  getOutput:()=>'',
 });
 assert.equal(toolResults[0].error.code,'WEB_SEARCH_PROVIDER_UNAVAILABLE');
 assert.equal(toolResults[0].error.retryable,false);
 assert.ok(toolResults[0].error.hint);
 assert.deepEqual(usageEvents.map(u=>u.round),[1,2]);

 // Repeated deterministic failures stop at maxRepeatedTool
 let repRounds=0;
 const repLinker=createChatLinker({
  request:async()=>sse([{choices:[{delta:{tool_calls:[{index:0,id:'rep-'+repRounds++,function:{name:'wps',arguments:JSON.stringify({command:'web search --query "sky"'})}}]},finish_reason:'tool_calls'}]},'[DONE]']),
  tool:()=>assert.fail(),
 });
 await assert.rejects(
  repLinker.run({
   messages:[{role:'user',text:'sky'}],
   config:{model:'web',profileLevel:'L3'},
   signal:new AbortController().signal,
   runId:'r-loop',
   plugin:opts=>host.run(opts),
   emit:()=>{},
   publish:async()=>{},
   getOutput:()=>'',
  }),
  {code:'AI_TOOL_LOOP'}
 );
});
