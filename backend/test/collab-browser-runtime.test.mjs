import test from 'node:test';
import assert from 'node:assert/strict';
import {collabRoute} from '../src/plugins/collab-api.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {readFile} from 'node:fs/promises';
import {createBrowserCollabRunner} from '../../modules/collab/agent-executor.mjs';
import {profileSnapshot} from '../../modules/core/ai-profile.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
const actor={id:crypto.randomUUID()},env={},roomId=crypto.randomUUID();
const req=body=>new Request('https://cluster.test/api/v1/collab',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...body})});
const memory=()=>{let state=null;return {read:async()=>structuredClone(state),async commit(expected,next){if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}}};
const sse=events=>new Response(events.map(x=>'data: '+JSON.stringify(x)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
test('real Collab API + browser unified linker: scoped BYOK model, spawn, wait/release, child WPS/LPS and collect',async()=>{
 const stores=new Map(),admitted=[],settled=[],toolCalls=[];let treeId,childTask,rootId;
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  chatUsage:async()=>assert.fail('BYOK must not use shared quota'),
  beginChatRound:async x=>{admitted.push(x);return {decision:'OK',snapshot:x.snapshot,remainingMs:90000}},
  finishChatRound:async x=>{settled.push(x);return true}};
 let rounds=0;
 const fetcher=async(url,options)=>{
  assert.equal(options.headers.Authorization,'Bearer fixture-key');
  const body=JSON.parse(options.body);
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  const i=++rounds;assert.equal(body.model,'fixture-model');assert.equal(body.store,false);
  let cmd=null;
  if(i===1)cmd='wps collab agent spawn --tree-id '+treeId+' --prompt child --budget 500';
  if(i===2)cmd='wps collab agent await --tree-id '+treeId+' --task-ids '+childTask;
  if(i===3)cmd='wps direct system lps status';
  if(i===5)cmd='wps collab agent collect --tree-id '+treeId+' --task-ids '+childTask;
  const item=cmd?{type:'function_call',id:'fc_'+i,call_id:'call_'+i,name:'wps',arguments:JSON.stringify({command:cmd}),status:'completed'}:null;
  return sse([...(item?[]:[{type:'response.output_text.delta',delta:i===4?'child done':'parent done'}]),
   {type:'response.completed',response:{status:'completed',model:'fixture-model',output:item?[item]:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const api=async(body,signal,stream=false)=>{
  const response=await collabRoute(req(body),env,db,{fetcher});
  if(stream)return response;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error),{code:data.error});
  return data;
 };
 const status=await api({op:'status'});assert.equal(status.runtimeEnabled,false);assert.equal(status.autonomousSupported,true);
 const created=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:4000,profileLevel:'L3'});
 treeId=created.tree.id;rootId=created.tree.agents[0].id;
 assert.equal(created.tree.mode,'AUTONOMOUS');
 await assert.rejects(api({op:'run',treeId}),{code:'COLLAB_BROWSER_EXECUTOR_REQUIRED'});
 const core=createCommandCore({actorId:actor.id,storage:{getItem:()=>null,setItem:()=>{}},engine:{execute:async()=>assert.fail('unplanned tool')},approve:async()=> 'once',audit:()=>true,locks:{request:async(_n,_o,fn)=>fn({})},
  lpsApi:async(op,args,ctx)=>{assert.equal(op,'status');assert.notEqual(ctx.agentId,rootId);toolCalls.push(ctx.agentId);return {available:true}},
  collabAgentApi:async(op,args,{chatAgent})=>{
   const body={op:op==='await'?'collect':op,treeId,scope:chatAgent.lease};
   if(op==='spawn'){body.prompt=args.prompt;body.budget=Number(args.budget);}
   else body.taskIds=args['task-ids'].split(',');
   const data=await api(body);if(op==='spawn')childTask=data.taskId;
   return op==='await'&&!data.allDone?{...data,collabWait:true,waitFor:body.taskIds}:data;
  }});
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'L3'},profileSnapshot,api,
  tool:(command,signal,progress,extra)=>core.execute(command,{chatAgent:extra.chatAgent,verifyRemote:extra.chatAgent.verify,userSignal:signal,onProgress:progress})});
 const result=await runner.run(treeId);
 assert.equal(result.tree.tasks.length,2);
 assert.equal(result.tree.tasks.every(t=>t.state==='SUCCEEDED'),true,JSON.stringify(result.tree.tasks));
 assert.equal(result.tree.tasks.find(t=>t.agentId===rootId).result,'parent done');
 assert.equal(result.tree.tasks.find(t=>t.agentId!==rootId).result,'child done');
 assert.equal(toolCalls.length,1);assert.equal(rounds,6);assert.equal(admitted.length,6);assert.equal(settled.length,6);
 assert.equal(result.tree.agents.reduce((n,a)=>n+a.used,0),240);
 assert.equal(JSON.stringify(result.tree).includes('fixture-key'),false);
 assert.equal(parse('wps collab runtime create --prompt root --budget 4000 --mode autonomous').args.mode,'autonomous');
});
test('browser leases reject stale fence, forged completion and duplicate claims; READ_ONLY unchanged',async()=>{
 const store=memory(),db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,collabRuntime:()=>store};
 const call=async body=>{const r=await collabRoute(req(body),env,db);return [r.status,await r.json()]};
 const [,created]=await call({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:4000});const treeId=created.tree.id;
 assert.equal((await call({op:'claim',treeId,originRoomId:crypto.randomUUID()}))[1].error,'COLLAB_BYOK_ROOM_REQUIRED');
 const [,claim]=await call({op:'claim',treeId,originRoomId:roomId});const scope=claim.scope;
 assert.equal((await call({op:'claim',treeId,originRoomId:roomId}))[1].error,'COLLAB_NO_READY_TASK');
 assert.equal((await call({op:'verify',treeId,scope:{...scope,fence:scope.fence+1}}))[1].error,'STALE_FENCING_TOKEN');
 assert.equal((await call({op:'complete',treeId,scope,outcome:'SUCCEEDED',result:'fabricated'}))[1].error,'COLLAB_MODEL_SEQUENCE_INVALID');
 assert.equal((await call({op:'complete',treeId,scope,outcome:'SUCCEEDED',result:'fabricated',usedTokens:0}))[0],400);
 assert.equal((await call({op:'complete',treeId,scope,outcome:'FAILED',result:'failed'}))[1].state,'FAILED');
 assert.equal((await call({op:'verify',treeId,scope}))[1].error,'STALE_FENCING_TOKEN');
});

test('production regression: insufficient budget fails all three admitted agents without a stuck pending model',async()=>{
 const stores=new Map();let countCalls=0,modelCalls=0,admissions=0;
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async()=>{admissions++;throw Error('must not admit over-budget round')}};
 const fetcher=async(url)=>{if(url.endsWith('/input_tokens')){countCalls++;return Response.json({input_tokens:6500})}modelCalls++;throw Error('must not generate')};
 const api=async(body,signal,stream=false)=>{
  const response=await collabRoute(req(body),env,db,{fetcher});
  if(stream)return response;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error),{code:data.error});return data;
 };
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:9000,profileLevel:'INF'});
 const treeId=tree.id;
 const a=await api({op:'spawn',treeId,prompt:'one',budget:3000});
 const b=await api({op:'spawn',treeId,prompt:'two',budget:3000});
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'INF'},profileSnapshot,api,tool:async()=>assert.fail('no authorized tool round')});
 const result=await runner.run(treeId);
 assert.equal(countCalls,3);assert.equal(modelCalls,0);assert.equal(admissions,0);
 assert.equal(result.tree.profileLevel,'INF');
 assert.equal(result.tree.tasks.length,3);
 for(const t of result.tree.tasks){assert.equal(t.state,'FAILED');assert.equal(t.errorCode,'COLLAB_BUDGET_EXCEEDED');assert.equal(t.pendingModel,undefined);assert.equal(t.lastModelReceipt.outcome,'REJECTED_BEFORE_SUBMIT');assert.equal(t.lastModelReceipt.budgetDiagnostic.measured_input,6500);assert.equal(t.lastModelReceipt.budgetDiagnostic.tree_total,9000);assert.equal(t.lastModelReceipt.budgetDiagnostic.provider_request_submitted,false)}
 const collected=await api({op:'collect',treeId,taskIds:[a.taskId,b.taskId]});
 assert.equal(collected.allDone,true);assert.equal(Object.values(collected.tasks).every(t=>t.state==='FAILED'),true);
});

test('two delegated image tasks use the scoped Worker route, keep image receipts, and publish only authorized attachments',async()=>{
 const {createChatPlugins,createWorkerImagineProvider}=await import('../../modules/chat/plugin-host.mjs');
 const stores=new Map(),published=[],audit=[],providerCalls=[];
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true,recordSystemEvent:async()=>{}};
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=';
 const fetcher=async(url,options)=>{
  assert.equal(options.headers.Authorization,'Bearer fixture-key');
  const body=JSON.parse(options.body);
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  if(url.endsWith('/images/generations')){providerCalls.push(body.prompt);return Response.json({data:[{b64_json:png}],usage:{total_tokens:123}})}
  const text=JSON.stringify(body.input);
  const prompt=text.includes('star-fixture')?'star-fixture':text.includes('aurora-fixture')?'aurora-fixture':text.includes('denied-fixture')?'denied-fixture':null;
  const call=prompt&&!text.includes('function_call_output')?{type:'function_call',id:'fc_'+crypto.randomUUID(),call_id:'call_'+crypto.randomUUID(),name:'imagine_cli',arguments:JSON.stringify({command:'imagine generate --prompt '+prompt,payload:null}),status:'completed'}:null;
  return sse([...(call?[]:[{type:'response.output_text.delta',delta:'done'}]),{type:'response.completed',response:{status:'completed',model:'fixture-model',output:call?[call]:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const api=async(body,signal,stream=false)=>{
  const response=await collabRoute(req(body),env,db,{fetcher});if(stream)return response;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error),{code:data.error});return data;
 };
 const config={model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'INF'};
 const worker=createWorkerImagineProvider({getModelConfig:()=>config,request:()=>assert.fail('scoped image must not bypass Collab'),collabRequest:api});
 const host=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:worker},authorize:()=>()=>true,audit:e=>{audit.push(e);return true},publishBatch:async(_target,files,guard)=>{guard();published.push(...files)}});
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:30000,profileLevel:'INF'});
 for(const [prompt,capabilities] of [['star-fixture',['write']],['aurora-fixture',['write']],['denied-fixture',['read']]])await api({op:'spawn',treeId:tree.id,prompt,budget:5000,capabilities});
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config,api,profileSnapshot,tool:()=>assert.fail('unexpected wps'),plugin:options=>host.run(options,{id:'msg'}),audit:e=>{audit.push(e);return true}});
 const done=await runner.run(tree.id);
 assert.deepEqual(providerCalls.sort(),['aurora-fixture','star-fixture']);assert.equal(published.length,2);
 const confirmed=done.tree.tasks.filter(t=>t.imageReceipts?.length);
 assert.equal(confirmed.length,2);for(const t of confirmed){assert.equal(t.imageReceipts[0].phase,'SETTLED');assert.equal(t.imageReceipts[0].reportedTokens,123)}
 assert.equal(done.tree.tasks.find(t=>t.prompt==='denied-fixture').imageReceipts,undefined);
 const logs=audit.filter(e=>e.plugin_id==='imagine'&&e.event_type==='TASK_END'&&e.status==='SUCCESS');
 assert.equal(logs.length,2);assert.ok(logs.every(e=>e.attributes.tree_id===tree.id&&e.attributes.agent_id&&e.chain_run_id));
 assert.equal(JSON.stringify(done.tree).includes('fixture-key'),false);
});

test('runtime launch returns before model completion, observes settlement and deduplicates active tree',async()=>{
 const stores=new Map();const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,collabRenewableReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  chatUsage:async()=>assert.fail('BYOK must not use shared quota'),
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true};
 let release,entered;const gate=new Promise(r=>{release=r}),provider=new Promise(r=>{entered=r});let calls=0;
 const fetcher=async(url)=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  calls++;entered();await gate;
  return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const api=async(body,signal,stream=false)=>{
  const response=await collabRoute(req(body),env,db,{fetcher});
  if(stream)return response;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error),{code:data.error});return data;
 };
 const created=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:4000,profileLevel:'L3'});
 const id=created.tree.id,lifecycle=new AbortController();
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'L3'},profileSnapshot,api,lifecycleSignal:lifecycle.signal,tool:async()=>assert.fail('unexpected tool')});
 try{
  const receipt=await runner.start(id);assert.equal(receipt.executionStatus,'RUNNING');assert.equal(receipt.renewableTime,true);
  await provider;
  assert.equal((await runner.start(id)).accepted,true);assert.equal(calls,1);
  assert.equal((await api({op:'inspect',treeId:id,originRoomId:roomId})).tree.tasks[0].state,'RUNNING');
  release();
  const [joined]=await runner.joinStarted();assert.equal(joined.value.executionStatus,'SUCCEEDED');assert.equal(calls,1);
 }finally{release();lifecycle.abort()}
});

test('auto budget is resolved by authority, stays within ceilings and preserves parent allocation; three real model rounds succeed',async()=>{
 const stores=new Map();let calls=0,counters=0;
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,collabRenewableReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true};
 const fetcher=async(url,opts)=>{
  if(url.endsWith('/input_tokens')){counters++;return Response.json({input_tokens:6500})}
  calls++;assert.ok(JSON.parse(opts.body).max_output_tokens>=16);
  return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:6600,input_tokens:6500,output_tokens:100}}}]);
 };
 const api=async(body,signal,stream=false)=>{signal?.throwIfAborted();const r=await collabRoute(req(body),env,db,{fetcher});if(stream)return r;const data=await r.json();if(!r.ok)throw Object.assign(Error(data.error),{code:data.error});return data;};
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:'auto',profileLevel:'INF'});
 assert.equal(tree.tokenBudget,200000);
 const a=await api({op:'spawn',treeId:tree.id,prompt:'one',budget:'auto',operationId:'auto-a'});
 const replay=await api({op:'spawn',treeId:tree.id,prompt:'one',budget:'auto',operationId:'auto-a'});
 assert.equal(replay.agentId,a.agentId);assert.equal(replay.taskId,a.taskId);assert.equal(replay.allocatedBudget,a.allocatedBudget);
 const b=await api({op:'spawn',treeId:tree.id,prompt:'two',budget:'auto'});
 assert.equal(a.allocatedBudget,100000);assert.equal(b.allocatedBudget,50000);
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'INF'},profileSnapshot,api,tool:async()=>assert.fail('no tool')});
 const result=await runner.run(tree.id);
 assert.equal(result.executionStatus,'SUCCEEDED');assert.equal(calls,3);assert.equal(counters,3);
 assert.equal(result.tree.agents.reduce((n,a)=>n+a.used,0),19800);
 assert.equal(result.tree.tokenBudget,200000);
 const narrow=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'narrow',budget:'auto',profileLevel:'L1',factorCeilings:{...resolveProfileFactors('L1'),treeTokenBudget:11000}});
 assert.equal(narrow.tree.tokenBudget,11000);
 await assert.rejects(api({op:'create',mode:'READ_ONLY',prompt:'read-only',budget:'auto',profileLevel:'L1'}));
});

test('outer agent await waits for real completion without a model polling loop; final request is not aborted before commit',async()=>{
 const stores=new Map();let release,entered,completionCount=0,collectCount=0,modelCalls=0;
 const gate=new Promise(r=>release=r),providerStarted=new Promise(r=>entered=r);
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,collabRenewableReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true};
 const fetcher=async(url)=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  modelCalls++;entered();await gate;
  return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const api=async(body,signal,stream=false)=>{
  signal?.throwIfAborted();
  if(body.op==='complete'){await new Promise(r=>setTimeout(r,15));signal?.throwIfAborted();completionCount++;}
  if(body.op==='collect')collectCount++;
  const r=await collabRoute(req(body),env,db,{fetcher});
  if(stream)return r;
  const data=await r.json();if(!r.ok)throw Object.assign(Error(data.error),{code:data.error});
  signal?.throwIfAborted();return data;
 };
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:4000,profileLevel:'L3'});
 let originOpen=true;
 const lifecycle=new AbortController();
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'L3'},profileSnapshot,api,lifecycleSignal:lifecycle.signal,guard:()=>{if(!originOpen)throw Object.assign(Error('CHAT_FOREGROUND_REQUIRED'),{code:'CHAT_FOREGROUND_REQUIRED'})},tool:async()=>assert.fail('no tool')});
 const taskIds=[tree.tasks[0].id];
 try{
  await runner.start(tree.id);await providerStarted;
  const collect=signal=>api({op:'collect',treeId:tree.id,taskIds,originRoomId:roomId},signal);
  let finished=false;const waiting=runner.awaitTasks(tree.id,{taskIds,collect}).then(r=>{finished=true;return r});
  await new Promise(r=>setTimeout(r,20));assert.equal(finished,false);
  assert.equal(modelCalls,1);assert.ok(collectCount<=2);
  const short=await runner.awaitTasks(tree.id,{taskIds,collect,timeoutMs:10});
  assert.equal(short.awaitTimedOut,true);assert.equal(short.allDone,false);
  release();
  const completed=await waiting;
  assert.equal(completed.allDone,true);assert.equal(completed.executionStatus,'SUCCEEDED');
  const [joined]=await runner.joinStarted();originOpen=false;
  assert.equal(joined.value.executionStatus,'SUCCEEDED');
  assert.equal(completionCount,1);assert.equal(modelCalls,1);
 }finally{release();lifecycle.abort();}
});

test('outer AI_TOOL_LOOP does not orphan already-started agent; panel drains before closing its room guard',async()=>{
 const panel=await readFile(new URL('../../modules/chat/panel.html',import.meta.url),'utf8');
 const executeRun=panel.slice(panel.indexOf('async function executeRun('));
 assert.ok(executeRun.indexOf('const settledCollab=await collabRunner?.joinStarted?.()')<executeRun.indexOf('entry.closing=true;'));
 assert.ok(executeRun.indexOf('entry.closing=true;')<executeRun.indexOf('execution.finish('));
 const stores=new Map();let release,entered;
 const gate=new Promise(r=>release=r),providerStarted=new Promise(r=>entered=r);
 const db={session:async()=>actor,collabReady:async()=>true,collabAutonomousReady:async()=>true,collabRenewableReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true};
 const fetcher=async(url)=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  entered();await gate;
  return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const api=async(body,signal,stream=false)=>{signal?.throwIfAborted();const r=await collabRoute(req(body),env,db,{fetcher});if(stream)return r;const data=await r.json();if(!r.ok)throw Object.assign(Error(data.error),{code:data.error});signal?.throwIfAborted();return data;};
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:4000,profileLevel:'L3'});
 let originOpen=true,outerRounds=0,toolCalls=0;
 const config={model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'INF'};
 const lifecycle=new AbortController();
 const runner=createBrowserCollabRunner({actorId:actor.id,roomId,config,profileSnapshot,api,lifecycleSignal:lifecycle.signal,guard:()=>{if(!originOpen)throw Object.assign(Error('CHAT_FOREGROUND_REQUIRED'),{code:'CHAT_FOREGROUND_REQUIRED'})},tool:async()=>assert.fail('no inner tool')});
 const command='wps collab runtime run --tree-id '+tree.id;
 const outer=createChatLinker({request:async()=>{
  const i=++outerRounds;
  const ev={choices:[{delta:{tool_calls:[{index:0,id:'launch-'+i,type:'function',function:{name:'wps',arguments:JSON.stringify({command})}}]},finish_reason:'tool_calls'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}};
  return new Response('data: '+JSON.stringify(ev)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 },tool:async()=>{toolCalls++;return {status:'SUCCESS',result:await runner.start(tree.id)}},audit:()=>true});
 try{
  await assert.rejects(outer.run({messages:[{role:'user',text:'collaborate'}],config,signal:lifecycle.signal,runId:crypto.randomUUID(),emit:()=>{},getOutput:()=>'',publish:async()=>assert.fail('outer must fail')}),{code:'AI_TOOL_LOOP'});
  await providerStarted;
  assert.equal(toolCalls,3);assert.equal(outerRounds,4);
  let cleaned=false;
  const drain=runner.joinStarted().then(out=>{originOpen=false;cleaned=true;return out});
  await new Promise(r=>setTimeout(r,15));assert.equal(cleaned,false);
  release();const [result]=await drain;
  assert.equal(result.value.executionStatus,'SUCCEEDED');
  assert.equal(result.value.tree.tasks[0].result,'done');
 }finally{release();lifecycle.abort();}
});

test('actor scheduler holds provider slots through streaming, not only HTTP response headers',async()=>{
 const stores=new Map(),localActor={id:crypto.randomUUID()},gates=[];let active=0,peak=0,waiting=false;
 const db={session:async()=>localActor,collabReady:async()=>true,collabAutonomousReady:async()=>true,
  collabRuntime:({treeId})=>{if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId)},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),finishChatRound:async()=>true};
 const fetcher=async url=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  active++;peak=Math.max(peak,active);
  return new Response(new ReadableStream({start(c){
   gates.push(()=>{c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'ok'}]}],usage:{input_tokens:20,output_tokens:5,total_tokens:25}}})+'\n\n'));active--;c.close()});
  }}),{headers:{'Content-Type':'text/event-stream'}});
 };
 const api=async(body,signal,stream=false)=>{
  const response=await collabRoute(req({...body,actorId:localActor.id}),env,db,{fetcher});
  if(stream)return response;
  const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error),{code:data.error});return data;
 };
 const {tree}=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'root',budget:50000,profileLevel:'INF'});
 for(let i=0;i<3;i++)await api({op:'spawn',treeId:tree.id,prompt:'child '+i,budget:5000});
 const lifecycle=new AbortController();
 const runner=createBrowserCollabRunner({actorId:localActor.id,roomId,config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'INF'},api,profileSnapshot,lifecycleSignal:lifecycle.signal,tool:()=>assert.fail('unexpected tool'),onEvent:e=>{if(e.type==='resourceWait'&&e.code==='LOCAL_ACTOR_CAPACITY')waiting=true}});
 const run=runner.run(tree.id);
 const until=async predicate=>{const t=Date.now();while(!predicate()){if(Date.now()-t>5000)throw Error('fixture did not advance');await new Promise(r=>setTimeout(r,10))}};
 try{
  await until(()=>gates.length>=3&&waiting);
  assert.equal(gates.length,3);assert.equal(active,3);
  gates.shift()();
  await until(()=>gates.length===3);
  assert.equal(peak,3);assert.equal(active,3);
  for(const close of gates.splice(0))close();
  const result=await run;assert.equal(result.executionStatus,'SUCCEEDED');assert.equal(result.tree.tasks.length,4);
 }finally{lifecycle.abort();for(const close of gates.splice(0))close();await run.catch(()=>{});}
});
