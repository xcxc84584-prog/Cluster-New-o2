import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {describeCall} from '../../modules/chat/wps-linker.mjs';
import {createChatPlugins} from '../../modules/chat/plugin-host.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createWps} from '../../modules/wps/index.mjs';
import {CHAT_POLICY,PROFILE_ERRORS} from '../../modules/core/ai-profile.mjs';

const call=(id,name,command,payload)=>({id,type:'function',function:{name,arguments:JSON.stringify({command,...(name==='wps'?{}:{payload:payload??null})})}});
const response=(calls)=>new Response('data: '+JSON.stringify({choices:[{delta:calls?{tool_calls:calls.map((c,index)=>({index,...c}))}:{content:'Done'},finish_reason:calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
const runOptions=(plugin,runId='run-fixture')=>({messages:[{role:'user',text:'Search sky'}],config:{model:'web',profileLevel:'L3'},runId,signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>'',plugin});
function fixture(providers={}){
 const storage=new Map(),audits=[],contexts=[];let wpsCalls=0;
 const core=createCommandCore({actorId:'actor-a',storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},engine:createWps({permissions:{},mounts:{}}),
 approve:async()=> 'once',audit:e=>{audits.push(e);return true;},locks:{request:async(_n,_o,fn)=>fn({})}});
 const host=createChatPlugins({actorId:'actor-a',roomId:'room-a',providers,audit:e=>audits.push(e),authorize:ctx=>{contexts.push(ctx);return core.authorizePlugin(ctx,{verify:()=>true})}});
 return {core,host,audits,contexts,tool:async command=>{wpsCalls++;return core.execute(command,{owner:true})},wpsCalls:()=>wpsCalls};
}

test('WPS wrapper and dedicated tools parse registered plugin syntax without adding WPS commands',()=>{
 const r=describeCall(call('a','wps','web search --query "星空圖片參考"'));
 assert.equal(r.plugin,'web');assert.equal(r.action,'search');assert.equal(r.op,'SEARCH');assert.equal(r.params.query,'星空圖片參考');
 assert.equal(describeCall(call('b','wps','imagine inspect --source-ref img_ref')).plugin,'imagine');
 assert.equal(describeCall(call('c','wps','wps direct command list')).plugin,undefined);
 assert.throws(()=>describeCall(call('d','wps','web search')),{code:'PLUGIN_INVALID_ARGUMENTS',command:'web search',missing:['query']});
 assert.throws(()=>describeCall(call('e','wps','web searchx --query test')),{code:'PLUGIN_UNKNOWN_COMMAND'});
 assert.throws(()=>describeCall(call('f','imagine_cli','web search --query test')),{code:'PLUGIN_INVALID_ARGUMENTS'});
 assert.throws(()=>describeCall({function:{name:'wps',arguments:'{"command":42}'}}),{code:'INVALID_TOOL_ARGUMENT'});
});

test('full model → WPS → command list / Plugin Gateway → model with unified policy and precise failures',async()=>{
 let searches=0,network=0;
 const f=fixture({search:async()=>{searches++;return {results:[]}},fetcher:async()=>{network++;throw Error('must not reach private network')}});
 const png=new Uint8Array(33);png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);png[19]=16;png[23]=16;png[24]=8;png[25]=6;
 const img=f.host.refStore.put({bytes:png}).ref_id;
 const stages=[
  ['wps','wps direct command list','SUCCESS'],
  ['wps','web search --query "test"','SUCCESS'],
  ['wps','imagine inspect --source-ref '+img,'SUCCESS'],
  ['web_cli','web model_server list','SUCCESS'],
  ['wps','web fetch --url http://127.0.0.1','WEB_SSRF_BLOCKED'],
  ['wps','web search','PLUGIN_INVALID_ARGUMENTS'],
  ['wps','web unknown --secret PRIVATE_MARKER','PLUGIN_UNKNOWN_COMMAND'],
  ['wps','web search --query denied','COMMAND_DENIED'],
 ];
 let round=0;const events=[],results=[];
 const linker=createChatLinker({tool:f.tool,audit:e=>{f.audits.push(e);return true;},request:async body=>{
  assert.deepEqual(body.plugins,{imagine:true,web:true});
  if(round){
   const result=JSON.parse(body.messages.at(-1).content),wanted=stages[round-1][2];
   results.push(result);assert.equal(wanted==='SUCCESS'?result.status:result.error?.code,wanted);
   if(wanted==='PLUGIN_INVALID_ARGUMENTS')assert.deepEqual(result.error.missing,['query']);
   if(wanted!=='SUCCESS'){assert.equal(result.error.retryable,false);assert.ok(!JSON.stringify(result).includes('PRIVATE_MARKER'));}
  }
  if(round===stages.length)return response(null);
  if(round===stages.length-1)await f.core.setRule('web search','DENY');
  const [name,command]=stages[round];
  return response([call('call-'+round++,name,command)]);
 }});
 await linker.run({...runOptions(options=>f.host.run(options)),emit:e=>events.push(e)});
 assert.equal(f.wpsCalls(),1);assert.equal(searches,1);assert.equal(network,0);
 assert.ok(results[0].result.commands.some(c=>c.command==='web search'));
 assert.ok(f.contexts.every(c=>c.actorId==='actor-a'&&c.roomId==='room-a'&&c.taskId==='run-fixture'&&c.callId?.startsWith('call-')));
 assert.equal(new Set(f.contexts.map(c=>c.operationId)).size,f.contexts.length);
 assert.equal(events.filter(e=>e.type==='tool'&&e.data.state==='done').length,4);
 assert.ok(!JSON.stringify(f.audits).includes('PRIVATE_MARKER'));
 f.core.dispose();
});

test('same deterministic Provider error across both wrappers executes once, respects existing loop cap, new task can retry',async()=>{
 const f=fixture();let rounds=0;const resultErrors=[],audits=[];
 const plugin=options=>f.host.run(options);
 const linker=createChatLinker({tool:()=>assert.fail('must not reach WPS Core'),audit:e=>{audits.push(e);return true;},request:async body=>{
  if(rounds){const result=JSON.parse(body.messages.at(-1).content);resultErrors.push(result);assert.equal(result.error.code,'WEB_SEARCH_PROVIDER_UNAVAILABLE');assert.equal(result.error.retryable,false);}
  return response([call('retry-'+rounds,rounds++%2?'web_cli':'wps','web search --query "sky"')]);
 }});
 await assert.rejects(linker.run(runOptions(plugin)),{code:PROFILE_ERRORS.loop});
 assert.equal(f.contexts.length,1);assert.equal(rounds,CHAT_POLICY.maxRepeatedTool+1);
 assert.equal(resultErrors.length,CHAT_POLICY.maxRepeatedTool);assert.equal(resultErrors[1].retry_suppressed,true);
 const meter=audits.findLast(x=>x.task_id==='chain').attributes.resource_usage;
 assert.equal(meter.suppressedToolRetries,CHAT_POLICY.maxRepeatedTool-1);assert.equal(meter.toolErrors.WEB_SEARCH_PROVIDER_UNAVAILABLE,CHAT_POLICY.maxRepeatedTool);
 const fresh=createChatLinker({tool:()=>assert.fail(),request:async body=>body.messages.at(-1).role==='tool'?response(null):response([call('retry-0','wps','web search --query sky')])});
 await fresh.run(runOptions(plugin,'new-run'));assert.equal(f.contexts.length,2);
 f.core.dispose();
});

test('one provider Call ID cannot execute twice in a task; distinct calls remain independent',async()=>{
 let calls=0;const f=fixture({search:async()=>{calls++;return {results:[]}}});
 const args={taskId:'run',callId:'same',source:'chat',command:'web search --query one'};
 assert.equal((await f.host.run(args)).status,'SUCCESS');
 await assert.rejects(f.host.run(args),{code:'DUPLICATE_TOOL_CALL'});
 assert.equal((await f.host.run({...args,callId:'different'})).status,'SUCCESS');assert.equal(calls,2);
 f.core.dispose();
});

test('provider exception text is not returned or logged, even by the underlying Gateway',async()=>{
 const privateText='https://example.com/?token=PRIVATE_TOKEN&api_key=PRIVATE_KEY';
 const f=fixture({search:async()=>{throw Object.assign(Error(privateText),{code:'WEB_NETWORK_ERROR'});}});
 const options={taskId:'safe-run',callId:'safe-call',source:'chat',command:'web search --query example'};
 const result=await f.host.run(options);
 assert.equal(result.error.code,'WEB_NETWORK_ERROR');
 assert.equal(result.error.reason,'WEB_NETWORK_ERROR');
 assert.ok(!JSON.stringify([result,f.audits]).includes('PRIVATE_TOKEN'));
 assert.ok(!JSON.stringify([result,f.audits]).includes('PRIVATE_KEY'));
 f.core.dispose();
});
