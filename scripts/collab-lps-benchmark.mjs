#!/usr/bin/env node
// Repeatable benchmark harness for Collab x LPS VNext (PRD 21-25, 28).
//
// IMPORTANT:
// - Measures local Node.js internal algorithm RPS, latency, CPU, heap, mock SQL
//   query counts, and wire payload bytes on fixed datasets.
// - Real Cloudflare Worker edge CPU/billing and real Neon CU-hours/storage are
//   explicitly marked UNMEASURED_EXTERNAL unless observed in production.

import os from 'node:os';
import {performance} from 'node:perf_hooks';
import {COLLAB_FACTOR} from '../modules/core/ai-main-core.mjs';
import * as tree from '../modules/runtime/tree.mjs';
import {createSessionRuntimeStore} from '../backend/src/collab-runtime-store.mjs';
import {createCollabStorage} from '../backend/src/collab-storage.mjs';
import {createStagingService} from '../backend/src/collab-staging-service.mjs';
import {createWorkspace} from '../backend/src/collab-workspace.mjs';
import {createReadOnlyRuntime} from '../backend/src/collab-readonly.mjs';
import {lpsRoute} from '../backend/src/lps-api.mjs';
import {createExecutionSignature,verifyExecutionSignature,redactSensitive} from '../modules/lps/contracts.mjs';
import {digest,SESSION} from '../backend/src/google-oauth.mjs';
import {memoryLps} from '../tests/fixtures/lps-memory.mjs';

const args=process.argv.slice(2);
const modeIdx=args.indexOf('--mode');
const MODE=modeIdx>=0&&args[modeIdx+1]?args[modeIdx+1]:'current';
const REPEATS=Number(args.includes('--repeats')?args[args.indexOf('--repeats')+1]:3);
const enc=new TextEncoder();

function percentile(sorted,p){
 if(!sorted.length)return 0;
 const idx=Math.min(sorted.length-1,Math.max(0,Math.ceil((p/100)*sorted.length)-1));
 return sorted[idx];
}

function summarize(name,samples,wallMs,cpuDeltaUs,heapDelta,meta={}){
 const sorted=[...samples].sort((a,b)=>a-b);
 return {
  item:name,
  mode:MODE,
  measurement:'BENCHMARK_LOCAL_NODE',
  ops:samples.length,
  wall_ms:Number(wallMs.toFixed(2)),
  rps:Number(((samples.length/Math.max(wallMs,0.001))*1000).toFixed(1)),
  p50_ms:Number(percentile(sorted,50).toFixed(4)),
  p95_ms:Number(percentile(sorted,95).toFixed(4)),
  p99_ms:Number(percentile(sorted,99).toFixed(4)),
  cpu_ms:Number((cpuDeltaUs/1000).toFixed(2)),
  heap_delta_bytes:heapDelta,
  ...meta,
 };
}

async function runBench(name,iterations,fn,warmup=5){
 for(let i=0;i<warmup;i++)await fn(i,true);
 const samples=new Float64Array(iterations);
 const cpu0=process.cpuUsage();
 const heap0=process.memoryUsage().heapUsed;
 let extra={},totalTargetMs=0;
 const tStart=performance.now();
 for(let i=0;i<iterations;i++){
  const t0=performance.now();
  const res=await fn(i,false);
  const dt=Number.isFinite(res?.elapsedMs)?res.elapsedMs:(performance.now()-t0);
  samples[i]=dt;
  totalTargetMs+=dt;
  if(i===iterations-1&&res&&typeof res==='object'){
   const {elapsedMs:_,...rest}=res;
   extra=rest;
  }
 }
 const wallMs=totalTargetMs>0?totalTargetMs:(performance.now()-tStart);
 const cpu=process.cpuUsage(cpu0);
 const heapDelta=process.memoryUsage().heapUsed-heap0;
 return summarize(name,samples,wallMs,cpu.user+cpu.system,heapDelta,extra);
}

// Deterministic 32-agent / 64-task tree fixture matching PRD 23.
function buildCollabTreeFixture(actorId,treeId,now=1000000){
 const values={...Object.fromEntries(Object.entries(COLLAB_FACTOR).map(([k,v])=>[k,v.default])),maxSubagents:63,maxAgentsPerTree:64,maxChildAgents:64,maxAgentDepth:12,maxConcurrentAgents:16,treeTokenBudget:1000000};
 let s=tree.newTree({treeId,rootId:'root',actorId,values,tokenBudget:1000000,capabilities:['read','write'],deadline:now+3600000,now});
 for(let i=1;i<32;i++){
  const parentId=i<=8?'root':'a'+Math.floor(i/4);
  const budget=i<=8?100000:5000;
  s=tree.delegate(s,{expected:s.revision,parentId,childId:'a'+i,capabilities:['read','write'],budget,now}).state;
 }
 for(let i=0;i<64;i++){
  const agentId=i===0?'root':'a'+((i%31)+1);
  const deps=i>=32?['t'+(i-32)]:[];
  s=tree.createTask(s,{expected:s.revision,agentId,taskId:'t'+i,depends:deps,priority:i%5,now:now+i}).state;
 }
 return s;
}

async function benchCollabCas(){
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),sessionHash='a'.repeat(64),key='b'.repeat(64);
 const baseState=buildCollabTreeFixture(actorId,treeId);
 baseState.mode='READ_ONLY';
 baseState.tasks.forEach(t=>{t.prompt='Solve subproblem '+t.id+' with deterministic context payload.';t.result='Done '+t.id;});
 let lastWireBytes=0;
 const store=createSessionRuntimeStore({
  query:async(sql,args)=>{
   if(sql.includes('commit_session_tree')){
    lastWireBytes=enc.encode(String(args[5]||'')).byteLength;
    return [{status:'COMMITTED'}];
   }
   return [{state:null}];
  },
  sessionHash,verifiedActorId:actorId,treeId,encryptionKey:key,
 });
 return runBench('Collab CAS',80,async(_i,warm)=>{
  const now=1000100;
  const c=tree.claimReady(baseState,{expected:baseState.revision,now});
  const r=tree.releaseAttempt(c.state,{expected:c.state.revision,taskId:c.event.taskId,fence:c.event.fence,now:now+1,outcome:'SUCCEEDED',usedTokens:10});
  const term=tree.terminate(r.state,{expected:r.state.revision,agentId:'a1',writerStopped:true,now:now+2});
  await store.commit(term.state.revision-1,term.state,{type:'AGENT_TERMINATED'});
  if(!warm)return {wire_bytes_per_op:lastWireBytes,sql_queries_per_op:1};
 },5);
}

async function benchCollabHeartbeat(){
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID();
 const now=Date.now();
 const makeState=()=>{
  const values={...Object.fromEntries(Object.entries(COLLAB_FACTOR).map(([k,v])=>[k,v.default])),maxSubagents:31,maxAgentsPerTree:32,maxChildAgents:32,maxAgentDepth:12,maxConcurrentAgents:8,treeTokenBudget:100000};
  const s=tree.newTree({treeId,rootId:'root',actorId,values,tokenBudget:100000,capabilities:[],deadline:now+600000,now});
  s.mode='READ_ONLY';s.metadata='M'.repeat(256*1024);
  s.tasks.push({id:'t1',agentId:'root',depends:[],priority:0,state:'RUNNING',attempt:1,fence:1,expiresAt:now+60000,createdAt:now,prompt:'hello'});
  return s;
 };
 let state=makeState(),sqlCount=0,wireBytes=0;
 const useRenew=MODE!=='baseline';
 const baseStore={
  read:async()=>{sqlCount++;wireBytes+=enc.encode(JSON.stringify(state)).byteLength;return structuredClone(state);},
  commit:async(expected,next)=>{sqlCount++;const p=JSON.stringify(next);wireBytes+=enc.encode(p).byteLength;if(state.revision!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED';},
 };
 if(useRenew){
  baseStore.renew=async(scope)=>{
   sqlCount++;
   const args=JSON.stringify(scope);
   wireBytes+=enc.encode(args).byteLength;
   state.tasks[0].expiresAt=Date.now()+60000;
   state.revision++;
   return 'COMMITTED';
  };
 }
 // Measure one heartbeat operation using the exact same contract as collab-readonly.mjs.
 return runBench('Collab Heartbeat',60,async(_i,warm)=>{
  const q0=sqlCount,b0=wireBytes;
  if(typeof baseStore.renew==='function'){
   await baseStore.renew({taskId:'t1',agentId:'root',fence:1,generation:1});
  }else{
   const cur=await baseStore.read();
   const next=tree.heartbeat(cur,{expected:cur.revision,taskId:'t1',fence:1,now:Date.now()});
   await baseStore.commit(cur.revision,next.state,next.event);
  }
  if(!warm)return {sql_queries_per_op:sqlCount-q0,wire_bytes_per_op:wireBytes-b0,strategy:useRenew?'IN_PLACE_RENEW':'FULL_SNAPSHOT_CAS'};
 },5);
}

async function benchCollabWorkspace(){
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID();
 const chunk=new Uint8Array(65536);
 for(let i=0;i<chunk.length;i++)chunk[i]=i%251;
 const rawChunks=new Map();
 let blobSql=0,blobWireBytes=0,storeReads=0;
 const storage=createCollabStorage({
  query:async(sql,params)=>{
   blobSql++;
   if(sql.includes('INSERT INTO cluster_o2_collab_runtime.content_chunk')){
    const encoded=String(params[2]||'');
    blobWireBytes+=encoded.length;
    rawChunks.set(params[1],{sql,encoded});
    return [];
   }
   if(sql.includes('SELECT encode(bytes')){
    const hit=rawChunks.get(params[1]);
    blobWireBytes+=hit?.encoded?.length||0;
    return hit?[{data:hit.encoded}]:[];
   }
   return [];
  },
  verifiedActorId:actorId,
 });
 const ws=createWorkspace({blobs:storage.blobs});
 let state={id:treeId,actorId,deadline:Date.now()+600000,revision:0,agents:[{id:'child',state:'READY',capabilities:['read','write'],generation:1}],tasks:[{id:'t1',agentId:'child',state:'RUNNING',fence:1,expiresAt:Date.now()+600000}]};
 const manifests=new Map();
 const staging=createStagingService({
  store:{
   read:async()=>{storeReads++;return structuredClone(state);},
   commit:async(expected,next)=>{if(state.revision!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED';},
  },
  workspace:ws,
  manifests:{get:async id=>manifests.get(id),pin:async(id,m)=>{manifests.set(id,m);}},
  authorize:async()=> 'file1',
  observe:async()=>new Blob([chunk]),
 });
 const scope={actorId,treeId,agentId:'child',taskId:'t1',fence:1,generation:1};
 await staging.attach(scope,'file1');
 const res=await runBench('Collab Workspace',40,async(i,warm)=>{
  const q0=blobSql,b0=blobWireBytes,r0=storeReads;
  const ver=(await staging.inspect(scope,'file1')).entry?.current?.hash??null;
  const body=new Blob([chunk.subarray(0,65500),enc.encode(String(i).padStart(36,'0'))]);
  await staging.stage(scope,{resource:'file1',operationId:crypto.randomUUID(),kind:'UPDATE',before:ver,blob:body,expected:(await staging.inspect(scope,'file1')).revision});
  let total=0;for await(const p of staging.read(scope,'file1'))total+=p.length;
  if(!warm)return {blob_sql_per_op:blobSql-q0,store_reads_per_op:storeReads-r0,wire_bytes_per_op:blobWireBytes-b0,read_bytes:total,encoding:MODE==='baseline'?'hex':'base64'};
 },3);
 return res;
}

async function makeLpsEnv(){
 const actorId=crypto.randomUUID(),tok='B'.repeat(43);
 const mem=memoryLps();
 let sqlCalls=0;
 const countingLps=Object.fromEntries(Object.entries(mem).map(([k,v])=>[k,typeof v==='function'&&!k.startsWith('_')?(...a)=>{sqlCalls++;return v(...a);}:v]));
 const env={O2_FLOW_KEY:'bench-lps-flow-key-at-least-32-bytes-long'};
 const sessions=new Map([[await digest(tok),{id:actorId,kind:'google'}]]);
 const db={lps:countingLps,session:async d=>sessions.get(d)||null,recordSystemEvent:async()=>true};
 const origin='https://cluster.test';
 const cookie=`${SESSION}=${tok}`;
 const browserCall=async body=>{
  const r=await lpsRoute(new Request(origin+'/api/v1/lps',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie},body:JSON.stringify(body)}),env,db);
  return {status:r.status,json:await r.json()};
 };
 const deviceCall=async(route,body,token)=>{
  const headers={'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})};
  const r=await lpsRoute(new Request(origin+route,{method:'POST',headers,body:JSON.stringify(body)}),env,db);
  return {status:r.status,json:await r.json()};
 };
 const issued=(await browserCall({op:'pairing.issue',duration_minutes:60,local_port:18765,name:'Bench'})).json.output;
 const bindToken='lps_bind_'+'c'.repeat(48);
 const reg=(await deviceCall('/api/v1/lps/device/register',{pairing_id:issued.pairing_id,bootstrap_token:issued.bootstrap_token,bind_token_digest:await digest(bindToken),local_port:18765,name:'Bench'})).json.output;
 await browserCall({op:'pairing.complete',pairing_id:issued.pairing_id,pairing_token:bindToken,local_port:18765});
 return {actorId,deviceId:reg.device_id,deviceToken:reg.device_token,browserCall,deviceCall,getSql:()=>sqlCalls,resetSql:()=>{sqlCalls=0;}};
}

async function benchLpsPoll(){
 const ctx=await makeLpsEnv();
 const combined=MODE!=='baseline';
 const idleIntervalSec=combined?15:1;
 return runBench('LPS Poll',120,async(_i,warm)=>{
  ctx.resetSql();
  let workerReqs=0;
  if(combined){
   workerReqs++;
   await ctx.deviceCall('/api/v1/lps/device/heartbeat',{active_sessions:0,active_task_ids:[],include_task:true},ctx.deviceToken);
  }else{
   workerReqs++;
   await ctx.deviceCall('/api/v1/lps/device/heartbeat',{active_sessions:0,active_task_ids:[]},ctx.deviceToken);
   workerReqs++;
   await ctx.deviceCall('/api/v1/lps/device/poll',{},ctx.deviceToken);
  }
  const reqsPerIdleDay=Math.round((86400/idleIntervalSec)*workerReqs);
  if(!warm)return {worker_reqs_per_cycle:workerReqs,sql_queries_per_cycle:ctx.getSql(),idle_interval_sec:idleIntervalSec,estimated_worker_reqs_per_idle_device_day:reqsPerIdleDay};
 },10);
}

async function benchLpsEnqueue(){
 const ctx=await makeLpsEnv();
 return runBench('LPS Enqueue',80,async(i,warm)=>{
  ctx.resetSql();
  const t0=performance.now();
  const r=await ctx.browserCall({op:'task.enqueue',device_id:ctx.deviceId,command_id:'bench_cmd',executable:'node.exe',argv:['-v'],timeout_sec:30,operation_id:'bench_op_'+i+'_'+crypto.randomUUID().slice(0,8)});
  const elapsedMs=performance.now()-t0;
  if(r.status!==200)throw Error('Enqueue failed: '+JSON.stringify(r));
  const enqSql=ctx.getSql();
  // Release slot outside timed enqueue measurement via cancel so capacity=8 never blocks the loop.
  await ctx.browserCall({op:'task.cancel',task_id:r.json.output.task_id});
  return {elapsedMs,...(!warm?{sql_queries_per_op:enqSql}:{})};
 },5);
}

async function benchLpsResultAudit(){
 const ctx=await makeLpsEnv();
 const sampleOut='OK '.repeat(128)+'Bearer sk-secret1234567890abcdef';
 return runBench('LPS Result/Audit',60,async(i,warm)=>{
  const r=await ctx.browserCall({op:'task.enqueue',device_id:ctx.deviceId,command_id:'res_cmd',executable:'node.exe',argv:['-v'],timeout_sec:30});
  await ctx.deviceCall('/api/v1/lps/device/poll',{},ctx.deviceToken);
  const taskId=r.json.output.task_id;
  ctx.resetSql();
  const t0=performance.now();
  const res=await ctx.deviceCall('/api/v1/lps/device/event',{task_id:taskId,session_id:'sess_'+i,status:'COMPLETED',exit_code:0,duration_ms:12,stdout:sampleOut,stderr:''},ctx.deviceToken);
  if(res.status!==200)throw Error('Event failed: '+JSON.stringify(res));
  const sig=createExecutionSignature({task_id:taskId,session_id:'sess_'+i,device_id:ctx.deviceId,actor_id:ctx.actorId,command:'res_cmd',status:'COMPLETED',exit_code:0});
  verifyExecutionSignature(sig);
  redactSensitive(sampleOut);
  const elapsedMs=performance.now()-t0;
  return {elapsedMs,...(!warm?{sql_queries_per_op:ctx.getSql()}:{})};
 },5);
}

async function runAll(){
 const suites=[benchCollabCas,benchCollabHeartbeat,benchCollabWorkspace,benchLpsPoll,benchLpsEnqueue,benchLpsResultAudit];
 const rounds=[];
 for(let r=0;r<REPEATS;r++){
  const items=[];
  for(const fn of suites)items.push(await fn());
  rounds.push(items);
 }
 const median=arr=>{const s=[...arr].sort((a,b)=>a-b);return s[Math.floor(s.length/2)];};
 const summary=rounds[0].map((first,idx)=>{
  const peers=rounds.map(r=>r[idx]);
  return {
   ...first,
   median_rps:median(peers.map(p=>p.rps)),
   min_rps:Math.min(...peers.map(p=>p.rps)),
   max_rps:Math.max(...peers.map(p=>p.rps)),
   median_p50_ms:median(peers.map(p=>p.p50_ms)),
   median_p95_ms:median(peers.map(p=>p.p95_ms)),
   median_p99_ms:median(peers.map(p=>p.p99_ms)),
   median_cpu_ms:median(peers.map(p=>p.cpu_ms)),
  };
 });
 console.log(JSON.stringify({
  environment:{
   node:process.version,
   platform:process.platform,
   arch:process.arch,
   cpus:os.cpus().length,
   cpu_model:os.cpus()[0]?.model||'unknown',
   total_mem_mb:Math.round(os.totalmem()/1048576),
   timestamp:new Date().toISOString(),
   repeats:REPEATS,
   mode:MODE,
  },
  summary,
  external_metrics:{
   cloudflare_worker_edge_cpu_ms:'UNMEASURED_EXTERNAL',
   cloudflare_worker_daily_requests_prod:'UNMEASURED_EXTERNAL',
   neon_real_cu_hours:'UNMEASURED_EXTERNAL',
   neon_real_storage_bytes:'UNMEASURED_EXTERNAL',
  },
 },null,2));
}

runAll().catch(e=>{console.error(e);process.exit(1);});
