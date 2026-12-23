#!/usr/bin/env node
// Local end-to-end stability benchmark for Chat API -> Linker -> Token Count -> SSE -> Tool Router (PR-14).
//
// IMPORTANT:
// - Measures local Node.js Worker route + Linker processing ONLY using deterministic mock upstream responses.
// - Does NOT measure real OpenAI/provider latency, Cloudflare Worker CPU/subrequests, or Neon SQL compute.
//   External infrastructure metrics are explicitly marked UNMEASURED_EXTERNAL.

import {performance} from 'node:perf_hooks';
import {chatRoute} from '../backend/src/plugins/chat-api.mjs';
import {PROFILE_VERSION,profileSnapshot} from '../modules/core/ai-profile.mjs';
import {createChatLinker} from '../modules/chat/linker.mjs';

const actor={id:crypto.randomUUID(),kind:'visitor'};
const env={O2_CHAT_WEB_MODEL:'bench-model',O2_CHAT_WEB_KEY:'bench-key'};
const roomId=crypto.randomUUID();
const sseBody=events=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});

function percentile(sorted,p){
 if(!sorted.length)return 0;
 const idx=Math.min(sorted.length-1,Math.max(0,Math.ceil((p/100)*sorted.length)-1));
 return sorted[idx];
}

function makeReq(body){
 return new Request('https://cluster.test/api/v1/chat',{
  method:'POST',
  headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
  body:JSON.stringify({actorId:actor.id,roomId,profileLevel:'L3',profileVersion:PROFILE_VERSION,...body}),
 });
}

async function runSingleTask({withTools=false}={}){
 let upstreamCalls=0,countCalls=0,admits=0,finishes=0,settledActual=0;
 const db={
  session:async()=>actor,
  chatUsage:async()=>0,
  beginChatRound:async x=>{admits++;return {decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs};},
  finishChatRound:async x=>{finishes++;if(x.actual!=null)settledActual+=x.actual;return true;},
 };
 const fetcher=async url=>{
  upstreamCalls++;
  if(url.endsWith('/responses/input_tokens')){
   countCalls++;
   return Response.json({input_tokens:6});
  }
  return sseBody([
   {type:'response.output_text.delta',delta:'Hello!'},
   {type:'response.completed',response:{status:'completed',model:'bench-model',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Hello!'}]}],usage:{input_tokens:6,output_tokens:2,total_tokens:8}}},
  ]);
 };
 const runId=crypto.randomUUID();
 const snapshot=profileSnapshot({taskId:runId,actorId:actor.id,roomId,modelId:'bench-model',modelMode:'web',profileLevel:'L3'});
 const linker=createChatLinker({
  request:body=>chatRoute(makeReq({...body,taskId:runId}),env,db,{fetcher}),
  tool:async()=>({status:'SUCCESS'}),
 });
 const t0=performance.now();
 await linker.run({
  messages:[{role:'user',text:'Hi'}],
  config:{model:'web',profileLevel:'L3'},
  snapshot,
  signal:new AbortController().signal,
  runId,
  plugin:withTools?async()=>({status:'SUCCESS'}):null,
  emit:()=>{},
  publish:async()=>{},
  getOutput:()=>'',
 });
 const elapsedMs=performance.now()-t0;
 return {elapsedMs,upstreamCalls,countCalls,admits,finishes,settledActual};
}

async function benchBatch(name,iterations,fn){
 // Warmup
 for(let i=0;i<5;i++)await fn();
 const samples=new Float64Array(iterations);
 let upstream=0,counts=0,admits=0,finishes=0,settledTokens=0,consistent=0;
 const start=performance.now();
 for(let i=0;i<iterations;i++){
  const res=await fn();
  samples[i]=res.elapsedMs;
  upstream+=res.upstreamCalls;
  counts+=res.countCalls;
  admits+=res.admits;
  finishes+=res.finishes;
  settledTokens+=res.settledActual;
  if(res.admits===res.finishes&&res.settledActual===8)consistent++;
 }
 const wallMs=performance.now()-start;
 const sorted=[...samples].sort((a,b)=>a-b);
 return {
  scenario:name,
  iterations,
  wall_ms:Number(wallMs.toFixed(2)),
  internal_tps:Number(((iterations/wallMs)*1000).toFixed(1)),
  p50_ms:Number(percentile(sorted,50).toFixed(3)),
  p95_ms:Number(percentile(sorted,95).toFixed(3)),
  p99_ms:Number(percentile(sorted,99).toFixed(3)),
  avg_upstream_calls_per_task:Number((upstream/iterations).toFixed(2)),
  avg_token_count_calls_per_task:Number((counts/iterations).toFixed(2)),
  avg_db_round_ops_per_task:Number(((admits+finishes)/iterations).toFixed(2)),
  settlement_consistency:`${consistent}/${iterations}`,
  total_settled_tokens:settledTokens,
 };
}

async function benchStableRps(concurrencyLevels,tasksPerLevel=60){
 const rows=[];
 for(const c of concurrencyLevels){
  let done=0;
  const times=[];
  const start=performance.now();
  const worker=async()=>{
   while(done<tasksPerLevel){
    const idx=done++;
    if(idx>=tasksPerLevel)break;
    const r=await runSingleTask({withTools:true});
    times.push(r.elapsedMs);
   }
  };
  await Promise.all(Array.from({length:c},worker));
  const wallMs=performance.now()-start;
  times.sort((a,b)=>a-b);
  rows.push({
   concurrency:c,
   tasks:tasksPerLevel,
   internal_rps:Number(((tasksPerLevel/wallMs)*1000).toFixed(1)),
   p50_ms:Number(percentile(times,50).toFixed(3)),
   p95_ms:Number(percentile(times,95).toFixed(3)),
   p99_ms:Number(percentile(times,99).toFixed(3)),
  });
 }
 return rows;
}

async function main(){
 const plainHi=await benchBatch('Hi (no plugin schemas)',100,()=>runSingleTask({withTools:false}));
 const pluginHi=await benchBatch('Hi (with strict plugin schemas)',100,()=>runSingleTask({withTools:true}));
 const concurrency=await benchStableRps([1,2,4,8],64);
 const report={
  environment:{
   node:process.version,
   platform:process.platform,
   arch:process.arch,
   timestamp:new Date().toISOString(),
  },
  scenarios:[plainHi,pluginHi],
  concurrency,
  external_metrics:{
   real_openai_latency_ms:'UNMEASURED_EXTERNAL',
   cloudflare_worker_cpu_ms_per_task:'UNMEASURED_EXTERNAL',
   cloudflare_subrequests_per_task:'UNMEASURED_EXTERNAL',
   neon_sql_queries_per_task:'UNMEASURED_EXTERNAL',
   neon_compute_time_ms:'UNMEASURED_EXTERNAL',
  },
 };
 console.log(JSON.stringify(report,null,2));
}

main().catch(err=>{console.error(err);process.exit(1);});
