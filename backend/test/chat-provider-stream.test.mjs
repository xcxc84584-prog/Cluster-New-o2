import test from 'node:test';
import assert from 'node:assert/strict';
import {createProviderSseDecoder} from '../../modules/chat/provider-sse.mjs';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';

const encoder=new TextEncoder(),decode=bytes=>new TextDecoder().decode(bytes);
const event=(type,fields={})=>({type,...fields});
const terminal=event('response.completed',{response:{status:'completed',output:[],usage:{input_tokens:7,output_tokens:10,total_tokens:17}}});
const wire=e=>'data: '+JSON.stringify(e)+'\n\n';
const rawStream=s=>new Response(new ReadableStream({start(c){c.enqueue(encoder.encode(s));c.close()}}),{headers:{'Content-Type':'text/event-stream'}});
const fixture=({signal,fetcher,finish=true,audit,waitUntil,web=false}={})=>{
 const actor={id:crypto.randomUUID(),kind:'visitor'},settlements=[],requests=[];
 const request=new Request('https://cluster.test/api/v1/chat',{method:'POST',signal,headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({op:'stream',model:web?'web':'sol',modelId:web?'fixture-model':'gpt-6.2-sol',key:'fixture',actorId:actor.id,requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileVersion:PROFILE_VERSION,profileLevel:'L3',round:1,tools:false,messages:[{role:'user',content:'Hello'}]})});
 const repo={chatUsage:async()=>0,beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:30000}),markInlineRoundSubmitted:async()=>{},finishChatRound:async x=>{settlements.push(x);return finish},recordProviderMetric:async()=>{}};
 const route=()=>chatRoute(request,{O2_CHAT_WEB_KEY:'fixture-key',O2_CHAT_WEB_MODEL:'fixture-model'},{session:async()=>actor,recordSystemEvent:audit},{chatRepository:repo,waitUntil,fetcher:async(url,opts)=>{if(url.endsWith('/input_tokens'))return Response.json({input_tokens:7});requests.push([url,opts]);return fetcher()}});
 return {route,settlements,requests};
};
const parsed=s=>s.split('\n').filter(x=>x.startsWith('data: {')).map(x=>JSON.parse(x.slice(6)));

test('SSE decoder handles every split byte of multiline UTF-8 / CRLF and standalone CR frames',()=>{
 const values=[],s=': keepalive\r\nevent: response.output_text.delta\r\ndata: {"type": "response.output_text.delta",\r\ndata: "delta": "繁體🌌"}\r\n\r\ndata: {"type":"ignored"}\r\r';
 const d=createProviderSseDecoder({maxEventBytes:256,maxStreamBytes:4096,onEvent:e=>values.push(e)});
 for(const byte of encoder.encode(s))d.push(Uint8Array.of(byte));
 d.finish();assert.deepEqual(values,[event('response.output_text.delta',{delta:'繁體🌌'}),event('ignored')]);
});
test('SSE decoder bounds individual frames, not whole chunks, and rejects truncated terminal',()=>{
 const values=[],d=createProviderSseDecoder({maxEventBytes:128,maxStreamBytes:4096,onEvent:e=>values.push(e)});
 d.push(encoder.encode(wire(event('ignored')).repeat(50)));d.finish();assert.equal(values.length,50);
 const large=createProviderSseDecoder({maxEventBytes:64,maxStreamBytes:4096,onEvent:()=>assert.fail()});
 assert.throws(()=>large.push(encoder.encode(wire(event('ignored',{text:'繁'.repeat(25)})))),{code:'AI_STREAM_LIMIT'});
 const truncated=createProviderSseDecoder({maxEventBytes:1024,maxStreamBytes:4096,onEvent:()=>assert.fail()});
 truncated.push(encoder.encode(wire(terminal).slice(0,-1)));assert.throws(()=>truncated.finish(),{code:'STREAM_INTERRUPTED'});
});
test('many provider chunks are batched, intact and settled once; explicit terminal stops unclosed provider',async()=>{
 let i=0,cancelled=0;const text='Hello世界🌌',count=300;
 const f=fixture({fetcher:()=>new Response(new ReadableStream({pull(c){if(i<count){i++;c.enqueue(encoder.encode(wire(event('response.output_text.delta',{delta:text}))));}else if(i++===count)c.enqueue(encoder.encode(wire(terminal)));else return new Promise(()=>{});},cancel(){cancelled++}}),{headers:{'Content-Type':'text/event-stream'}})});
 const r=await f.route();assert.equal(r.status,200);const body=await r.text(),events=parsed(body),deltas=events.flatMap(e=>e.choices||[]).map(c=>c.delta?.content).filter(Boolean);
 assert.equal(deltas.join(''),text.repeat(count));assert.ok(deltas.length<count/10);assert.ok(body.includes('data: [DONE]'));assert.equal(cancelled,1);assert.equal(f.settlements.length,1);assert.equal(f.settlements[0].outcome,'COMPLETE');assert.equal(f.requests.length,1);
});
test('stream corruption, incomplete frame, or early [DONE] settle UNKNOWN without tool release or completion',async()=>{
 for(const [input,code] of [['data: {broken}\n\n'+wire(terminal),'MODEL_STREAM_INVALID_JSON'],[wire(terminal).slice(0,-1),'STREAM_INTERRUPTED'],['data: [DONE]\n\n','STREAM_INTERRUPTED'],[wire(terminal)+wire(terminal),'MODEL_STREAM_INVALID_EVENT']]){
  const f=fixture({fetcher:()=>rawStream(input)}),body=await (await f.route()).text();
  assert.match(body,new RegExp(code));assert.ok(!body.includes('data: [DONE]'));assert.equal(f.settlements.length,1);assert.equal(f.settlements[0].outcome,'UNKNOWN_OUTCOME');assert.equal(f.requests.length,1);
 }
});
test('downstream cancellation and upstream read error settle UNKNOWN exactly once',async()=>{
 let cancelled=0;const f=fixture({fetcher:()=>new Response(new ReadableStream({start(c){c.enqueue(encoder.encode(wire(event('response.output_text.delta',{delta:'partial'}))))},cancel(){cancelled++}}),{headers:{'Content-Type':'text/event-stream'}})});
 const reader=(await f.route()).body.getReader();await reader.read();await reader.cancel();assert.equal(cancelled,1);assert.equal(f.settlements.length,1);assert.equal(f.settlements[0].outcome,'UNKNOWN_OUTCOME');
 const failure=fixture({fetcher:()=>new Response(new ReadableStream({pull(c){c.error(Error('provider read failed'))}}),{headers:{'Content-Type':'text/event-stream'}})});
 const body=await (await failure.route()).text();assert.match(body,/STREAM_INTERRUPTED/);assert.ok(!body.includes('data: [DONE]'));assert.equal(failure.settlements.length,1);assert.equal(failure.settlements[0].outcome,'UNKNOWN_OUTCOME');
});
test('failed durable settlement cannot publish successful terminal; successful terminal does not wait for retained audit',async()=>{
 const unresolved=fixture({finish:false,fetcher:()=>rawStream(wire(terminal))});
 const bad=await (await unresolved.route()).text();assert.match(bad,/UNKNOWN_OUTCOME/);assert.ok(!bad.includes('data: [DONE]'));assert.equal(unresolved.settlements.length,1);
 let release;const auditBlocked=new Promise(r=>release=r),retained=[];
 const f=fixture({web:true,fetcher:()=>rawStream(wire(terminal)),audit:async()=>auditBlocked,waitUntil:p=>retained.push(p)});
 try{
  const body=await Promise.race([(await f.route()).text(),new Promise((_,reject)=>setTimeout(()=>reject(Error('terminal blocked by audit')),500))]);
  assert.match(body,/data: \[DONE\]/);assert.equal(f.settlements[0].outcome,'COMPLETE');assert.ok(retained.length>=2);
 }finally{release();await Promise.all(retained);}
});
