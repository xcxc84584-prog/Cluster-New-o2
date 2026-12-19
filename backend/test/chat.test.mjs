import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {describeCall} from '../../modules/chat/wps-linker.mjs';
const actor={id:crypto.randomUUID(),kind:'visitor'};
const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
const url='https://cluster.test/api/v1/chat';
const make=(body,origin='https://cluster.test',cookie='__Host-cluster-o2='+ 'A'.repeat(43))=>new Request(url,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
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
test('tool call loop sends actual result back; publish before output; no arbitrary shell',async()=>{
 const calls=[],events=[];let round=0,output='',published=false;
 const linker=createChatLinker({request:async body=>{calls.push(body);if(round++===0)return sse([{choices:[{delta:{tool_calls:[{index:0,id:'call-1',function:{name:'wps',arguments:'{"command":"wps direct system status"}'}}]},finish_reason:'tool_calls'}]},{usage:{prompt_tokens:4,completion_tokens:2},choices:[]},'[DONE]']);return sse([{choices:[{delta:{content:'# Done'},finish_reason:'stop'}]},{usage:{prompt_tokens:8,completion_tokens:3,prompt_tokens_details:{cached_tokens:2}},choices:[]},'[DONE]'])},tool:async command=>{assert.equal(command,'wps direct system status');return {status:'SUCCESS',result:{engine:'WPS'}}},audit:e=>{if(e.task_id==='output')assert.ok(published)}});
 await linker.run({messages:[{role:'user',text:'status'}],config:{model:'web',wps:true},signal:new AbortController().signal,runId:'run',emit:e=>{events.push(e);if(e.type==='delta')output+=e.text},publish:async()=>{published=true},getOutput:()=>output});
 assert.equal(output,'# Done');assert.equal(calls[1].messages.at(-1).role,'tool');assert.match(calls[1].messages.at(-1).content,/SUCCESS/);assert.deepEqual(events.filter(e=>e.type==='tool').map(e=>e.data.state),['running','done']);assert.equal(events.filter(e=>e.type==='usage').length,2);
 assert.throws(()=>describeCall({function:{name:'wps',arguments:'{"command":"powershell rm foo"}'}}));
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
 await linker.run({messages:[{role:'user',text:'status'}],config:{model:'sol',modelId:'gpt-6.2-sol',key:'fixture',wps:true},signal:new AbortController().signal,runId:'run',emit:e=>{assert.ok(!JSON.stringify(e).includes('opaque-fixture'));if(e.type==='delta')output+=e.text},publish:()=>{},getOutput:()=>output});
 assert.equal(output,'Done');assert.equal(round,2);
});
