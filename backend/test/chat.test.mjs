import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute as route} from '../src/plugins/chat-api.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {describeCall} from '../../modules/chat/wps-linker.mjs';
const actor={id:crypto.randomUUID(),kind:'visitor'};
const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
const url='https://cluster.test/api/v1/chat';
const roomId=crypto.randomUUID(),taskId=crypto.randomUUID();
const make=(body,origin='https://cluster.test',cookie='__Host-cluster-o2='+ 'A'.repeat(43))=>new Request(url,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...(body.op==='stream'?{taskId,roomId,profileLevel:'L3',profileVersion:PROFILE_VERSION,round:(body.contexts?.length||0)+1}:{}),...body})});
// These original tests check provider protocol, not persistence. Adapt their
// existing quota spies to the new round admission/settlement interface.
const chatRoute=(request,env,db,options)=>route(request,env,{
 chatUsage:async()=>0,...db,
 beginChatRound:async x=>({decision:await db.reserveChat(x.actor,x.request,x.reserved,x.quota),snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs}),
 finishChatRound:async x=>{if(x.actual!=null)await db.settleChat?.(x.actor,x.request,x.actual);return true;},
},{...options,fetcher:(url,init)=>url.endsWith('/responses/input_tokens')?Response.json({input_tokens:7}):options.fetcher(url,init)});
const sse=events=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
const data={op:'stream',model:'web',requestId:crypto.randomUUID(),messages:[{role:'user',content:'Hello'}],tools:false};
test('requires origin and session and rejects fake model verification',async()=>{
 const db={session:async()=>actor};
 assert.equal((await chatRoute(make(data,'https://wrong.test'),env,db)).status,403);
 assert.equal((await chatRoute(make(data,undefined,''),env,db)).status,401);
 const r=await chatRoute(make({op:'verify',model:'web'}),env,db,{fetcher:async()=>Response.json({id:'wrong'})});assert.equal(r.status,422);
});
test('real provider protocol via injected fixture, quota check precedes upstream, actual usage settled',async()=>{
 const calls=[];let settled=false;
 const db={session:async()=>actor,reserveChat:async(a,i,n,limit)=>{calls.push([a,i,n,limit]);return 'OK'},settleChat:async(a,i,n)=>{assert.equal(n,9);settled=true}};
 const fetcher=async(url,options)=>{assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(options.headers.Authorization,'Bearer fixture-key');assert.equal(calls.length,1);assert.equal(JSON.parse(options.body).store,false);return sse([{type:'response.output_text.delta',delta:'Hi'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Hi'}]}],usage:{total_tokens:9,input_tokens:7,output_tokens:2}}}])};
 const r=await chatRoute(make(data),env,db,{fetcher});assert.equal(r.status,200);assert.match(await r.text(),/\[DONE\]/);assert.ok(settled);assert.equal(calls[0][3],10000);
 db.reserveChat=async()=> 'QUOTA';assert.equal((await chatRoute(make(data),env,db,{fetcher:()=>assert.fail('no upstream')})).status,429);
 db.reserveChat=async()=> 'DUPLICATE';assert.equal((await chatRoute(make(data),env,db,{fetcher:()=>assert.fail('no upstream')})).status,409);
});
test('legacy opt-out no longer hides WPS; registered call and audit gates still apply',async()=>{
 const calls=[],events=[];let round=0,output='',published=false;
 const linker=createChatLinker({request:async body=>{calls.push(body);if(round++===0)return sse([{choices:[{delta:{tool_calls:[{index:0,id:'call-1',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}}]},finish_reason:'tool_calls'}]},{usage:{prompt_tokens:4,completion_tokens:2},choices:[]},'[DONE]']);return sse([{choices:[{delta:{content:'# Done'},finish_reason:'stop'}]},{usage:{prompt_tokens:8,completion_tokens:3,prompt_tokens_details:{cached_tokens:2}},choices:[]},'[DONE]'])},tool:async command=>{assert.equal(command,'wps direct system status');return {status:'SUCCESS',result:{engine:'WPS'}}},audit:e=>{if(e.task_id==='output')assert.ok(published)}});
 await linker.run({messages:[{role:'user',text:'status'}],config:{model:'web',wps:false},signal:new AbortController().signal,runId:'run',emit:e=>{events.push(e);if(e.type==='delta')output+=e.text},publish:async()=>{published=true},getOutput:()=>output});
 assert.equal(output,'# Done');assert.ok(calls.every(body=>body.tools===true));assert.equal(calls[1].messages.at(-1).role,'tool');assert.match(calls[1].messages.at(-1).content,/SUCCESS/);assert.deepEqual(events.filter(e=>e.type==='tool').map(e=>e.data.state),['running','done']);assert.equal(events.filter(e=>e.type==='usage').length,2);
 assert.throws(()=>describeCall({function:{name:'wps',arguments:'{"command":"powershell rm foo"}'}}));
});
test('default tool exposure does not reach WPS if auditing or session validation fails',async()=>{
 const signals=['AUDIT_UNAVAILABLE','SESSION_CLOSED','RWXD_DENIED','DEVICE_NOT_AUTHORIZED'];
 for(const error of signals){
  const events=[];let round=0,gateCalls=0;
  const linker=createChatLinker({
   request:async body=>{
    assert.equal(body.tools,true);
    if(round++===0)return sse([{choices:[{delta:{tool_calls:[{index:0,id:'blocked',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}}]},finish_reason:'tool_calls'}]},'[DONE]']);
    assert.equal(body.messages.at(-1).role,'tool');
    const result=JSON.parse(body.messages.at(-1).content);
    assert.equal(result.error,error==='AUDIT_UNAVAILABLE'?'WPS_UNAVAILABLE':error);
    assert.notEqual(result.status,'SUCCESS');assert.equal(result.result,undefined);
    return sse([{choices:[{delta:{content:'Permission unavailable'},finish_reason:'stop'}]},'[DONE]']);
   },
   audit:e=>!(error==='AUDIT_UNAVAILABLE'&&e.task_id==='wps'&&e.status==='STARTED'),
   tool:async()=>{gateCalls++;throw Object.assign(Error(error),{code:error})}
  });
  await linker.run({messages:[{role:'user',text:'status'}],config:{model:'web'},signal:new AbortController().signal,runId:'run',emit:e=>events.push(e),publish:()=>{},getOutput:()=>''});
  assert.equal(gateCalls,error==='AUDIT_UNAVAILABLE'?0:1);
  assert.deepEqual(events.filter(e=>e.type==='tool').map(e=>e.data.state),['running','error']);
 }
});
test('interrupted stream never publishes successful completion',async()=>{
 const linker=createChatLinker({request:async()=>sse([{choices:[{delta:{content:'partial'}}]}]),tool:()=>assert.fail()});
 await assert.rejects(linker.run({messages:[{role:'user',text:'hi'}],config:{model:'web'},signal:new AbortController().signal,runId:'run',emit:()=>{},publish:()=>assert.fail(),getOutput:()=>''}),/STREAM_INTERRUPTED/);
});

test('Responses API multi-round continuation preserves encrypted reasoning only, registered WPS result returns to upstream',async()=>{
 let round=0,output='';const argument=JSON.stringify({command:'wps direct system status'});
 const db={session:async()=>actor,reserveChat:async()=> 'OK',settleChat:async()=>{}};
 const fetcher=async(url,options)=>{
  const p=JSON.parse(options.body);assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(p.store,false);assert.equal(p.tools[0].name,'wps');
  const usage={input_tokens:10,output_tokens:3,total_tokens:13,input_tokens_details:{cached_tokens:1}};
  if(round++===0)return sse([{type:'response.completed',response:{status:'completed',model:'gpt-6.2-sol',usage,output:[{type:'reasoning',id:'rs_fixture',summary:[{type:'summary_text',text:'not displayed'}],encrypted_content:'opaque-fixture'},{type:'function_call',id:'fc_fixture',call_id:'c1',name:'wps',arguments:argument}]}}]);
  assert.deepEqual(p.input[1],{type:'reasoning',id:'rs_fixture',summary:[],encrypted_content:'opaque-fixture'});
  assert.equal(p.input[2].call_id,'c1');assert.equal(p.input[3].type,'function_call_output');assert.match(p.input[3].output,/SUCCESS/);
  return sse([{type:'response.output_text.delta',delta:'Done'},{type:'response.completed',response:{status:'completed',model:'gpt-6.2-sol',usage,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Done'}]}]}}]);
 };
 const linker=createChatLinker({request:body=>chatRoute(make(body),env,db,{fetcher}),tool:async command=>{assert.equal(command,'wps direct system status');return {status:'SUCCESS',result:{engine:'WPS'}}}});
 await linker.run({messages:[{role:'user',text:'status'}],config:{model:'sol',modelId:'gpt-6.2-sol',key:'fixture'},signal:new AbortController().signal,runId:'run',emit:e=>{assert.ok(!JSON.stringify(e).includes('opaque-fixture'));if(e.type==='delta')output+=e.text},publish:()=>{},getOutput:()=>output});
 assert.equal(output,'Done');assert.equal(round,2);
});

test('web defaults to documented Luna; canonical Worker secret wins; missing key fails closed',async()=>{
 const db={session:async()=>actor,chatUsage:async()=>2};let hits=0;
 const verify=make({op:'verify',model:'web'});
 const denied=await chatRoute(make({op:'quota',actorId:crypto.randomUUID()}),{},db);assert.equal(denied.status,403);
 const r=await chatRoute(verify,{OPENAI_API_KEY:'primary',O2_CHAT_WEB_KEY:'legacy'},db,{fetcher:async(url,o)=>{hits++;assert.equal(url,'https://api.openai.com/v1/models/gpt-6-luna');assert.equal(o.headers.Authorization,'Bearer primary');return Response.json({id:'gpt-6-luna'})}});
 assert.equal(r.status,200);assert.equal((await r.json()).output.modelId,'gpt-6-luna');assert.equal(hits,1);
 const absent=await chatRoute(make(data),{},db,{fetcher:()=>assert.fail('must not contact upstream')});assert.equal(absent.status,503);assert.equal((await absent.json()).error.code,'WEB_MODEL_UNAVAILABLE');
 const q=await chatRoute(make({op:'quota'}),{},db);assert.deepEqual((await q.json()).output,{role:'visitor',limit:10000,used:2,bonus:0,remaining:9998,available:9998,modelId:'gpt-6-luna',configured:false});
 const member={...db,session:async()=>({...actor,kind:'google'})};
 const m=await chatRoute(make({op:'quota'}),{OPENAI_API_KEY:'secret'},member);assert.deepEqual((await m.json()).output,{role:'user',limit:100000,used:2,bonus:0,remaining:99998,available:99998,modelId:'gpt-6-luna',configured:true});
});

test('WPS authorization failure and malformed tool calls return error event, no false success',async()=>{
 const {invokeWPSTool}=await import('../../modules/chat/wps-linker.mjs');
 const events=[],signal=new AbortController().signal,call={id:'deny',function:{name:'wps',arguments:JSON.stringify({command:'wps direct mount list'})}};
 const result=await invokeWPSTool(call,async()=>({status:'DENIED',error:'RWXD_DENIED'}),e=>events.push(e),signal);
 assert.equal(result.status,'DENIED');assert.deepEqual(events.map(e=>e.data.state),['running','error']);assert.equal(events.at(-1).data.error,'RWXD_DENIED');
 const invalid=await invokeWPSTool({...call,id:'invalid',function:{name:'wps',arguments:'{"command":"shell anything"}'}},()=>assert.fail('must not execute'),e=>events.push(e),signal);
 assert.equal(invalid.error,'UNKNOWN_COMMAND');assert.equal(invalid.diagnostic.retryable,false);assert.equal(events.at(-1).data.state,'error');
});

test('Worker-compatible manual redirects and explicit verification diagnostics',async()=>{
 const db={session:async()=>actor,chatUsage:async()=>0};
 const request=()=>make({op:'verify',model:'web'});
 const cases=[
  [302,'MODEL_REDIRECT_BLOCKED'],[401,'API_KEY_INVALID'],[403,'MODEL_ACCESS_DENIED'],[404,'MODEL_ACCESS_DENIED'],[429,'MODEL_RATE_LIMITED'],[503,'MODEL_VERIFICATION_FAILED']
 ];
 for(const [status,code] of cases){
  let calls=0;const r=await chatRoute(request(),env,db,{fetcher:async(url,o)=>{calls++;assert.equal(o.redirect,'manual');assert.match(url,/^https:\/\/api\.openai\.com\/v1\/models\//);return new Response(null,{status,headers:{Location:'https://untrusted.test/'}})}});
  assert.equal(calls,1);assert.equal((await r.json()).error.code,code);
 }
 const timeout=await chatRoute(request(),env,db,{fetcher:async()=>{throw new DOMException('fixture','TimeoutError')}});
 assert.equal((await timeout.json()).error.code,'MODEL_CONNECTION_TIMEOUT');
 const badJson=await chatRoute(request(),env,db,{fetcher:async()=>new Response('invalid',{status:200})});
 assert.equal((await badJson.json()).error.code,'MODEL_RESPONSE_INVALID');
 const storage=await chatRoute(request(),env,{...db,chatUsage:async()=>{throw Error('fixture')}},{fetcher:async()=>Response.json({id:'fixture-model'})});
 assert.equal((await storage.json()).error.code,'CHAT_STORAGE_UNAVAILABLE');
});

test('stream uses manual redirect and never follows provider redirect',async()=>{
 let calls=0;
 const r=await chatRoute(make(data),env,{session:async()=>actor,reserveChat:async()=> 'OK'},{fetcher:async(url,o)=>{calls++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(o.redirect,'manual');return new Response(null,{status:307,headers:{Location:'https://untrusted.test/'}})}});
 assert.equal(calls,1);assert.equal((await r.json()).error.code,'MODEL_REDIRECT_BLOCKED');
});

test('Artifact CLI is advertised separately and carries structured Markdown through Responses continuation',async()=>{
 const db={session:async()=>actor,reserveChat:async()=> 'OK',settleChat:async()=>{}};
 const markdown='# Architecture\n\nA complete section.';
 const args=JSON.stringify({command:'artifact md append --id art_001 --content-ref content_inline',content:markdown});
 const fn={type:'function_call',id:'fc_artifact',call_id:'call_artifact',name:'artifact_cli',arguments:args};
 const result=JSON.stringify({status:'SUCCESS',command:'artifact md append',artifact_id:'art_001',version:0});
 let round=0;
 const fetcher=async(_,options)=>{
  const payload=JSON.parse(options.body);
  assert.deepEqual(payload.tools.map(t=>t.name),['wps','artifact_cli']);
  const schema=payload.tools[1].parameters;
  assert.equal(payload.tools[1].strict,true);
  assert.deepEqual(schema.required,['command','content']);
  assert.deepEqual(schema.properties.content.type,['string','null']);
  assert.equal(schema.additionalProperties,false);
  if(round++===0)return sse([{type:'response.completed',response:{status:'completed',usage:{input_tokens:7,output_tokens:3,total_tokens:10},output:[fn]}}]);
  assert.equal(payload.input[1].type,'function_call');
  assert.equal(payload.input[1].name,'artifact_cli');
  assert.equal(JSON.parse(payload.input[1].arguments).content,markdown);
  assert.ok(!JSON.parse(payload.input[1].arguments).command.includes(markdown));
  assert.deepEqual(payload.input[2],{type:'function_call_output',call_id:fn.call_id,output:result});
  return sse([{type:'response.output_text.delta',delta:'Appended.'},{type:'response.completed',response:{status:'completed',usage:{input_tokens:7,output_tokens:3,total_tokens:10},output:[]}}]);
 };
 const first=await chatRoute(make({...data,tools:true}),env,db,{fetcher});
 const stream=await first.text();assert.match(stream,/"name":"artifact_cli"/);assert.match(stream,/\[DONE\]/);
 const second=await chatRoute(make({...data,tools:true,requestId:crypto.randomUUID(),contexts:[[fn]],messages:[
  ...data.messages,{role:'assistant',content:null,tool_calls:[{id:fn.call_id,type:'function',function:{name:fn.name,arguments:args}}]},
  {role:'tool',tool_call_id:fn.call_id,content:result}
 ]}),env,db,{fetcher});
 assert.match(await second.text(),/Appended/);assert.equal(round,2);
});

test('Tool continuations reject detached, repeated and mismatched outputs before contacting provider',async()=>{
 const db={session:async()=>actor,reserveChat:async()=>assert.fail('must not reserve')};
 const fetcher=()=>assert.fail('must not contact upstream');
 const args='{"command":"artifact md inspect --id art_001","content":null}';
 const fn={type:'function_call',id:'fc_artifact',call_id:'call_artifact',name:'artifact_cli',arguments:args};
 const assistant={role:'assistant',content:null,tool_calls:[{id:fn.call_id,type:'function',function:{name:fn.name,arguments:args}}]};
 const output={role:'tool',tool_call_id:fn.call_id,content:'{"status":"SUCCESS"}'};
 const cases=[
  {messages:[...data.messages,output],contexts:[]},
  {messages:[...data.messages,assistant],contexts:[[fn]]},
  {messages:[...data.messages,assistant,output,output],contexts:[[fn]]},
  {messages:[...data.messages,assistant,{...output,tool_call_id:'other'}],contexts:[[fn]]},
  {messages:[...data.messages,assistant,output],contexts:[[{...fn,name:'wps'}]]},
  {messages:[...data.messages,assistant,output],contexts:[[{...fn,arguments:args+' '}]]},
 ];
 for(const c of cases){
  const r=await chatRoute(make({...data,...c,tools:true}),env,db,{fetcher});
  assert.equal(r.status,400);assert.equal((await r.json()).error.code,'INVALID_MESSAGES');
 }
});

test('Artifact CLI is never dispatched through text output or while the model tool flag is off',async()=>{
 const db={session:async()=>actor,reserveChat:async()=> 'OK'};
 const args='{"command":"artifact md create --name Example.md","content":null}';
 const call=name=>({type:'function_call',id:'provider-fixture',call_id:'fixture-id',name,arguments:args});
 for(const [name,code,tools] of [['artifact_cli','TOOLS_DISABLED',false],['unregistered','INVALID_RESPONSE_ITEMS',true]]){
  const r=await chatRoute(make({...data,tools}),env,db,{fetcher:async(_,options)=>{
   if(!tools)assert.equal(JSON.parse(options.body).tools,undefined);
   return sse([{type:'response.completed',response:{status:'completed',usage:{input_tokens:7,output_tokens:3,total_tokens:10},output:[call(name)]}}]);
  }});
  const body=await r.text();assert.match(body,new RegExp(code));assert.ok(!body.includes('tool_calls'));
 }
 const encoded=JSON.stringify(call('artifact_cli'));
 const r=await chatRoute(make({...data,tools:true}),env,db,{fetcher:async()=>sse([
  {type:'response.output_text.delta',delta:encoded},
  {type:'response.completed',response:{status:'completed',usage:{input_tokens:7,output_tokens:3,total_tokens:10},output:[{type:'message',role:'assistant',content:[{type:'output_text',text:encoded}]}]}}
 ])});
 const events=(await r.text()).split('\n').filter(line=>line.startsWith('data: {')).map(line=>JSON.parse(line.slice(6))).filter(e=>e.choices?.length);
 assert.equal(events[0].choices[0].delta.content,encoded);
 assert.equal(events[1].choices[0].finish_reason,'stop');assert.ok(!events[1].providerItems);
});

test('admitted provider and local PDF events share a task trace without logging private inputs',async()=>{
 const log=[],local=[],trace=crypto.randomUUID();
 const db={session:async()=>actor,recordSystemEvent:async e=>log.push(e),reserveChat:async()=> 'OK'};
 const upstream=()=>sse([{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{input_tokens:7,output_tokens:0,total_tokens:7}}}]);
 const r=await chatRoute(make({...data,taskId:trace,messages:[{role:'user',content:'PRIVATE-PROMPT'}]}),env,db,{fetcher:upstream});
 assert.equal(r.status,200);await r.text();
 const remote=log.find(e=>e.trace_id===trace);
 assert.ok(remote);assert.equal(remote.chain_run_id,trace);assert.equal(remote.actor_id,actor.id);assert.equal(remote.status,'SUCCESS');
 assert.match(remote.span_id,/^[0-9a-f-]{36}$/);
 let state;
 const {createArtifactCli}=await import('../../modules/artifact/cli.mjs');
 const cli=createArtifactCli({store:{load:async()=>state,save:async x=>{state=x}},authorize:()=>true,
  audit:e=>local.push(e),actorId:actor.id,roomId,renderPdf:async({progress,observePdf})=>{
   observePdf('PDF_COMPILE_START');
   progress('PRIVATE_PROMPT');
   observePdf('PDF_COMPILE_END',16777216);
   observePdf('PDF_QUALITY_ANALYZE');progress('VISUAL_CHECK',1,1);
   return {pages:1,bytes:new TextEncoder().encode('%PDF-1.7 fixture output bytes'),quality:{
    completion:'FINISHED',status:'NO_HEURISTIC_ISSUES',totalPages:1,
    scope:{completedTextPages:1,completedRasterPages:0,plannedRasterPages:0},textFingerprint:'PRIVATE-FINGERPRINT'
   }};
  }});
 let call=0;
 const run=(command,content)=>cli.run({source:'chat',profileLevel:'L3',taskId:trace,callId:'call'+(++call),command:'artifact pdf '+command,content});
 const {artifact_id:id}=await run('create --name "PRIVATE-FILE.pdf"');
 await run('write --id '+id+' --content-ref content_inline','# PRIVATE-TEXT');
 await run('validate --id '+id);
 await run('commit --id '+id);
 const validated=local.find(e=>e.event_type==='ARTIFACT_END'&&e.message==='artifact pdf validate');
 assert.equal(validated.trace_id,remote.trace_id);
 assert.equal(validated.chain_run_id,remote.chain_run_id);
 assert.equal(validated.parent_span_id,trace);
 assert.equal(validated.span_id,validated.operation_id);
 assert.match(validated.attributes.pdf_events,/PDF_QUALITY_ANALYZE:1/);
 assert.equal(validated.attributes.wasm_linear_bytes,16777216);
 assert.equal(validated.attributes.pdf_quality_completion,'FINISHED');
 assert.equal(validated.attributes.pdf_page_total,1);
 assert.equal(validated.attributes.pdf_raster_pages,0);
 assert.equal(local.find(e=>e.message==='artifact pdf commit'&&e.event_type==='ARTIFACT_END').attributes.published_version,1);
 assert.ok(!JSON.stringify([remote,local]).match(/PRIVATE[-_]|fixture-key/));
 db.reserveChat=async()=> 'QUOTA';
 const denied=await chatRoute(make({...data,taskId:crypto.randomUUID()}),env,db,{fetcher:()=>assert.fail('not admitted')});
 assert.equal(denied.status,429);
 assert.equal(log.at(-1).trace_id,null);
});

test('approved PDF page goes through the quota-metered provider once and is excluded from checkpoints and audits',async()=>{
 const seen=[],events=[],checkpoints=[],actorLogs=[],jpeg='/9j/REVIEWPAGE==',artifactId='art_'+'a'.repeat(32);
 const cfg={...env,AI_PDF_VISION_MODELS:'other, fixture-model'},usage={total_tokens:9,input_tokens:7,output_tokens:2};
 const modelCall=(callId,command)=>({type:'function_call',id:'fc_'+callId,call_id:callId,name:'artifact_cli',arguments:JSON.stringify({command,content:null})});
 const store={session:async()=>actor,reserveChat:async()=> 'OK',recordSystemEvent:async e=>actorLogs.push(e)};
 const fetcher=async(url,options)=>{
  const p=JSON.parse(options.body);seen.push(p);
  const imageItems=p.input.flatMap(i=>Array.isArray(i.output)?i.output:[]).filter(i=>i.type==='input_image');
  if(seen.length===2)assert.deepEqual(imageItems,[{type:'input_image',image_url:'data:image/jpeg;base64,'+jpeg,detail:'high'}]);
  else assert.deepEqual(imageItems,[]);
  const output=seen.length===1?[modelCall('review','artifact pdf review-page --id '+artifactId+' --if-revision 1 --page 2')]:
   seen.length===2?[modelCall('check','artifact pdf check --id '+artifactId)]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Reviewed sampled page only'}]}];
  return sse([{type:'response.completed',response:{status:'completed',model:'fixture-model',output,usage}}]);
 };
 const linker=createChatLinker({
  request:async body=>chatRoute(make({...body,profileLevel:'L7'}),cfg,store,{fetcher}),
  tool:()=>assert.fail('not WPS'),
  audit:e=>events.push(e)
 });
 await linker.run({messages:[{role:'user',text:'Review the current PDF layout'}],
  config:{model:'web',profileLevel:'L7'},signal:new AbortController().signal,runId:taskId,
  checkpoint:async state=>checkpoints.push(state),emit:()=>{},publish:async()=>{},getOutput:()=>'',
  artifact:async request=>request.command.includes('review-page')?
   (assert.equal(request.pdfVision,true),{status:'SUCCESS',pdfReview:{artifactId,revision:1,page:2,jpeg}}):{status:'SUCCESS'}});
 assert.equal(seen.length,3);
 assert.ok(!JSON.stringify([events,checkpoints,actorLogs]).includes(jpeg));
 assert.equal(actorLogs.filter(e=>e.event_type==='PDF_REVIEW_PROVIDER_INPUT'&&e.trace_id===taskId).length,1);
});

test('worker rejects disabled vision, wrong revision, and non-review tool image transport',async()=>{
 const id='art_'+'c'.repeat(32),jpeg='/9j/REVIEWPAGE==';
 const run=async({command,settings,revision=1})=>{
  const argumentsValue=JSON.stringify({command,content:null});
  return chatRoute(make({...data,profileLevel:'L7',messages:[...data.messages,
   {role:'assistant',content:null,tool_calls:[{type:'function',id:'c1',function:{name:'artifact_cli',arguments:argumentsValue}}]},
   {role:'tool',tool_call_id:'c1',content:'No text contained an image'}],
   contexts:[[{type:'function_call',id:'f1',call_id:'c1',name:'artifact_cli',arguments:argumentsValue}]],
   pdfReviewImage:{artifactId:id,revision,page:1,jpeg,callId:'c1'}}),settings,
   {session:async()=>actor,reserveChat:()=>assert.fail('do not reserve')},{fetcher:()=>assert.fail('no provider request')});
 };
 const command='artifact pdf review-page --id '+id+' --if-revision 1 --page 1',enabled={...env,AI_PDF_VISION_MODELS:'fixture-model'};
 assert.equal((await run({command,settings:env})).status,400);
 assert.equal((await run({command,settings:enabled,revision:2})).status,400);
 assert.equal((await run({command:'artifact pdf check --id '+id,settings:enabled})).status,400);
});
