import test from 'node:test';
import assert from 'node:assert/strict';
import {createDb02ChatRepository} from '../src/plugins/chat-repository.mjs';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {PROFILE_VERSION,profileSnapshot} from '../../modules/core/ai-profile.mjs';
import {boundControlAdapter} from '../src/plugins/database/control-budget.mjs';
const uuid=()=>crypto.randomUUID();
const fixture=()=>{
 let row=null, submissions=0, claims=0, marks=0, finishes=0;
 const store={
  async submitTask(a){submissions++;if(row)throw Object.assign(Error('duplicate'),{code:'23505'});row={...a,roomId:a.roomId,runtimeId:'inline-worker',state:'QUEUED',rounds:0,checkpointVersion:'0',submissionState:'NOT_SUBMITTED',expiresAt:new Date(Date.now()+3600000).toISOString()};return {...row,duplicate:false}},
  async claimTask(a){claims++;row={...row,state:'RUNNING',leaseOwner:a.ownerId,leaseEpoch:'1',leaseUntil:new Date(Date.now()+900000).toISOString()};return {claimed:true,leaseEpoch:'1',task:{...row}}},
  async readTask(a){return a.actorId===row?.actorId&&a.taskId===row?.taskId?structuredClone(row):null},
  async beginRound(a){assert.equal(a.ownerId,row.leaseOwner);if(a.round<=row.rounds)throw Object.assign(Error('duplicate'),{code:'23505'});assert.equal(a.round,row.rounds+1);row.rounds=a.round;return {decision:'OK'}},
  async markSubmitted(a){assert.equal(a.ownerId,row.leaseOwner);assert.equal(a.round,row.rounds);marks++;row.submissionState='SUBMITTED';return {ok:true}},
  async checkpointTask(a){assert.equal(row.submissionState,'SUBMITTED');assert.equal(a.expectedVersion,row.checkpointVersion);row.continuationDigest=a.continuationDigest;row.checkpointVersion=String(Number(row.checkpointVersion)+1);return {...row}},
  async finishRound(a){finishes++;assert.equal(a.ownerId,row.leaseOwner);row.submissionState='NOT_SUBMITTED';row.state=a.outcome==='READY'?'RUNNING':a.outcome==='COMPLETE'?'COMPLETED':a.outcome;return {settled:true}},
  async recordProviderMetric(){return null},async readUsage(){return {usedTokens:0}}
 };
 return {makeRepo:()=>createDb02ChatRepository({},()=>({chatAiStore:()=>store})),state:()=>structuredClone(row),counts:()=>({submissions,claims,marks,finishes})};
};
test('browser tool continuation across separate Worker repositories preserves durable fence and digest',async()=>{
 const f=fixture(),actor={id:uuid(),kind:'visitor'},roomId=uuid(),taskId=uuid();
 const origin='https://cluster.test';let fetches=0,output='';
 const sse=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
 const fetcher=async(url,options)=>{
  assert.equal(f.state().submissionState,'SUBMITTED');
  const p=JSON.parse(options.body);const usage={input_tokens:10,output_tokens:3,total_tokens:13};
  if(fetches++===0)return sse([{type:'response.completed',response:{status:'completed',model:'gpt-6.2-sol',usage,output:[{type:'function_call',id:'fc_fixture',call_id:'c1',name:'wps',arguments:JSON.stringify({command:'wps direct system status'})}]}}]);
  assert.equal(p.input.at(-1).type,'function_call_output');return sse([{type:'response.output_text.delta',delta:'Done'},{type:'response.completed',response:{status:'completed',model:'gpt-6.2-sol',usage,output:[]}}]);
 };
 const linker=createChatLinker({request:body=>chatRoute(new Request(origin+'/api/v1/chat',{method:'POST',headers:{Origin:origin,Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,taskId,roomId,profileLevel:'L3',profileVersion:PROFILE_VERSION,round:(body.contexts?.length||0)+1,...body})}),{}, {session:async()=>actor},{chatRepository:f.makeRepo(),fetcher}),tool:async()=>({status:'SUCCESS'})});
 await linker.run({messages:[{role:'user',text:'status'}],config:{model:'sol',modelId:'gpt-6.2-sol',key:'fixture'},signal:new AbortController().signal,runId:'run',emit:e=>{if(e.type==='delta')output+=e.text},publish:()=>{},getOutput:()=>output});
 assert.equal(output,'Done');assert.equal(fetches,2);assert.deepEqual(f.counts(),{submissions:1,claims:1,marks:2,finishes:2});assert.equal(f.state().state,'COMPLETED');
});
test('reject forged prior, room, profile and skipped round without submitting or starting a model',async()=>{
 const f=fixture(),actor=uuid(),task=uuid(),room=uuid(),snapshot=profileSnapshot({taskId:task,actorId:actor,roomId:room,modelId:'test',profileLevel:'L3'});
 const args={actor,task,room,request:uuid(),round:1,snapshot,prior:'a'.repeat(64)};
 const first=f.makeRepo();assert.equal((await first.beginChatRound(args)).decision,'OK');await first.markInlineRoundSubmitted(args);
 const next='b'.repeat(64);await first.finishChatRound({...args,outcome:'READY',next,actual:0});
 const valid={...args,round:2,request:uuid(),prior:next};
 for(const [bad,expected] of [[{prior:'c'.repeat(64)},'INVALID_CONTEXT'],[{round:3},'INVALID_CONTEXT'],[{room:uuid()},'CHAT_TASK_NOT_FOUND'],[{snapshot:{...snapshot,profileLevel:'L7'}},'CHAT_TASK_NOT_FOUND']]){
  assert.equal((await f.makeRepo().beginChatRound({...valid,...bad})).decision,expected);
 }
 assert.deepEqual(f.counts(),{submissions:1,claims:1,marks:1,finishes:1});
 const second=f.makeRepo();assert.equal((await second.beginChatRound(valid)).decision,'OK');
 assert.equal((await f.makeRepo().beginChatRound({...valid,request:uuid()})).decision,'DUPLICATE_REQUEST');
});
test('confirmed SQL unique violation releases permit as failed, not unknown',async()=>{
 let outcome;
 const wrapped=boundControlAdapter({rpc:async()=>{throw Object.assign(Error('duplicate'),{code:'23505'})}},{coordinator:{ready:true,poolId:'db02.state',acquirePermit:async()=>({granted:true,permitId:uuid(),token:'1',leaseUntil:new Date(Date.now()+5000).toISOString()}),releasePermit:async a=>{outcome=a.outcome;return {status:'RELEASED'}}},policy:{operationBudgetMs:5000,permitTtlMs:5000,cleanupReserveMs:500,maxConcurrency:3},operations:{rpc:{name:'chat.submit',tenant:false}}});
 await assert.rejects(wrapped.rpc([]),{code:'23505'});assert.equal(outcome,'failed');
});
