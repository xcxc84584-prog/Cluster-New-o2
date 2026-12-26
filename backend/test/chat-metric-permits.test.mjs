import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {boundControlAdapter} from '../src/plugins/database/control-budget.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';

const actor={id:crypto.randomUUID(),kind:'visitor'};
const origin='https://cluster.test';
const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const make=(body)=>new Request(origin+'/api/v1/chat',{method:'POST',headers:{Origin:origin,Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...body})});
const fixture=()=>{
 const started=deferred(),release=deferred();
 const held=[],observations=[],outcomes=[];
 const coordinator={
  ready:true,poolId:'db02.state',
  async acquirePermit(args){
   assert.equal(args.operationName,'chat.metrics.record');
   return {granted:true,permitId:crypto.randomUUID(),token:'fixture',leaseUntil:new Date(Date.now()+15000).toISOString()};
  },
  async releasePermit(args){outcomes.push(args.outcome);started.resolve();await release.promise;return {status:'RELEASED'};}
 };
 const adapter=boundControlAdapter({recordProviderMetric:async args=>{observations.push(args);return {ok:true};}},{coordinator,policy:{operationBudgetMs:15000,permitTtlMs:15000,cleanupReserveMs:500,maxConcurrency:3},operations:{recordProviderMetric:{name:'chat.metrics.record',tenant:false}}});
 return {started,release,held,observations,outcomes,repo:{...adapter,chatUsage:async()=>3,beginChatRound:async args=>({decision:'OK',snapshot:args.snapshot,remainingMs:args.snapshot.effectiveLimits.taskMs}),finishChatRound:async()=>true},options:{waitUntil:promise=>held.push(promise)}};
};
const db={session:async()=>actor};

test('model verify retains and awaits DB02 metric permit release before returning quota',async()=>{
 const f=fixture();let settled=false;
 const result=chatRoute(make({op:'verify',model:'web'}),env,db,{...f.options,chatRepository:f.repo,fetcher:async()=>Response.json({id:'fixture-model'})}).then(r=>{settled=true;return r;});
 try{
  await Promise.race([f.started.promise,result.then(()=>assert.fail('returned before permit release'))]);
  assert.equal(settled,false);assert.equal(f.held.length,1);assert.equal(f.observations[0].serviceId,'openai.verify');
 }finally{f.release.resolve();}
 const r=await result;await Promise.all(f.held);
 assert.equal(r.status,200);assert.equal((await r.json()).output.quota.used,3);assert.deepEqual(f.outcomes,['ok']);
});

test('stream awaits DB02 permit cleanup before terminal event and retains it under waitUntil',async()=>{
 const f=fixture();let settled=false;
 const body={op:'stream',model:'web',requestId:crypto.randomUUID(),roomId:crypto.randomUUID(),taskId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'test'}],tools:false};
 const response=await chatRoute(make(body),env,db,{...f.options,chatRepository:f.repo,fetcher:async url=>url.endsWith('/input_tokens')?Response.json({input_tokens:7}):new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:9,input_tokens:7,output_tokens:2}}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}})});
 assert.equal(response.status,200);
 const result=response.text().then(v=>{settled=true;return v;});
 try{
  await Promise.race([f.started.promise,result.then(()=>assert.fail('stream closed before permit release'))]);
  assert.equal(settled,false);assert.equal(f.held.length,1);assert.equal(f.observations[0].serviceId,'openai.responses');
 }finally{f.release.resolve();}
 assert.match(await result,/\[DONE\]/);await Promise.all(f.held);assert.deepEqual(f.outcomes,['ok']);
});

test('failed metric submission does not change successful model verification',async()=>{
 const held=[];
 const r=await chatRoute(make({op:'verify',model:'web'}),env,db,{chatRepository:{chatUsage:async()=>0,recordProviderMetric(){throw Error('POOL_EXHAUSTED');}},waitUntil:p=>held.push(p),fetcher:async()=>Response.json({id:'fixture-model'})});
 assert.equal(r.status,200);assert.equal(held.length,1);await Promise.all(held);
});
