import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalByokTransport,chooseModelTransport} from '../../modules/chat/local-byok.mjs';
import {requestModel} from '../../modules/chat/ai-chat-interface/task.mjs';
import {CHAT_POLICY,PROFILE_VERSION,profileSnapshot} from '../../modules/core/ai-profile.mjs';
import {encode,decode} from '../../modules/stream/core.mjs';

const config={model:'custom',modelId:'fixture-model',key:'fixture-personal-key',profileLevel:'L3'};
const actorId=crypto.randomUUID(),snapshot=profileSnapshot({actorId,roomId:crypto.randomUUID(),taskId:crypto.randomUUID(),modelId:config.modelId,modelMode:config.model,profileLevel:'L3'});
const enc=new TextEncoder(),frame=e=>'data: '+JSON.stringify(e)+'\r\n\r\n';
const terminal=(output=[])=>({type:'response.completed',response:{status:'completed',model:config.modelId,output,usage:{input_tokens:10,output_tokens:2,total_tokens:12,input_tokens_details:{cached_tokens:1}}}});
function sse(events,{size=7,tail=''}={}){
 const bytes=enc.encode(events.map(frame).join('')+tail);
 return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=size)c.enqueue(bytes.slice(i,i+size));c.close()}}),{headers:{'content-type':'text/event-stream'}});
}
async function consume(req,history,contexts=[],round=1,tools=true){
 const r=await requestModel(req,config,history,tools,new AbortController().signal,contexts,snapshot,round,{web:true,imagine:true});
 const usages=[];for await(const event of r.events){const x=r.consume(event);if(x.usage)usages.push(x.usage);}
 return {...r.result(),usages};
}
test('personal key direct only; Web, None and preexisting resumes remain cloud',()=>{
 assert.equal(chooseModelTransport('web',{enabled:true}), 'CLOUD');
 assert.equal(chooseModelTransport('none',{enabled:true}), 'CLOUD');
 assert.equal(chooseModelTransport('custom',{enabled:true}), 'LOCAL_BYOK');
 assert.equal(chooseModelTransport('custom',{enabled:true},undefined,true), 'CLOUD');
 assert.equal(chooseModelTransport('custom',null,'LOCAL_BYOK',true), 'LOCAL_BYOK');
});
test('direct BYOK round trips real tool contexts and attachments through unchanged model interface',async()=>{
 let n=0;const call={type:'function_call',id:'fc_test',call_id:'call_test',name:'wps',arguments:JSON.stringify({command:'wps direct system status'})};
 const req=createLocalByokTransport({policy:{enabled:true},actorId,fetcher:async(url,opts)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer '+config.key);
  const b=JSON.parse(opts.body);assert.equal(b.store,false);assert.equal(b.model,config.modelId);assert.equal(b.parallel_tool_calls,false);
  assert.ok(b.tools.some(t=>t.name==='artifact_cli'));assert.ok(b.tools.some(t=>t.name==='web_cli'));
  if(++n===1){assert.equal(b.input[0].content[0].type,'input_text');assert.equal(b.input[0].content[1].file_data,'data:text/plain;base64,YWJj');return sse([terminal([call])]);}
  assert.deepEqual(b.input.at(-1),{type:'function_call_output',call_id:call.call_id,output:'SUCCESS'});
  return sse([{type:'response.output_text.delta',delta:'你好🌌'},{type:'response.output_text.delta',delta:' success'},terminal()]);
 }});
 const history=[{role:'user',content:[{type:'input_text',text:'inspect'},{type:'input_file',filename:'sample.txt',file_data:'data:text/plain;base64,YWJj'}]}];
 const a=await consume(req,history);assert.equal(a.finish,'tool_calls');assert.equal(a.calls[0].id,call.call_id);assert.equal(a.usages[0].input,10);
 history.push({role:'assistant',content:null,tool_calls:a.calls},{role:'tool',tool_call_id:call.call_id,content:'SUCCESS'});
 const b=await consume(req,history,[a.providerItems],2);assert.equal(b.finish,'stop');assert.equal(b.text,'你好🌌 success');assert.equal(n,2);
});
test('network loss after submission never retries or reports successful terminal',async()=>{
 let n=0;const req=createLocalByokTransport({policy:{enabled:true},actorId,fetcher:async()=>{n++;throw new TypeError('network')}});
 await assert.rejects(consume(req,[{role:'user',content:'test'}]),e=>e.code==='STREAM_INTERRUPTED'&&e.diagnostic.retryable===false);
 assert.equal(n,1);
});
test('partial, malformed and duplicate terminal events cannot release a tool',async()=>{
 for(const response of [sse([{type:'response.output_text.delta',delta:'partial'}]),sse([],{tail:'data: {\n\n'}),sse([terminal(),terminal()],{size:1024*1024})]){
  const req=createLocalByokTransport({policy:{enabled:true},actorId,fetcher:async()=>response});
  await assert.rejects(consume(req,[{role:'user',content:'test'}]),/STREAM_INTERRUPTED|MODEL_STREAM_INVALID_JSON|MODEL_STREAM_INVALID_EVENT/);
 }
});
test('denied model request stays preflight; incomplete never claims done',async()=>{
 let n=0;const req=createLocalByokTransport({policy:{enabled:true},actorId,fetcher:async()=>{n++;return sse([{type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}}]);}});
 const r=await req({op:'stream',model:'web',key:'fixture'});assert.equal(r.status,422);assert.equal(n,0);
 await assert.rejects(consume(req,[{role:'user',content:'test'}]),e=>e.code==='MODEL_OUTPUT_LIMIT_REACHED');assert.equal(n,1);
});
test('WPS codecs preserve exact bytes for varying boundary sizes',()=>{
 for(const n of [0,1,2,3,8191,8192,8193,1048576]){
  const b=Uint8Array.from({length:n},(_,i)=>(i*173)%256);
  assert.deepEqual(decode(encode(b)),b);
 }
});

import {isLocalChatWpsCommand} from '../../modules/command-core/registry.mjs';
import {createSseEventDecoder} from '../../modules/chat/ai-transport.mjs';
test('local authority is structurally limited to browser WPS Direct/Stream',()=>{
 for(const command of ['wps direct system status','wps direct mount list','wps stream read --resource fixture --offset 0 --length 1','md fold list --resource fixture'])assert.equal(isLocalChatWpsCommand(command),true,command);
 for(const command of ['wps direct system lps list','wps collab runtime list','web search --query test','imagine inspect --source-ref example','wps extension demo read','wps direct file unknown','wps direct system status --invalid 1'])assert.equal(isLocalChatWpsCommand(command),false,command);
});
test('normalized client SSE limits individual frames rather than entire received chunks',()=>{
 const dec=createSseEventDecoder({maxEventBytes:64});
 assert.equal(dec.push(enc.encode(Array.from({length:20},()=> 'data: {"choices":[]}\n\n').join(''))).length,20);
 assert.throws(()=>dec.push(enc.encode('data: '+ 'x'.repeat(70)+'\n\n')),/STREAM_LIMIT/);
});
