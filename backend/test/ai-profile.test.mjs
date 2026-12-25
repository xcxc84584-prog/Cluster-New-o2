import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute as route} from '../src/plugins/chat-api.mjs';
import {CHAT_POLICY,PROFILE_VERSION,PROFILE_LEVELS,PROFILE_PARAMETERS,resolveProfile,normalizeConfig,profileSnapshot,attachmentSendMode} from '../../modules/core/ai-profile.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {createArtifactCli} from '../../modules/artifact/cli.mjs';
const actor={id:crypto.randomUUID(),kind:'visitor'},roomId=crypto.randomUUID();
const env={OPENAI_MODEL:'fixture-model',OPENAI_API_KEY:'fixture-key'};
const req=body=>new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+ 'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...body})});
const sse=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
const provider=(output=[],usage={total_tokens:7,input_tokens:4,output_tokens:3})=>sse([{type:'response.completed',response:{status:'completed',output,usage}}]);
const chatRoute=(request,env,db,{fetcher,count=()=>Response.json({input_tokens:4})}={})=>
 route(request,env,db,{fetcher:(url,options)=>url.endsWith('/responses/input_tokens')?count(url,options):fetcher(url,options)});
const base=(level='L3')=>({op:'stream',taskId:crypto.randomUUID(),roomId,round:1,requestId:crypto.randomUUID(),model:'web',messages:[{role:'user',content:'hi'}],tools:true,profileLevel:level,profileVersion:PROFILE_VERSION});
const fixture=()=>{
 const tasks=new Map(),records=[],sessions={valid:true};let admitted=0;
 const db={
  chatUsage:async()=>0,session:async()=>sessions.valid?actor:null,recordSystemEvent:async e=>records.push(e),
  beginChatRound:async x=>{
   const old=tasks.get(x.task),compare=s=>JSON.stringify({...s,createdAt:null});
   if(old&&(old.state!=='READY'||x.round!==old.round+1||x.prior!==old.next||x.usedTools!==old.tools))return {decision:'UNKNOWN_OUTCOME'};
   if(old&&compare(old.snapshot)!==compare(x.snapshot))return {decision:'AI_SNAPSHOT_MISMATCH'};
   if(!old&&x.round!==1)return {decision:'AI_SNAPSHOT_MISMATCH'};
   const state={state:'IN_FLIGHT',round:x.round,tools:x.usedTools,snapshot:old?.snapshot||x.snapshot};tasks.set(x.task,state);admitted++;
   return {decision:'OK',snapshot:state.snapshot,remainingMs:state.snapshot.effectiveLimits.taskMs};
  },
  finishChatRound:async x=>{const t=tasks.get(x.task);if(!t||t.state!=='IN_FLIGHT')return false;Object.assign(t,{state:x.outcome,next:x.next,tools:t.tools+(x.calls||0),usage:x.usage});return true;},
  cancelChatTask:async(_a,t,r)=>{const value=tasks.get(t);if(value?.snapshot.roomId!==r)return false;value.state='CANCELLED';return true;},
 };
 return {db,tasks,records,sessions,admitted:()=>admitted};
};
test('all nine target rows, clamps, default, immutable limits and fail-closed unknown provider caps',()=>{
 assert.equal(PROFILE_LEVELS.length,9);assert.equal(PROFILE_PARAMETERS.length,9);
 assert.equal(resolveProfile().level,'L3');
 assert.deepEqual(PROFILE_LEVELS.map(l=>resolveProfile(l).limits.outputTokens),[512,4096,8192,16384,32768,65536,131072,262144,262144]);
 assert.deepEqual(PROFILE_LEVELS.map(l=>resolveProfile(l).limits.rounds),[1,8,16,32,64,128,256,512,512]);
 assert.deepEqual(PROFILE_LEVELS.map(l=>resolveProfile(l).limits.requestBytes),[128,1024,2048,4096,8192,16384,16384,16384,16384].map(n=>n*1024));
 assert.deepEqual(PROFILE_LEVELS.map(l=>resolveProfile(l).limits.artifactFileBytes),[0,64,256,512,1024,2048,8192,16384,16384].map(n=>n*1024));
 assert.equal(resolveProfile('L0').limits.tools,0);assert.equal(resolveProfile('L0').limits.artifactRoomBytes,0);
 assert.equal(resolveProfile('L1').limits.artifactFileBytes,65536);assert.equal(resolveProfile('INF').limits.rounds,CHAT_POLICY.maxRounds);
 assert.equal(resolveProfile('L7',{provider:{outputTokens:1000},account:{tools:3}}).limits.outputTokens,1000);
 assert.equal(resolveProfile('INF',{account:{tools:3}}).limits.tools,3);
 assert.throws(()=>resolveProfile('L8'));assert.throws(()=>resolveProfile('INF',{provider:{outputTokens:null}}));
 const s=profileSnapshot({taskId:'t',actorId:'a',roomId:'r',modelId:'x'});
 assert.throws(()=>{s.effectiveLimits.tools=999});assert.equal(s.profileVersion,PROFILE_VERSION);
});
test('configuration migration keeps none and BYOK intent, rejects unrecognised versions',()=>{
 const old=normalizeConfig({model:'luna',modelId:'old',replies:false});
 assert.equal(old.model,'none');assert.equal(old.dormantModel,'luna');assert.equal(old.profileLevel,'L3');assert.ok(!('replies' in old));
 assert.equal(normalizeConfig({model:'sol',modelId:'untrusted'}).modelId,CHAT_POLICY.models.sol);
 assert.equal(normalizeConfig({model:'custom',modelId:'fixture-x'}).modelId,'fixture-x');
 assert.throws(()=>normalizeConfig({model:'custom',modelId:'https://example.test'}));
 assert.throws(()=>normalizeConfig({model:'web',profileVersion:'future'}));
});
test('attachment send uses the active model, never upgrades Web/None from a stored key',()=>{
 for(const model of ['luna','sol','custom']){
  const b=normalizeConfig({model,modelId:'fixture-vision'});
  assert.equal(attachmentSendMode(b,'personal-fixture'),'BYOK');assert.equal(attachmentSendMode(b,null),'REBIND');
 }
 assert.equal(attachmentSendMode(normalizeConfig({model:'web'}),'orphan-fixture'),'LOCAL_WEB');
 assert.equal(attachmentSendMode(normalizeConfig({model:'luna',replies:false}),'dormant-fixture'),'LOCAL_NONE');
 assert.throws(()=>attachmentSendMode({model:'unknown'},'fixture'));
});
test('custom verification uses only the fixed provider endpoint, validates actual returned id',async()=>{
 const {db}=fixture();
 const r=await chatRoute(req({op:'verify',model:'custom',modelId:'my-model',key:'fixture-byok'}),env,db,{fetcher:async(url,o)=>{
  assert.equal(url,'https://api.openai.com/v1/models/my-model');assert.equal(o.redirect,'manual');assert.equal(o.headers.Authorization,'Bearer fixture-byok');return Response.json({id:'my-model'});
 }});assert.equal(r.status,200);assert.equal((await r.json()).output.modelId,'my-model');
 const invalid=await chatRoute(req({op:'verify',model:'custom',modelId:'https://evil.test',key:'fixture'}),env,db,{fetcher:()=>assert.fail()});assert.equal(invalid.status,400);
});
test('Worker resolves all levels, rejects forged limits and no-model/legacy stream',async()=>{
 const f=fixture();
 for(const level of PROFILE_LEVELS){
  const body={...base(level),model:'luna',key:'fixture-key'};
  const r=await chatRoute(req(body),env,f.db,{fetcher:async(_,o)=>{
   const payload=JSON.parse(o.body);assert.equal(payload.max_output_tokens,Math.min(65536,resolveProfile(level).limits.outputTokens));
   if(level==='L0')assert.equal(payload.tools,undefined);return provider();
  }});
  assert.equal(r.status,200);assert.match(await r.text(),/\[DONE\]/);assert.equal(f.tasks.get(body.taskId).state,'COMPLETE');
 }
 for(const body of [{...base(),effectiveLimits:{outputTokens:999999}},{...base(),profileLevel:'L9'},{...base(),model:'none'},{...base(),profileVersion:'1'},{...base(),taskId:undefined}]){
  const r=await chatRoute(req(body),env,f.db,{fetcher:()=>assert.fail('forged request reached provider')});assert.ok(r.status>=400);
 }
 const tooLarge=await chatRoute(req({...base('L0'),messages:[{role:'user',content:'x'.repeat(131072)}]}),env,f.db,{fetcher:()=>assert.fail()});assert.equal(tooLarge.status,413);
 const tooMany=await chatRoute(req({...base('L0'),messages:Array.from({length:17},()=>({role:'user',content:'x'}))}),env,f.db,{fetcher:()=>assert.fail()});assert.equal(tooMany.status,413);
});
test('upstream unexpected tool at L0 cannot reach browser; revocation blocks tool release',async()=>{
 const f=fixture(),call={type:'function_call',id:'fn1',call_id:'call1',name:'wps',arguments:'{"command":"wps direct system status"}'};
 const r=await chatRoute(req(base('L0')),env,f.db,{fetcher:async()=>provider([call])});const text=await r.text();assert.match(text,/TOOLS_DISABLED/);assert.ok(!text.includes('tool_calls'));
 const second=await chatRoute(req(base()),env,f.db,{fetcher:async()=>{f.sessions.valid=false;return provider([call]);}});assert.match(await second.text(),/AUTH_REQUIRED/);
});
test('persisted round checkpoint resumes next model without repeating any prior tool; ambiguous outcomes stop',async()=>{
 const f=fixture(),body=base('L3'),snap=profileSnapshot({taskId:body.taskId,actorId:actor.id,roomId,modelId:'fixture-model',modelMode:'web',profileLevel:'L3'});
 let toolCalls=0,rounds=0,saved,completed=false;
 const fn={type:'function_call',id:'fn1',call_id:'call1',name:'wps',arguments:'{"command":"wps direct system status"}'};
 const request=(b,signal)=>chatRoute(req(b),env,f.db,{fetcher:async()=>++rounds===1?provider([fn]):provider([])});
 const controller=new AbortController(),linker=createChatLinker({request,tool:async()=>{toolCalls++;return {status:'SUCCESS',id:'operation-1'}}});
 await assert.rejects(linker.run({messages:[{role:'user',text:'hello'}],config:{model:'web'},snapshot:snap,signal:controller.signal,runId:snap.taskId,emit:()=>{},getOutput:()=>'',publish:()=>assert.fail(),checkpoint:async state=>{
  if(state.status==='ROUND_READY'){saved=structuredClone(state);controller.abort();}
 }}));
 assert.equal(saved.receipts[0].operationId,'operation-1');assert.equal(toolCalls,1);
 await linker.run({messages:[],config:{model:'web'},snapshot:snap,resume:saved,signal:new AbortController().signal,runId:snap.taskId,emit:()=>{},getOutput:()=>'',publish:async()=>{completed=true}});
 assert.equal(toolCalls,1);assert.equal(rounds,2);assert.ok(completed);assert.equal(f.tasks.get(body.taskId).state,'COMPLETE');
});
test('Artifact low profile rejects oversized content while user edits and existing permissions remain independent',async()=>{
 let value=null,denied=false;
 const cli=createArtifactCli({actorId:'a',roomId:'r',store:{load:async()=>structuredClone(value),save:async v=>{value=structuredClone(v)}},authorize:async()=>!denied,audit:()=>true});
 const run=(command,extra={})=>cli.run({source:'chat',taskId:'task',callId:crypto.randomUUID(),command:'artifact md '+command,profileLevel:'L1',...extra});
 assert.equal((await run('create --name test.md',{profileLevel:'L0'})).error.code,'ARTIFACT_PROFILE_DISABLED');
 const doc=await run('create --name test.md');assert.equal(doc.status,'SUCCESS');
 const cmd='write --id '+doc.artifact_id+' --content-ref content_inline';
 assert.equal((await run(cmd,{content:'x'.repeat(65537)})).error.code,'ARTIFACT_TOO_LARGE');
 denied=true;assert.equal((await run(cmd,{profileLevel:'INF',content:'ok'})).error.code,'ARTIFACT_DENIED');
 denied=false;assert.equal((await run(cmd,{source:'web',content:'x'.repeat(65537)})).status,'SUCCESS');
});

test('large request levels enforce actual upstream bytes; no fixed 2 MiB cap',async()=>{
 const f=fixture();
 for(const [level,size,ok] of [['L3',5,false],['L4',9,false],['L3',3,true],['L4',7,true],['L5',3,true],['L6',7,true],['L7',15,true],['INF',15,true]]){
  const b={...base(level),model:'luna',key:'fixture-key',messages:[{role:'user',content:'x'.repeat(size*1024*1024)}]};
  const r=await chatRoute(req(b),env,f.db,{fetcher:async(_,o)=>{assert.ok(ok);assert.ok(o.body.length>=size*1024*1024);return provider()}});
  assert.equal(r.status,ok?200:413);if(ok)assert.match(await r.text(),/\[DONE\]/);
 }
});
test('aggregate buffered request backpressure releases on cancel and rejects oversize',async()=>{
 const f=fixture(),b=()=>({...base('L7'),model:'luna',key:'fixture-key',messages:[{role:'user',content:'x'.repeat(9*1024*1024)}]});
 const held=await chatRoute(req(b()),env,f.db,{fetcher:async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: {}\n\n'))}}),{headers:{'Content-Type':'text/event-stream'}})});
 assert.equal(held.status,200);
 const refused=await chatRoute(req(b()),env,f.db,{fetcher:()=>assert.fail('aggregate limit exceeded')});
 assert.equal(refused.status,429);assert.equal((await refused.json()).error.code,'AI_REQUEST_BUSY');
 await held.body.cancel();
 const recovered=await chatRoute(req(b()),env,f.db,{fetcher:async()=>provider()});assert.equal(recovered.status,200);await recovered.text();
 const huge=await chatRoute(req({...base('INF'),messages:[{role:'user',content:'x'.repeat(CHAT_POLICY.maxBodyBytes)}]}),env,f.db,{fetcher:()=>assert.fail('hard limit exceeded')});
 assert.equal(huge.status,413);
});
test('high tier Artifact supports larger files and commit, lower tier still denies',async()=>{
 let value=null;
 const cli=createArtifactCli({actorId:'a',roomId:'r',store:{load:async()=>structuredClone(value),save:async v=>{value=structuredClone(v)}},authorize:async()=>true,audit:()=>true});
 const run=(level,command,content)=>cli.run({source:'chat',taskId:'large-artifact',callId:crypto.randomUUID(),command:'artifact md '+command,profileLevel:level,content});
 const doc=await run('L7','create --name large.md');
 const arg=' --id '+doc.artifact_id, contentRef=' --content-ref content_inline',size=CHAT_POLICY.artifactFileBytes;
 assert.equal((await run('L3','write'+arg+contentRef,'x'.repeat(1024*1024))).error.code,'ARTIFACT_TOO_LARGE');
 assert.equal((await run('L7','write'+arg+contentRef,'x'.repeat(size))).status,'SUCCESS');
 assert.equal((await run('L7','append'+arg+contentRef,'x')).error.code,'ARTIFACT_TOO_LARGE');
 assert.equal((await run('L7','validate'+arg)).status,'SUCCESS');
 assert.equal((await run('L7','commit'+arg)).status,'SUCCESS');
 assert.equal(value.docs[0].commit.size,size);
});

test('L4 actually permits more than twelve model calls with serialized tool budget',async()=>{
 const f=fixture();f.db.session=async()=>({...actor,kind:'member'});const b=base('L4'),snap=profileSnapshot({taskId:b.taskId,actorId:actor.id,roomId,modelId:'fixture-model',modelMode:'web',profileLevel:'L4'});
 let rounds=0,tools=0;
 const linker=createChatLinker({request:body=>chatRoute(req(body),env,f.db,{fetcher:async()=>{
  rounds++;
  const call={type:'function_call',id:'fn'+rounds,call_id:'call'+rounds,name:'artifact_cli',arguments:JSON.stringify({command:'artifact md inspect --id art_'+rounds.toString(16).padStart(32,'0'),content:null})};
  return provider(rounds<24?[call]:[]);
 }}),tool:()=>assert.fail()});
 await linker.run({messages:[{role:'user',text:'hello'}],config:{model:'web',profileLevel:'L4'},snapshot:snap,signal:new AbortController().signal,runId:snap.taskId,emit:()=>{},getOutput:()=>'',publish:async()=>{},artifact:async()=>{tools++;return {status:'SUCCESS'}}});
 assert.equal(rounds,24);assert.equal(tools,23);assert.equal(f.tasks.get(b.taskId).state,'COMPLETE');
});
test('reported provider output cannot exceed selected level',async()=>{
 const f=fixture();
 const low=await chatRoute(req(base('L0')),env,f.db,{fetcher:async()=>provider([],{total_tokens:514,input_tokens:1,output_tokens:513})});
 assert.match(await low.text(),/AI_PROFILE_BUDGET_EXCEEDED/);
 const high=await chatRoute(req({...base('L7'),model:'luna',key:'fixture-key'}),env,f.db,{fetcher:async(_,o)=>{
  assert.equal(JSON.parse(o.body).max_output_tokens,65536);return provider([],{total_tokens:65537,input_tokens:1,output_tokens:65536});
 }});
 assert.match(await high.text(),/\[DONE\]/);
});
test('V3 migrates saved V2 levels, bounds INF per provider and reserves only available quota',async()=>{
 assert.equal(normalizeConfig({model:'web',profileVersion:'2',profileLevel:'INF'}).profileVersion,'3');
 const f=fixture();let reserved;const begin=f.db.beginChatRound;
 f.db.beginChatRound=x=>{reserved=x.reserved;return begin(x)};
 f.db.chatUsage=async()=>6000;
 const reply=await chatRoute(req(base('INF')),env,f.db,{fetcher:async(_,o)=>{
  const n=JSON.parse(o.body).max_output_tokens;
  assert.ok(n>=16&&n<4000);return provider();
 }});
 assert.match(await reply.text(),/\[DONE\]/);assert.ok(reserved<=4000);
 f.db.chatUsage=async()=>10000;
 assert.equal((await chatRoute(req(base('INF')),env,f.db,{fetcher:()=>assert.fail()})).status,429);
 const byok={...base('INF'),model:'custom',modelId:'demo',key:'fixture'};
 const r=await chatRoute(req(byok),{AI_OUTPUT_CAPS:{demo:150000}},f.db,{fetcher:async(_,o)=>{
  assert.equal(JSON.parse(o.body).max_output_tokens,150000);return provider();
 }});
 assert.match(await r.text(),/\[DONE\]/);
});

test('managed Web counts exact inputs every round, settles actual usage, and retries in the same room',async()=>{
 const f=fixture(),b=base('INF'),fn={type:'function_call',id:'fn1',call_id:'call1',name:'wps',arguments:'{"command":"wps direct system status"}'};
 let used=5524,counted=[],runs=[],results=[],calls=0;
 f.db.chatUsage=async()=>used;
 const begin=f.db.beginChatRound;
 f.db.beginChatRound=async x=>{
  if(used+x.reserved>x.quota)return {decision:'QUOTA'};
  runs.push(x);return begin(x);
 };
 const finish=f.db.finishChatRound;
 f.db.finishChatRound=async x=>{results.push(x);used+=x.actual??0;return finish(x)};
 const data={...b,messages:[{role:'user',content:'測試'.repeat(1400)}]};
 let countForRound=150;
 const count=async(url,o)=>{
  assert.equal(url,'https://api.openai.com/v1/responses/input_tokens');
  assert.equal(o.method,'POST');assert.equal(o.redirect,'manual');assert.equal(o.headers.Authorization,'Bearer fixture-key');
  const payload=JSON.parse(o.body);assert.equal(payload.max_output_tokens,undefined);
  counted.push(payload);return Response.json({input_tokens:countForRound});
 };
 const first=await chatRoute(req(data),env,f.db,{count,fetcher:async(_,o)=>{
  const {model,input,tools,parallel_tool_calls,max_output_tokens}=JSON.parse(o.body);
  assert.deepEqual(counted[0],{model,input,tools,parallel_tool_calls});
  assert.equal(max_output_tokens,4326);
  return provider([fn],{total_tokens:180,input_tokens:150,output_tokens:30});
 }});
 assert.match(await first.text(),/tool_calls/);
 assert.equal(used,5704);assert.equal(runs[0].reserved,4476);
 const second={...b,round:2,requestId:crypto.randomUUID(),contexts:[[fn]],messages:[...data.messages,
  {role:'assistant',content:null,tool_calls:[{id:fn.call_id,type:'function',function:{name:fn.name,arguments:fn.arguments}}]},
  {role:'tool',tool_call_id:fn.call_id,content:'fixture tool result'}]};
 countForRound=4290;
 const stopped=await chatRoute(req(second),env,f.db,{count,fetcher:()=>assert.fail('must not generate')});
 assert.equal(stopped.status,429);assert.equal((await stopped.json()).error.code,'DAILY_QUOTA_EXCEEDED');
 assert.equal(counted[1].input.at(-1).output,'fixture tool result');assert.equal(used,5704);
 await f.db.cancelChatTask(actor.id,b.taskId,roomId);
 countForRound=12;
 const retry={...base('INF'),messages:[{role:'user',content:'Try again'}]};
 const reply=await chatRoute(req(retry),env,f.db,{count,fetcher:async(_,o)=>{
  calls++;assert.equal(JSON.parse(o.body).max_output_tokens,4284);
  return provider([],{total_tokens:16,input_tokens:12,output_tokens:4});
 }});
 assert.match(await reply.text(),/\[DONE\]/);assert.equal(calls,1);assert.equal(used,5720);
 assert.deepEqual(results.map(x=>x.actual),[180,16]);assert.equal(retry.roomId,b.roomId);assert.notEqual(retry.taskId,b.taskId);
});

test('quota-capped incomplete stream settles reported use, emits a recoverable error, and never releases a tool',async()=>{
 const f=fixture(),b=base('INF'),settled=[];
 f.db.chatUsage=async()=>9960;
 const finish=f.db.finishChatRound;
 f.db.finishChatRound=async x=>{settled.push(x);return finish(x)};
 const res=await chatRoute(req(b),env,f.db,{count:()=>Response.json({input_tokens:10}),fetcher:async(_,o)=>{
  assert.equal(JSON.parse(o.body).max_output_tokens,30);
  return sse([{type:'response.output_text.delta',delta:'Partial'},
   {type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:{input_tokens:10,output_tokens:30,total_tokens:40}}}]);
 }});
 const out=await res.text();
 assert.match(out,/Partial/);assert.match(out,/DAILY_QUOTA_EXCEEDED/);
 assert.doesNotMatch(out,/tool_calls|\[DONE\]/);
 assert.equal(settled[0].actual,40);assert.equal(settled[0].outcome,'FAILED');
});

test('exact count unavailable fails without estimating, reserving or generating',async()=>{
 const cases=[
  [()=>new Response(null,{status:403}),422,'MODEL_ACCESS_DENIED'],
  [()=>Response.json({input_tokens:'12'}),502,'MODEL_TOKEN_COUNT_INVALID_COUNT'],
  [()=>{throw Error('unreachable')},503,'MODEL_TOKEN_COUNT_UNAVAILABLE'],
 ];
 for(const [count,status,code] of cases){
  const f=fixture();
  const result=await chatRoute(req(base()),env,f.db,{count,fetcher:()=>assert.fail('must not generate without a count')});
  assert.equal(result.status,status);
  const body=await result.json();
  assert.equal(body.error.code,code);
  assert.equal(body.error.diagnostic.stage,'TOKEN_COUNT');
  assert.equal(f.admitted(),0);
 }
});

test('resource domains stay separate and device space bounds only transfer staging',()=>{
 const l0=resolveProfile('L0'),inf=resolveProfile('INF',{provider:{outputTokens:32000},account:{outputTokens:9000},storageFreeBytes:10*1024*1024});
 assert.equal(l0.domains.ai.tools,0);
 assert.equal(l0.domains.storage.artifactFileBytes,0);
 assert.equal(inf.domains.ai.outputTokens,9000);
 assert.deepEqual(inf.clamps.outputTokens.bindings,['ACCOUNT_LIMIT']);
 assert.equal(inf.domains.transfer.stageBytes,2*1024*1024);
 assert.deepEqual(inf.domains.transfer.stageBindings,['DEVICE_STORAGE']);
 assert.equal(inf.domains.storage.artifactFileBytes,16*1024*1024);
 assert.equal(inf.domains.render.markdownRenderBytes,2*1024*1024);
 assert.equal(resolveProfile('INF',{storageFreeBytes:0}).domains.transfer.stageBytes,0);
 assert.equal(resolveProfile('INF').domains.transfer.stageBytes,256*1024*1024);
});

test('large Markdown preview decodes only a bounded UTF-8 prefix without damaging full content',async()=>{
 const {markdownText}=await import('../../modules/chat/artifact-host.mjs');
 const text='漢'.repeat(800000),bytes=Buffer.from(text);
 const file={name:'large.md',artifactId:'fixture',size:bytes.length,data:'data:text/markdown;base64,'+bytes.toString('base64')};
 const result=markdownText(file,{preview:true});
 assert.equal(Buffer.byteLength(result),3*Math.floor((512*1024)/3));
 assert.equal(result,text.slice(0,result.length));
 assert.equal(markdownText(file),text);
});

test('room-detached BYOK pauses before tool admission and resumes from the saved response',async()=>{
 const f=fixture(),body=base(),modelId=CHAT_POLICY.models.luna;
 const snapshot=profileSnapshot({taskId:body.taskId,actorId:actor.id,roomId,modelId,modelMode:'luna',profileLevel:'L3'});
 const config={model:'luna',modelId,key:'browser-key-fixture'},rounds=[],tools=[];
 const fn={type:'function_call',id:'fn1',call_id:'call1',name:'wps',arguments:'{"command":"wps direct system status"}'};
 const request=(body,_signal)=>chatRoute(req(body),env,f.db,{fetcher:async()=>{rounds.push(body.round);return provider(body.round===1?[fn]:[]);}});
 const args={messages:[{role:'user',text:'hello'}],config,snapshot,runId:snapshot.taskId,emit:()=>{},getOutput:()=>'',signal:new AbortController().signal};
 let pausedCheckpoint,toolPending,output=false;
 const paused=await createChatLinker({request,tool:()=>assert.fail('paused task must not request a tool')}).run({
  ...args,beforeToolRound:()=>false,publish:()=>assert.fail('partial response published'),
  checkpoint:async state=>{if(state.status==='TOOL_READY')pausedCheckpoint=structuredClone(state);},
 });
 assert.deepEqual(paused,{paused:true});assert.deepEqual(rounds,[1]);
 assert.equal(pausedCheckpoint.operation,null);assert.equal(pausedCheckpoint.meter.tools,0);
 assert.ok(!JSON.stringify(pausedCheckpoint).includes(config.key));
 const linker=createChatLinker({request,tool:async command=>{tools.push(command);return{status:'SUCCESS'}}});
 await linker.run({...args,resume:pausedCheckpoint,publish:async()=>{output=true},checkpoint:async state=>{if(state.status==='TOOL_PENDING')toolPending=structuredClone(state);}});
 assert.deepEqual(rounds,[1,2]);assert.deepEqual(tools,['wps direct system status']);assert.equal(output,true);
 await assert.rejects(linker.run({...args,resume:toolPending,publish:()=>assert.fail()}));
 assert.deepEqual(rounds,[1,2]);assert.equal(tools.length,1);
});

test('provider stream downstream cancellation releases admitted work as unknown without refunding or inventing usage',async()=>{
 const f=fixture(),body={...base('L3'),model:'luna',key:'fixture-key'};
 let cancelled=0,finishes=[];
 const orig=f.db.finishChatRound;
 f.db.finishChatRound=async x=>{finishes.push(x);return orig(x)};
 const response=await chatRoute(req(body),env,f.db,{fetcher:async()=>new Response(new ReadableStream({
  start(c){c.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'));},
  cancel(){cancelled++;}
 }),{headers:{'Content-Type':'text/event-stream'}})});
 assert.equal(response.status,200);
 const reader=response.body.getReader();
 await reader.read();
 assert.equal(f.tasks.get(body.taskId).state,'IN_FLIGHT');
 await reader.cancel();
 assert.equal(f.tasks.get(body.taskId).state,'UNKNOWN_OUTCOME');
 assert.equal(finishes.length,1);assert.equal(finishes[0].actual,null);assert.equal(finishes[0].usage,null);
 assert.equal(cancelled,1);
});
