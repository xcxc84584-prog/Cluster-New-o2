import test from 'node:test';
import assert from 'node:assert/strict';
import {collabRoute} from '../src/plugins/collab-api.mjs';
import {createBrowserCollabRunner} from '../../modules/collab/agent-executor.mjs';
import {profileSnapshot} from '../../modules/core/ai-profile.mjs';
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
