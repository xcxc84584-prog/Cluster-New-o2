import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {createChatPlugins,createWorkerImagineProvider} from '../../modules/chat/plugin-host.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {preflightModelServerImage,createRemoteImagineProvider} from '../../modules/imagine/adapter.mjs';
import {confirmedToolFailure} from '../../modules/chat/wps-linker.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';

const actor={id:crypto.randomUUID(),kind:'member'};
const KEY='fixture-byok-secret';
const roomId=crypto.randomUUID();
const config={model:'luna',modelId:'gpt-6-luna',key:KEY,profileLevel:'L3'};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=';
const command='imagine generate --prompt "嘗試生成一張星空圖片"';
const env={OPENAI_API_KEY:'fixture-shared-server-key'};
const db={session:async()=>actor,recordSystemEvent:async()=>{}};
const base=()=>({op:'image_generate',actorId:actor.id,...config,provider:'openai',prompt:'嘗試生成一張星空圖片',
 imageModel:'gpt-image-2.6-flare',count:1,profileVersion:PROFILE_VERSION,roomId,taskId:crypto.randomUUID(),callId:'call-'+crypto.randomUUID(),
 requestId:'op_'+crypto.randomUUID().replaceAll('-','')});
const invoke=(body,fetcher,signal)=>chatRoute(new Request('https://cluster.test/api/v1/chat',{
 method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
 body:JSON.stringify(body),signal}),env,db,{fetcher});

test('ModelServer preflight is static, fail-closed for missing key, unsupported model/provider/parameters, and shared Web pool',()=>{
 const input={agentMode:'luna',key:KEY,prompt:'sky'};
 assert.equal(preflightModelServerImage(input).model,'gpt-image-2.6-flare');
 assert.equal(preflightModelServerImage(input).key_status,'PRESENT_UNVERIFIED');
 assert.throws(()=>preflightModelServerImage({...input,key:null}),{code:'IMAGINE_PROVIDER_NOT_CONFIGURED'});
 assert.throws(()=>preflightModelServerImage({...input,agentMode:'web'}),{code:'IMAGINE_BUDGET_EXCEEDED'});
 assert.throws(()=>preflightModelServerImage({...input,provider:'other'}),{code:'IMAGINE_PROVIDER_UNAVAILABLE'});
 assert.throws(()=>preflightModelServerImage({...input,model:'gpt-6-luna'}),{code:'IMAGINE_MODEL_UNSUPPORTED'});
 assert.throws(()=>preflightModelServerImage({...input,model:'gpt-image-1'}),{code:'IMAGINE_MODEL_UNSUPPORTED'});
 for(const args of [{seed:1},{size:'7x9'},{quality:'huge'},{format:'svg'},{count:0}])
  assert.throws(()=>preflightModelServerImage({...input,...args}),{code:'IMAGINE_INVALID_ARGUMENTS'});
});

test('actual Chat Linker → permission Gateway → Worker image route → provider request → Chat attachment',async()=>{
 let fetches=0,rounds=0,authorizations=0;const published=[],audit=[];
 const provider=createWorkerImagineProvider({getModelConfig:()=>config,request:(body,signal)=>invoke({...body,actorId:actor.id},async(url,init)=>{
  fetches++;
  assert.equal(url,'https://api.openai.com/v1/images/generations');
  assert.equal(init.redirect,'manual');
  assert.equal(init.headers.Authorization,'Bearer '+KEY);
  assert.deepEqual(JSON.parse(init.body),{model:'gpt-image-2.6-flare',prompt:'嘗試生成一張星空圖片',size:'1024x1024',output_format:'png',n:1,quality:'auto'});
  return Response.json({data:[{b64_json:png}],usage:{total_tokens:123}});
 },signal)});
 const host=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:provider},authorize:ctx=>{
  authorizations++;assert.equal(ctx.actorId,actor.id);assert.equal(ctx.roomId,roomId);assert.equal(ctx.rwxd,'W');return ()=>true;
 },publishBatch:async(_target,files,guard)=>{guard();published.push(...files)},audit:e=>{audit.push(e);return true;}});
 const taskId=crypto.randomUUID();
 const reply=delta=>new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
 const linker=createChatLinker({tool:()=>assert.fail('wrong tool'),audit:e=>{audit.push(e);return true;},request:async body=>{
  if(rounds++){
   const result=JSON.parse(body.messages.at(-1).content);
   assert.equal(result.status,'SUCCESS');assert.equal(result.usage.tokens,123);
   assert.equal(result.usage.provider,'openai');
   assert.equal(result.usage.model,'gpt-image-2.6-flare');assert.ok(!JSON.stringify(result).includes(png));return reply({content:'完成'});
  }
  return reply({tool_calls:[{index:0,id:'call-sky',type:'function',function:{name:'imagine_cli',arguments:JSON.stringify({command,payload:null})}}]});
 }});
 await linker.run({config,messages:[{role:'user',text:'嘗試生成一張星空圖片'}],runId:taskId,signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>'',plugin:opts=>host.run(opts,{id:'message'})});
 assert.equal(fetches,1);assert.equal(authorizations,1);assert.equal(published.length,1);
 assert.equal(published[0].data,'data:image/png;base64,'+png);
 assert.ok(!JSON.stringify(audit).includes(KEY));
 const stats=audit.find(e=>e.task_id==='chain'&&e.status==='SUCCESS').attributes.resource_usage;
 assert.equal(stats.imagineReportedTokens,123);assert.equal(stats.imagineConfirmedProviderCalls,1);assert.equal(stats.imaginePreflightSamples,1);
});

test('worker rejects forged actor, malformed API key, shared key budget and unsupported models before paid request; no credential fields leak',async()=>{
 for(const [change,code] of [
  [{actorId:crypto.randomUUID()},'CHAT_ACTOR_MISMATCH'],[{key:'bad\r\nkey'},'IMAGINE_PROVIDER_NOT_CONFIGURED'],
  [{model:'web',key:undefined},'IMAGINE_BUDGET_EXCEEDED'],[{imageModel:'gpt-6-luna'},'IMAGINE_MODEL_UNSUPPORTED'],
  [{endpoint:'https://evil.test'},'IMAGINE_INVALID_ARGUMENTS'],
 ]){
  const response=await invoke({...base(),...change},()=>assert.fail('must not fetch'));
  assert.equal((await response.json()).error.code,code);
 }
});

test('provider error classification, invalid image, and replay prevention',async()=>{
 let calls=0;
 for(const [status,data,code] of [
  [401,{error:{message:KEY}},'IMAGINE_AUTH_FAILED'],
  [429,{error:{code:'insufficient_quota',message:KEY}},'IMAGINE_QUOTA_EXCEEDED'],
  [500,{error:{message:KEY}},'IMAGINE_PROVIDER_UNAVAILABLE'],
  [200,{data:[{b64_json:'AAAA'}]},'IMAGINE_INVALID_RESPONSE'],
 ]){
  const b=base(),fetcher=async()=>{calls++;return Response.json(data,{status})};
  const res=await invoke(b,fetcher);
  const out=await res.json();
  assert.equal(out.error.code,code);assert.equal(out.error.diagnostic.retryable,false);
  assert.ok(!JSON.stringify(out).includes(KEY));
  assert.equal((await (await invoke(b,fetcher)).json()).error.code,'IMAGINE_DUPLICATE_REQUEST');
 }
 assert.equal(calls,4);
});

test('actual image route performs one session lookup, one audit write, one provider request and zero text quota writes',async()=>{
 let sessions=0,writes=0,requests=0;let upstreamBytes=0,requestBytes=0,responseBytes=0;const logs=[];
 const body=base(),encoded=JSON.stringify(body);requestBytes=new TextEncoder().encode(encoded).length;
 const res=await chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:encoded}),env,{
  session:async()=>{sessions++;return actor;},recordSystemEvent:async e=>{writes++;logs.push(e);},
  chatUsage:()=>assert.fail('shared quota must not be used'),beginChatRound:()=>assert.fail('no text quota mutation')
 },{fetcher:async(_url,init)=>{requests++;upstreamBytes=new TextEncoder().encode(init.body).length;return Response.json({data:[{b64_json:png}]})}});
 assert.equal(res.status,200);
 const response=await res.text();responseBytes=new TextEncoder().encode(response).length;
 assert.equal(sessions,1);assert.equal(writes,1);assert.equal(requests,1);
 assert.ok(!JSON.stringify(logs).includes(KEY));assert.ok(!response.includes(KEY));
 console.log('Imagine route measurement:',JSON.stringify({sessions,writes,requests,requestBytes,upstreamBytes,responseBytes}));
});

test('timeout covers provider body and cancellation does not produce a result or automatic retry',async()=>{
 const provider=createRemoteImagineProvider({endpoint:'https://api.openai.com/v1',apiKey:KEY,model:'gpt-image-2.6-flare',protocol:'openai_images',timeoutMs:15,
  fetcher:(_url,init)=>new Promise((_res,rej)=>init.signal.addEventListener('abort',()=>rej(new Error(KEY)),{once:true}))});
 await assert.rejects(provider.generate({prompt:'sky'}),{code:'IMAGINE_PROVIDER_TIMEOUT'});
 assert.equal(confirmedToolFailure({status:'ERROR',error:{code:'IMAGINE_PROVIDER_TIMEOUT',retryable:false}}),true);
 const delayedBody=createRemoteImagineProvider({endpoint:'https://api.openai.com/v1',apiKey:KEY,model:'gpt-image-2.6-flare',protocol:'openai_images',timeoutMs:15,
  fetcher:async(_url,init)=>new Response(new ReadableStream({start(c){init.signal.addEventListener('abort',()=>c.error(Error(KEY)),{once:true});}}))});
 await assert.rejects(delayedBody.generate({prompt:'sky'}),{code:'IMAGINE_PROVIDER_TIMEOUT'});
 const ctrl=new AbortController();ctrl.abort();
 await assert.rejects(provider.generate({prompt:'sky',signal:ctrl.signal}),{code:'PLUGIN_CANCELLED'});
});

test('authorization denial never calls provider; publish failure drops only newly staged references',async()=>{
 let called=0;
 const fake={generate:async()=>{called++;return {images:[{bytes:Uint8Array.from(atob(png),c=>c.charCodeAt(0))}]}}};
 const denied=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:fake},authorize:async()=>false});
 const deniedResult=await denied.run({command,source:'chat',taskId:'denied',callId:'denied'});
 assert.equal(deniedResult.status,'ERROR');assert.equal(called,0);
 const host=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:fake},authorize:async()=>true,publishBatch:async()=>{throw Error('disk')}});
 const old=host.refStore.put({bytes:Uint8Array.from(atob(png),c=>c.charCodeAt(0)),taskId:'same-task'});
 await assert.rejects(host.run({command,source:'chat',taskId:'same-task',callId:'new'},{id:'msg'}),{code:'IMAGINE_PUBLISH_FAILED'});
 assert.ok(host.refStore.get(old.ref_id));assert.equal(host.refStore.size(),1);
});


test('missing provider key suppresses distinct generation prompts in the same task',async()=>{
 let invoked=0,round=0;const outcomes=[];
 const provider=createWorkerImagineProvider({getModelConfig:()=>({model:'luna'}),request:()=>assert.fail('must not send without key')});
 const host=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:provider},authorize:()=>{invoked++;return true}});
 const linker=createChatLinker({tool:()=>assert.fail(),request:async body=>{
  if(round){const r=JSON.parse(body.messages.at(-1).content);outcomes.push(r);assert.equal(r.error.code,'IMAGINE_PROVIDER_NOT_CONFIGURED');}
  const r=round++,delta=r<2?{tool_calls:[{index:0,id:'distinct-'+r,function:{name:r?'wps':'imagine_cli',arguments:JSON.stringify({command:'imagine generate --prompt "test '+r+'"',...(r?{}:{payload:null})})}}]}:{content:'provider unavailable'};
  return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:r<2?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
 }});
 await linker.run({config,messages:[{role:'user',text:'sky'}],runId:crypto.randomUUID(),signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>'',plugin:opts=>host.run(opts)});
 assert.equal(invoked,1);assert.equal(outcomes[1].retry_suppressed,true);
});

test('a task with confirmed missing image credentials does not fetch a previously listed command catalog again',async()=>{
 let lists=0,round=0;const results=[];
 const cmds=['wps direct command list','imagine generate --prompt "sky"','wps direct command list'];
 const host=createChatPlugins({actorId:actor.id,roomId,providers:{imagine:createWorkerImagineProvider({getModelConfig:()=>({model:'luna'}),request:()=>assert.fail('must not submit')})},authorize:()=>true});
 const linker=createChatLinker({tool:async()=>{lists++;return {status:'SUCCESS',result:{entries:['imagine generate']}}},request:async body=>{
  if(round)results.push(JSON.parse(body.messages.at(-1).content));
  const r=round++,delta=r<cmds.length?{tool_calls:[{index:0,id:'catalog-'+r,function:{name:'wps',arguments:JSON.stringify({command:cmds[r]})}}]}:{content:'provider unavailable'};
  return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:r<cmds.length?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
 }});
 let last;
 await linker.run({config,messages:[{role:'user',text:'sky'}],runId:crypto.randomUUID(),signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>'',plugin:opts=>host.run(opts),checkpoint:async x=>{last=x}});
 assert.equal(lists,1);assert.equal(results[2].error,'COMMAND_CATALOG_ALREADY_SEEN');assert.equal(last.meter.suppressedCatalogReads,1);
});
