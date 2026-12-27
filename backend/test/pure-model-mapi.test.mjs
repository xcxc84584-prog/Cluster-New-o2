import test from 'node:test';
import assert from 'node:assert/strict';
import {createApiRegistry,registerChatAiExtensionApis} from '../../modules/extensions/api-registry.mjs';
import {createExtensionAiService} from '../../modules/chat/extension-ai-service.mjs';
import {chatRoute} from '../src/plugins/chat-api.mjs';

const actor={id:crypto.randomUUID(),kind:'member'};
const endpoint='https://cluster.test/api/v1/chat';
const cookie='__Host-cluster-o2='+'A'.repeat(43);
const key='sk-fixture-one-shot-secret';
const api='ai.model.request';
const input={
 providerId:'openai',modelId:'gpt-fixture-exact',apiKey:key,maxOutputTokens:128,
 messages:[{role:'user',content:'你好こんにちは🌠'}],
};
const result={status:'completed',model:'gpt-fixture-exact-2026-12-27',
 output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'文字🌌'}]}],
 usage:{input_tokens:7,output_tokens:3,total_tokens:10},
};
function makeFixture({provider=()=>Response.json(result),allow=true}={}){
 const calls=[],events=[];
 let consent=0,mode={enabled:true,revision:0};
 const ctx={actorId:actor.id,moduleId:'fixture',version:'1.0.0',moduleInstallation:'fixture-install',
  sessionId:'fixture-session',grantedApis:[api],permissionRevision:1};
 const db={session:async()=>actor,recordSystemEvent:async e=>{events.push(e);}};
 const request=(body,signal)=>chatRoute(new Request(endpoint,{method:'POST',headers:{Origin:'https://cluster.test',Cookie:cookie,'Content-Type':'application/json'},
  body:JSON.stringify({actorId:actor.id,...body}),signal}),{
   OPENAI_API_KEY:'must-not-be-used',OPENAI_MODEL:'must-not-be-used',CHAT_AI_GATEWAY_URL:'https://gateway.ai.cloudflare.com/v1/fixture/gateway',
  },db,{chatRepository:new Proxy({}, {get(){throw Error('unexpected Chat repository');}}),
      fetcher:async(url,options)=>{calls.push({url,options});return provider(options);}});
 const service=createExtensionAiService({actorId:actor.id,request});
 const registry=createApiRegistry({actorId:actor.id,getPermissionMode:async()=>mode,
  authorize:async()=>{consent++;return allow;},audit:e=>events.push(e)});
 registerChatAiExtensionApis(registry,{aiService:service});
 return {ctx,registry,service,request,calls,events,get consent(){return consent;},
  revoke(){mode={enabled:false,revision:1};}};
}

test('registered mAPI uses exact caller model and key through authenticated host + backend, no Chat context or tool gateway',async()=>{
 const f=makeFixture();
 await f.registry.setApiPolicy(api,"02");
 const output=await f.registry.dispatch(api,input,f.ctx);
 assert.equal(f.consent,1);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].url,'https://api.openai.com/v1/responses');
 assert.equal(f.calls[0].options.headers.Authorization,'Bearer '+key);
 assert.equal(f.calls[0].options.redirect,'manual');
 assert.deepEqual(JSON.parse(f.calls[0].options.body),{
   model:input.modelId,input:input.messages,max_output_tokens:128,store:false,stream:false,
 });
 assert.equal(output.modelId,input.modelId);
 assert.equal(output.responseModelId,result.model);
 assert.equal(output.text,'文字🌌');
 assert.equal(output.usage.total_tokens,10);
 assert.equal(output.usage.cached_tokens,null);
 assert.equal(output.usage.exact,true);
 assert(!JSON.stringify(f.events).includes(key));
 assert(!JSON.stringify(f.events).includes(input.messages[0].content));
});

test('module grant and explicit consent remain required in full permission mode',async()=>{
 const f=makeFixture({allow:false});
 await f.registry.setApiPolicy(api,"02");
 await assert.rejects(f.registry.dispatch(api,input,{...f.ctx,grantedApis:[]}),{code:'MODULE_PERMISSION_NOT_GRANTED'});
 await assert.rejects(f.registry.dispatch(api,input,f.ctx),{code:'PERMISSION_DENIED'});
 assert.equal(f.calls.length,0);assert.equal(f.consent,1);
 const noConsent=makeFixture();
 await assert.rejects(noConsent.service.requestModel(input,{...noConsent.ctx,actorId:'other'}),{code:'PERMISSION_DENIED'});
 assert.equal(noConsent.calls.length,0);
});

test('unsupported provider/URL/Agent parameters and missing key reject before any upstream request',async()=>{
 const f=makeFixture();
 await f.registry.setApiPolicy(api,"02");
 for(const wrong of [
  {...input,providerId:'custom'}, {...input,baseUrl:'https://user.test'}, {...input,tools:[{type:'web_search'}]},
  {...input,roomId:crypto.randomUUID()}, {...input,modelId:'web'}, {...input,messages:[{role:'tool',content:'hello'}]},
  {...input,apiKey:''}, {...input,maxOutputTokens:999999},
 ]){
  const response=await f.request({op:'model.request',...wrong});
  assert.equal(response.status,400);
 }
 assert.equal(f.calls.length,0);
});

test('redirect and failed upstream are never followed or retried, diagnostics omit raw provider response',async()=>{
 let status=302;
 const f=makeFixture({provider:()=>new Response(key,{status,headers:{Location:'https://evil.test'}})});
 const first=await f.request({op:'model.request',...input});
 assert.equal((await first.json()).error.code,'MODEL_REDIRECT_BLOCKED');
 status=401;
 const second=await f.request({op:'model.request',...input});
 const text=await second.text();
 assert(text.includes('API_KEY_INVALID'));assert(!text.includes(key));
 assert.equal(f.calls.length,2);
 assert(!JSON.stringify(f.events).includes(key));
 await f.registry.setApiPolicy(api,"02");
 const ctx={...f.ctx,operationId:'test-unknown'};
 await assert.rejects(f.registry.dispatch(api,input,ctx),{code:'API_KEY_INVALID'});
 await assert.rejects(f.registry.dispatch(api,input,ctx),{code:'MODEL_DUPLICATE_REQUEST'});
 assert.equal(f.calls.length,3);
});

test('split UTF-8 response and real incomplete status; usage unavailable stays unknown',async()=>{
 const bytes=new TextEncoder().encode(JSON.stringify({...result,status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:null}));
 const f=makeFixture({provider:()=>new Response(new ReadableStream({
  start(c){for(const b of bytes)c.enqueue(new Uint8Array([b]));c.close();}
 }))});
 const output=(await (await f.request({op:'model.request',...input})).json()).output;
 assert.equal(output.text,'文字🌌');assert.equal(output.status,'incomplete');
 assert.equal(output.finishReason,'max_output_tokens');assert.equal(output.usage.total_tokens,null);assert.equal(output.usage.exact,false);
});

test('unexpected tools and oversized response never become successful model result',async()=>{
 let tool=true;
 const f=makeFixture({provider:()=>Response.json(tool?{...result,output:[{type:'function_call',name:'wps'}]}:
  {...result,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'x'.repeat(300000)}]}]})});
 let response=await f.request({op:'model.request',...input});
 assert.equal((await response.json()).error.code,'MODEL_UNEXPECTED_OUTPUT');
 tool=false;response=await f.request({op:'model.request',...input});
 assert.equal((await response.json()).error.code,'MODEL_RESPONSE_LIMIT');
});

test('aborting after provider submission passes AbortSignal to upstream; no automatic resubmission',async()=>{
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const f=makeFixture({provider:({signal})=>new Promise((resolve,reject)=>{
  entered();
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 })});
 const controller=new AbortController();
 const pending=f.request({op:'model.request',...input},controller.signal);
 await started;
 controller.abort();
 const response=await pending;
 assert.equal(response.status,499);
 assert.deepEqual((await response.json()).error,{
  code:'MODEL_CANCELLED',diagnostic:{retryable:false,submissionState:'UNKNOWN_OUTCOME'},
 });
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].options.signal.aborted,true);
});

test('provider exception code and body are not exposed; unknown outcome cannot auto-retry',async()=>{
 const f=makeFixture({provider:()=>{throw Object.assign(Error(key),{code:key,status:418});}});
 const response=await f.request({op:'model.request',...input});
 const body=await response.json();
 assert.deepEqual(body.error,{code:'MODEL_REQUEST_FAILED',diagnostic:{retryable:false,submissionState:'UNKNOWN_OUTCOME'}});
 assert(!JSON.stringify(f.events).includes(key));
 assert.equal(f.calls.length,1);
});

test('revocation while consent dialog open prevents provider dispatch',async()=>{
 const f=makeFixture();
 const registry=createApiRegistry({actorId:actor.id,authorizer:async()=>({permissionRevision:1,moduleInstallation:'fixture-install'}),
  getPermissionMode:async()=>({enabled:false,revision:0}),authorize:async()=>{
   await registry.setApiPolicy(api,'00');
   return true;
 }});
 registerChatAiExtensionApis(registry,{aiService:f.service});
 await registry.setApiPolicy(api,'02');
 await assert.rejects(registry.dispatch(api,input,f.ctx),{code:'PERMISSION_DENIED'});
 assert.equal(f.calls.length,0);
});

test('provider timeout aborts paid request without a retry',async t=>{
 const {PURE_MODEL_POLICY}=await import('../../modules/chat/pure-model-contract.mjs');
 t.mock.timers.enable({apis:['setTimeout']});
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const f=makeFixture({provider:({signal})=>new Promise((resolve,reject)=>{
  entered();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 })});
 const pending=f.request({op:'model.request',...input});
 await started;
 t.mock.timers.tick(PURE_MODEL_POLICY.timeoutMs);
 const response=await pending;
 assert.equal(response.status,504);
 assert.deepEqual((await response.json()).error,{
  code:'MODEL_TIMEOUT',diagnostic:{retryable:false,submissionState:'UNKNOWN_OUTCOME'},
 });
 assert.equal(f.calls.length,1);
});
