import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {collabRoute} from '../src/plugins/collab-api.mjs';
import {PROFILE_VERSION,profileSnapshot} from '../../modules/core/ai-profile.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {createLocalTaskRuntime} from '../../modules/chat/local-task-runtime.mjs';
import {createLiveQueue,buildInjectedUserTurn,LIVE_QUEUE_STATUS} from '../../modules/chat/live-queue.mjs';
import {
 PROGRESS_STATUS,
 STARLIGHT_POLICY,
 computeProgressAt,
 computeStarlightSpeed,
 interpolateRate,
 isProgressVisible,
 isStarlightActive,
 createProgressController,
} from '../../modules/chat/progress-engine.mjs';
import {createBrowserCollabRunner} from '../../modules/collab/agent-executor.mjs';

const actor={id:crypto.randomUUID(),kind:'google'};
const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
const url='https://cluster.test/api/v1/chat';
const makeChatReq=body=>new Request(url,{
 method:'POST',
 headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
 body:JSON.stringify({actorId:actor.id,...body}),
});
const sse=events=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});

test('live queue enforces metadata, bounds, monotonic status lifecycle, batching and requeue',()=>{
 const q=createLiveQueue([],{taskId:'t1',roomId:'r1',maxItems:3});
 assert.throws(()=>q.enqueue({text:'   '}),{code:'LIVE_QUEUE_EMPTY'});
 const first=q.enqueue({id:'m1',text:'First update',createdAt:'2026-12-25T00:00:01.000Z'});
 assert.equal(first.status,LIVE_QUEUE_STATUS.PENDING);
 assert.equal(first.taskId,'t1');
 assert.equal(first.roomId,'r1');
 assert.throws(()=>q.enqueue({id:'m1',text:'Dup'}),{code:'LIVE_QUEUE_DUPLICATE'});
 q.enqueue({id:'m2',text:'Second update',files:[{_file:'f1',name:'spec.md',size:12,type:'text/markdown'}],createdAt:'2026-12-25T00:00:02.000Z',modelAttachments:true});
 assert.equal(q.pendingCount(),2);

 // Monotonic guard: cannot jump straight from PENDING to ADOPTED.
 assert.deepEqual(q.markAdopted('b0'),[]);
 const drained=q.drainPending({batchId:'b1',now:'2026-12-25T00:00:03.000Z'});
 assert.equal(drained.items.length,2);
 assert.equal(q.pendingCount(),0);
 assert.equal(q.get('m1').status,LIVE_QUEUE_STATUS.DELIVERED);
 assert.notEqual(q.get('m1').status,LIVE_QUEUE_STATUS.ADOPTED);

 // Pre-dispatch failure can safely requeue DELIVERED batch back to PENDING.
 assert.equal(q.requeueBatch('b1'),2);
 assert.equal(q.pendingCount(),2);
 const drained2=q.drainPending({batchId:'b2',now:'2026-12-25T00:00:04.000Z'});
 assert.equal(drained2.items.length,2);
 assert.deepEqual(q.markAcknowledged('b2','2026-12-25T00:00:05.000Z'),['m1','m2']);
 assert.equal(q.get('m1').status,LIVE_QUEUE_STATUS.ACKNOWLEDGED);
 assert.deepEqual(q.markAdopted('b2','2026-12-25T00:00:06.000Z'),['m1','m2']);
 assert.equal(q.get('m2').status,LIVE_QUEUE_STATUS.ADOPTED);

 // Terminal ADOPTED cannot regress to FAILED.
 assert.deepEqual(q.markFailed('b2','SOME_ERR'),[]);
 // New item after adopted fits inside active maxItems=3.
 const m3=q.enqueue({id:'m3',text:'Late note'});
 q.markFailed([m3.id],'provider-err!');
 assert.equal(q.get('m3').status,LIVE_QUEUE_STATUS.FAILED);
 assert.equal(q.get('m3').errorCode,'LIVE_INJECTION_FAILED');

 // Batching multiple messages into ONE user turn.
 const batched=buildInjectedUserTurn(drained2.items,{
  activeCollabTrees:['tree-alpha'],
  attachmentParts:[{type:'input_text',text:'[file note]'}],
 });
 assert.equal(batched.role,'user');
 assert.ok(Array.isArray(batched.content));
 assert.match(batched.content[0].text,/2 message\(s\)/);
 assert.match(batched.content[0].text,/1\. First update/);
 assert.match(batched.content[0].text,/2\. Second update/);
 assert.match(batched.content[0].text,/tree-alpha/);

 // Snapshot/restore preserves exact status history.
 const restored=createLiveQueue(q.snapshot(),{taskId:'t1',roomId:'r1'});
 assert.equal(restored.get('m1').status,LIVE_QUEUE_STATUS.ADOPTED);
 assert.equal(restored.get('m3').status,LIVE_QUEUE_STATUS.FAILED);
});

test('linker + real chatRoute: post-tool barrier defers unstarted tools, batches live follow-up, and passes inputItems/beginChatRound in same taskId',async()=>{
 const roomId=crypto.randomUUID(),taskId=crypto.randomUUID();
 const snap=profileSnapshot({taskId,actorId:actor.id,roomId,modelId:'gpt-6-luna',profileLevel:'L3',modelMode:'luna'});
 const q=createLiveQueue([],{taskId,roomId});
 const stateLog=[],events=[],audits=[],executedTools=[],providerBodies=[];
 let dbTaskState=null;

 // Simulate real db/009 + db/023 continuation_digest invariants.
 const db={
  session:async()=>actor,
  chatUsage:async()=>0,
  beginChatRound:async x=>{
   if(!dbTaskState){
    assert.equal(x.round,1);
    dbTaskState={room:x.room,state:'IN_FLIGHT',rounds:1,tools:0,digest:null};
   }else{
    assert.equal(dbTaskState.state,'READY','server task must be READY before next round');
    assert.equal(x.round,dbTaskState.rounds+1);
    assert.equal(x.prior,dbTaskState.digest,'continuation_digest must match');
    dbTaskState.rounds=x.round;
    dbTaskState.state='IN_FLIGHT';
   }
   return {decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs};
  },
  finishChatRound:async x=>{
   assert.ok(dbTaskState);
   dbTaskState.state=x.outcome;
   dbTaskState.tools+=(x.calls||0);
   dbTaskState.digest=x.next??null;
   return true;
  },
 };

 let roundNum=0;
 const fetcher=async(reqUrl,init)=>{
  if(reqUrl.endsWith('/responses/input_tokens'))return Response.json({input_tokens:30});
  const body=JSON.parse(init.body);
  providerBodies.push(body);
  roundNum++;
  const usage={input_tokens:30,output_tokens:10,total_tokens:40};
  if(roundNum===1){
   return sse([{type:'response.completed',response:{status:'completed',model:'gpt-6-luna',usage,output:[
    {type:'function_call',id:'fc_1',call_id:'call_1',name:'wps',arguments:JSON.stringify({command:'wps direct system status'})},
    {type:'function_call',id:'fc_2',call_id:'call_2',name:'wps',arguments:JSON.stringify({command:'wps direct mount list'})},
    {type:'function_call',id:'fc_3',call_id:'call_3',name:'wps',arguments:JSON.stringify({command:'wps direct command list'})},
   ]}}]);
  }
  assert.equal(roundNum,2);
  // Prove real chat-api.mjs inputItems() accepted tool outputs (including DEFERRED) followed by batched user injection.
  const outs=body.input.filter(i=>i.type==='function_call_output');
  assert.equal(outs.length,3);
  assert.match(outs[0].output,/SUCCESS/);
  assert.match(outs[1].output,/TOOL_DEFERRED_FOR_LIVE_INJECTION/);
  assert.match(outs[2].output,/TOOL_DEFERRED_FOR_LIVE_INJECTION/);
  const injected=body.input.at(-1);
  assert.equal(injected.role,'user');
  assert.match(injected.content,/Focus on security/);
  assert.match(injected.content,/Include summary/);
  return sse([
   {type:'response.output_text.delta',delta:'Updated plan executed'},
   {type:'response.completed',response:{status:'completed',model:'gpt-6-luna',usage,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Updated plan executed'}]}]}},
  ]);
 };

 let output='',published=false;
 const linker=createChatLinker({
  request:body=>chatRoute(makeChatReq(body),env,db,{fetcher}),
  tool:async command=>{
   executedTools.push(command);
   // User queues TWO follow-up messages while tool 1 is executing.
   q.enqueue({id:'u1',text:'Focus on security',createdAt:'2026-12-25T00:00:01.000Z'});
   q.enqueue({id:'u2',text:'Include summary',createdAt:'2026-12-25T00:00:02.000Z'});
   return {status:'SUCCESS',result:{ok:true}};
  },
  audit:e=>{audits.push(e);return true;},
 });

 const res=await linker.run({
  messages:[{role:'user',text:'Inspect system'}],
  config:{model:'luna',modelId:'gpt-6-luna',key:'fixture-key',profileLevel:'L3'},
  snapshot:snap,
  signal:new AbortController().signal,
  runId:taskId,
  hasLiveInjection:()=>q.hasPending(),
  drainLiveInjection:async()=>{
   const drained=q.drainPending({batchId:'batch-1'});
   if(!drained)return null;
   return {
    batchId:drained.batchId,
    itemIds:drained.items.map(i=>i.id),
    userMessage:buildInjectedUserTurn(drained.items),
   };
  },
  onLiveInjectionState:({batchId,status,errorCode})=>{
   if(status==='ACKNOWLEDGED')q.markAcknowledged(batchId);
   else if(status==='ADOPTED')q.markAdopted(batchId);
   else if(status==='FAILED')q.markFailed(batchId,errorCode);
   stateLog.push(status);
  },
  emit:e=>{events.push(e);if(e.type==='delta')output+=e.text;},
  publish:async()=>{published=true;},
  getOutput:()=>output,
 });

 assert.equal(published,true);
 assert.equal(output,'Updated plan executed');
 assert.equal(res.completedWithPendingLiveQueue,false);
 assert.deepEqual(executedTools,['wps direct system status']);
 assert.deepEqual(stateLog,['ACKNOWLEDGED','ADOPTED']);
 assert.equal(q.get('u1').status,LIVE_QUEUE_STATUS.ADOPTED);
 assert.equal(q.get('u2').status,LIVE_QUEUE_STATUS.ADOPTED);
 assert.equal(dbTaskState.state,'COMPLETE');
 assert.equal(audits.filter(e=>e.event_type==='CHAT_TOOL_DEFERRED').length,2);
 assert.equal(audits.filter(e=>e.event_type==='CHAT_LIVE_INJECTED').length,1);
 assert.equal(events.filter(e=>e.type==='progress'&&e.event==='injection_drained').length,1);
});

test('non-tool final round completes cleanly and reports completedWithPendingLiveQueue',async()=>{
 const q=createLiveQueue([],{taskId:'t2',roomId:'r2'});
 let output='';
 const linker=createChatLinker({
  request:async()=>{
   q.enqueue({id:'late-1',text:'Follow-up after final answer started'});
   return sse([{choices:[{delta:{content:'Initial reply'},finish_reason:'stop'}]},'[DONE]']);
  },
  tool:()=>assert.fail('no tool expected'),
 });
 const outcome=await linker.run({
  messages:[{role:'user',text:'Hi'}],
  config:{model:'web'},
  signal:new AbortController().signal,
  runId:'t2',
  hasLiveInjection:()=>q.hasPending(),
  drainLiveInjection:()=>assert.fail('must not mutate finalized task'),
  emit:e=>{if(e.type==='delta')output+=e.text;},
  publish:async()=>{},
  getOutput:()=>output,
 });
 assert.equal(output,'Initial reply');
 assert.equal(outcome.completedWithPendingLiveQueue,true);
 assert.equal(q.get('late-1').status,LIVE_QUEUE_STATUS.PENDING);
});

test('cooperative pause defers unstarted tools, saves PAUSED checkpoint, and resumes same runId with added follow-up',async()=>{
 const roomId=crypto.randomUUID(),taskId=crypto.randomUUID();
 const snap=profileSnapshot({taskId,actorId:actor.id,roomId,modelId:'gpt-6-luna',profileLevel:'L3',modelMode:'luna'});
 const rt=createLocalTaskRuntime({maxTasks:2});
 const handle=rt.start({roomId,taskId});
 const q=createLiveQueue([],{taskId,roomId});
 let savedPause=null,round=0,executed=[];

 const linker=createChatLinker({
  request:async body=>{
   round++;
   if(round===1){
    return sse([{choices:[{delta:{tool_calls:[
     {index:0,id:'c1',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}},
     {index:1,id:'c2',function:{name:'wps',arguments:'{"command":"wps direct mount list"}'}},
    ]},finish_reason:'tool_calls'}]},'[DONE]']);
   }
   assert.equal(round,2);
   const injected=body.messages.at(-1);
   assert.equal(injected.role,'user');
   assert.match(injected.content,/Resume with brief output/);
   return sse([{choices:[{delta:{content:'Resumed ok'},finish_reason:'stop'}]},'[DONE]']);
  },
  tool:async cmd=>{
   executed.push(cmd);
   assert.equal(rt.pause(roomId),true);
   assert.equal(rt.isPaused(roomId),true);
   assert.equal(handle.isPaused(),true);
   assert.equal(handle.signal.aborted,false,'cooperative pause must not hard-abort active tool');
   return {status:'SUCCESS',result:{ok:true}};
  },
 });

 const pausedOutcome=await linker.run({
  messages:[{role:'user',text:'Run checks'}],
  config:{model:'luna',modelId:'gpt-6-luna',key:'fixture-key',profileLevel:'L3'},
  snapshot:snap,
  signal:handle.signal,
  runId:taskId,
  isPauseRequested:()=>rt.isPaused(roomId),
  checkpoint:async state=>{if(state.status==='PAUSED')savedPause=structuredClone(state);},
  emit:()=>{},
  publish:()=>assert.fail('must pause before publish'),
  getOutput:()=>'',
 });
 handle.finish('WAITING_FOR_ROOM');

 assert.equal(pausedOutcome.paused,true);
 assert.equal(pausedOutcome.reason,'USER_PAUSED');
 assert.equal(savedPause.status,'PAUSED');
 assert.equal(savedPause.contexts.length,savedPause.meter.rounds);
 assert.deepEqual(executed,['wps direct system status']);
 assert.match(savedPause.history.at(-1).content,/TOOL_DEFERRED_FOR_PAUSE/);

 // User adds a follow-up while paused, then resumes the exact same runId.
 q.enqueue({id:'p1',text:'Resume with brief output'});
 const resumedHandle=rt.start({roomId,taskId});
 let out='';
 await linker.run({
  messages:[],
  config:{model:'luna',modelId:'gpt-6-luna',key:'fixture-key',profileLevel:'L3'},
  snapshot:snap,
  resume:savedPause,
  signal:resumedHandle.signal,
  runId:taskId,
  hasLiveInjection:()=>q.hasPending(),
  drainLiveInjection:async()=>{
   const d=q.drainPending({batchId:'bp'});
   return d?{batchId:d.batchId,itemIds:d.items.map(i=>i.id),userMessage:buildInjectedUserTurn(d.items)}:null;
  },
  emit:e=>{if(e.type==='delta')out+=e.text;},
  publish:async()=>{},
  getOutput:()=>out,
 });
 resumedHandle.finish('FINISHED');
 assert.equal(out,'Resumed ok');
});

test('Collab runner syncs bounded read-only requirement updates without altering capabilities or fencing',async()=>{
 const memory=()=>{let state=null;return {read:async()=>structuredClone(state),async commit(expected,next){if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}}};
 const stores=new Map(),audits=[];
 const roomId=crypto.randomUUID();
 let treeId,seenCapabilities=null,seenFence=null,seenNotice=false,startedResolve;
 const started=new Promise(resolve=>{startedResolve=resolve;});
 const db={
  session:async()=>actor,
  collabReady:async()=>true,
  collabAutonomousReady:async()=>true,
  collabRuntime:({treeId:id})=>{if(!stores.has(id))stores.set(id,memory());return stores.get(id);},
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:90000}),
  finishChatRound:async()=>true,
 };
 const req=body=>new Request('https://cluster.test/api/v1/collab',{
  method:'POST',
  headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
  body:JSON.stringify({actorId:actor.id,...body}),
 });
 let round=0;
 const fetcher=async(reqUrl,init)=>{
  if(reqUrl.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  const body=JSON.parse(init.body);
  round++;
  if(round===1){
   startedResolve();
   return sse([{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'function_call',id:'fc1',call_id:'call1',name:'wps',arguments:JSON.stringify({command:'wps direct system status'})}],usage:{total_tokens:30,input_tokens:20,output_tokens:10}}}]);
  }
  seenNotice=JSON.stringify(body.input).includes('Prefer concise bullet list');
  return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'done'}]}],usage:{total_tokens:30,input_tokens:20,output_tokens:10}}}]);
 };
 const api=async(body,_sig,stream=false)=>{
  const r=await collabRoute(req(body),{},db,{fetcher});
  if(stream)return r;
  const d=await r.json();if(!r.ok)throw Object.assign(Error(d.error),{code:d.error});return d;
 };
 const created=await api({op:'create',mode:'AUTONOMOUS',originRoomId:roomId,prompt:'analyze',budget:4000,profileLevel:'L3'});
 treeId=created.tree.id;
 const runner=createBrowserCollabRunner({
  actorId:actor.id,
  roomId,
  config:{model:'custom',modelId:'fixture-model',key:'fixture-key',profileLevel:'L3'},
  profileSnapshot,
  api,
  audit:e=>{audits.push(e);return true;},
  tool:async(_cmd,_sig,_prog,extra)=>{
   seenCapabilities=extra.chatAgent.capabilities;
   seenFence=extra.chatAgent.fence;
   const res=runner.notifyRequirementUpdate({batchId:'sync-1',summary:'Prefer concise bullet list',treeIds:[treeId]});
   assert.deepEqual(res.notifiedTrees,[treeId]);
   return {status:'SUCCESS',result:{ok:true}};
  },
 });
 const outcome=await runner.run(treeId);
 await started;
 assert.equal(outcome.executionStatus,'SUCCEEDED');
 assert.equal(seenNotice,true,'active Collab task must receive Main Agent requirement update at safe checkpoint');
 assert.ok(Array.isArray(seenCapabilities));
 assert.equal(typeof seenFence,'number');
 assert.ok(audits.some(a=>a.event_type==='COLLAB_LIVE_REQUIREMENT_SYNC'));
});

test('progress engine enforces formula, 99% cap, non-subtracting injection, pause freeze, serialization, and starlight speed safety',()=>{
 assert.equal(STARLIGHT_POLICY.minPeriodSec,1.2);
 assert.equal(STARLIGHT_POLICY.maxPeriodSec,8.0);
 assert.equal(STARLIGHT_POLICY.defaultPeriodSec,3.0);

 // Starlight speed clamp, v=0 safe stop, and signed reverse flow on negative velocity.
 assert.deepEqual(computeStarlightSpeed(0),{periodSec:null,playbackRate:0,signedRate:0,direction:0,active:false});
 assert.deepEqual(computeStarlightSpeed(-2),{periodSec:4.5,playbackRate:3/4.5,signedRate:-(3/4.5),direction:-1,active:true});
 assert.equal(computeStarlightSpeed(100).periodSec,1.2);
 assert.equal(computeStarlightSpeed(0.1).periodSec,8.0);
 assert.equal(computeStarlightSpeed(3.0).periodSec,3.0);
 assert.equal(computeStarlightSpeed(3.0).playbackRate,1.0);
 assert.equal(computeStarlightSpeed(3.0).direction,1);
 assert.equal(interpolateRate(1,2,0,400),1);
 assert.equal(interpolateRate(1,2,400,400),2);
 assert.ok(interpolateRate(1,2,200,400)>1.5&&interpolateRate(1,2,200,400)<2);

 // Linear start advance, bounded predictive ceiling (never falsely climbs to 99% without work evidence).
 let clock=1000;
 const ctrl=createProgressController(null,{now:()=>clock});
 assert.equal(isProgressVisible(ctrl.status),false);
 assert.equal(isStarlightActive(ctrl.status),false);
 ctrl.start(clock);
 assert.equal(isProgressVisible(ctrl.status),true);
 assert.equal(isStarlightActive(ctrl.status),true);
 clock+=5000;
 const p5=ctrl.display;
 assert.ok(p5>14&&p5<24,`expected bounded advance ~19-21%, got ${p5}`);
 clock+=120_000;
 assert.ok(ctrl.display<=99,'must never exceed 99% before completion');
 assert.ok(ctrl.display<30,`must not falsely creep toward 99% without new work evidence, got ${ctrl.display}`);

 // Unadopted live injection never subtracts progress; only lowers velocity.
 const beforeInject=ctrl.display;
 ctrl.onLiveInjectionReceived(clock);
 assert.ok(ctrl.display>=beforeInject);
 assert.equal(ctrl.velocity,1.0);

 // Pause freezes progress & starlight; snapshot/restore preserves frozen value.
 const frozenVal=ctrl.display;
 ctrl.pause(clock);
 assert.equal(isProgressVisible(ctrl.status),true);
 assert.equal(isStarlightActive(ctrl.status),false);
 assert.equal(ctrl.velocity,0);
 clock+=60_000;
 assert.equal(ctrl.display,frozenVal);
 const snap=ctrl.snapshot(clock);
 const restored=createProgressController(snap,{now:()=>clock+10_000});
 assert.equal(restored.status,PROGRESS_STATUS.PAUSED);
 assert.equal(restored.display,frozenVal);

 // Await auth freezes similarly; complete reaches 100%; cancel/fail hide.
 restored.awaitAuth(clock);
 assert.equal(isProgressVisible(restored.status),true);
 assert.equal(isStarlightActive(restored.status),false);
 restored.resume(clock);
 assert.equal(isStarlightActive(restored.status),true);
 restored.complete(clock);
 assert.equal(restored.display,100);
 assert.equal(isStarlightActive(restored.status),false);

 assert.equal(computeProgressAt({status:PROGRESS_STATUS.FAILED,p0:50,display:50,v:3,anchorAt:0},1000),0);
 assert.equal(isProgressVisible(PROGRESS_STATUS.FAILED),false);
 assert.equal(isProgressVisible(PROGRESS_STATUS.CANCELLED),false);
});

test('Worker serves /assets/chat/live-queue.mjs and /assets/chat/progress-engine.mjs with HTTP 200',async()=>{
 const workerEnv={
  O2_ENABLED:'1',
  O2_FLOW_KEY:'a'.repeat(64),
  O2_ORIGIN:'https://cluster.test',
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',
  O2_GOOGLE_CLIENT_SECRET:'fixture-client-secret',
  O2_DATABASE_URL:'postgresql://fixture:fixture@ep-fixture.neon.tech/neondb',
  ASSETS:{
   fetch:async req=>new Response('export const ok=true; // '+new URL(req.url).pathname,{status:200,headers:{'Content-Type':'text/javascript'}}),
  },
 };
 for(const path of ['/assets/chat/live-queue.mjs','/assets/chat/progress-engine.mjs']){
  const res=await worker.fetch(new Request('https://cluster.test'+path),workerEnv);
  assert.equal(res.status,200,`expected 200 for ${path}`);
  assert.match(await res.text(),new RegExp(path));
 }
});
