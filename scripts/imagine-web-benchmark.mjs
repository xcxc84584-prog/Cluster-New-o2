#!/usr/bin/env node
// Reproducible local Node.js microbenchmark & concurrency scheduler comparison
// for Imagine x Web Plugin V1.2 R2 (PRD-16, PRD-17, PRD-20).
//
// IMPORTANT (R2 §1 & §4):
// - Measures local single-thread Node.js CPU µs/op, heap delta bytes/op, P50/P95/P99,
//   and internal scheduler throughput ONLY.
// - Does NOT measure Cloudflare Worker invocations/CPU/subrequests, Neon SQL queries,
//   browser layout/paint FPS, or real paid Provider latency. Those are reported as
//   UNMEASURED_EXTERNAL.

import {performance} from 'node:perf_hooks';
import {parsePluginCommand,createPluginGateway} from '../modules/plugin-core/gateway.mjs';
import {createKeyedScheduler} from '../modules/plugin-core/concurrency.mjs';
import {createPluginTaskLedger,makeScopedIdempotencyKey} from '../modules/plugin-core/task-ledger.mjs';
import {validateImageBytes} from '../modules/imagine/image-validator.mjs';
import {stageImageStreamChunks} from '../modules/imagine/adapter.mjs';
import {assertSafeHttpUrl,isPrivateOrReservedIp} from '../modules/web/ssrf.mjs';
import {extractWebContent} from '../modules/web/extractor.mjs';
import {
 createActivityBatchScheduler,
 createActivityThrottle,
 normalizeToolActivity,
} from '../modules/chat/tool-activity.mjs';

function makePng(width=64,height=64,padBytes=0){
 const base=33+padBytes;
 const buf=new Uint8Array(base);
 buf.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82],0);
 buf[16]=(width>>>24)&0xff;buf[17]=(width>>>16)&0xff;buf[18]=(width>>>8)&0xff;buf[19]=width&0xff;
 buf[20]=(height>>>24)&0xff;buf[21]=(height>>>16)&0xff;buf[22]=(height>>>8)&0xff;buf[23]=height&0xff;
 buf[24]=8;buf[25]=6;
 return buf;
}

function makeHtml(targetBytes){
 const unit='<p>Cluster New-o2 benchmark paragraph with <a href="/docs">documentation link</a> and text.</p>\n';
 const repeats=Math.max(1,Math.ceil(targetBytes/unit.length));
 return `<html><head><title>Bench</title><script>var x=1;</script></head><body>${unit.repeat(repeats)}</body></html>`;
}

function percentile(sorted,p){
 if(!sorted.length)return 0;
 const idx=Math.min(sorted.length-1,Math.max(0,Math.ceil((p/100)*sorted.length)-1));
 return sorted[idx];
}

async function measureSync(id,source,complexity,inputSize,iterations,fn){
 // Cold single sample
 const coldStart=performance.now();
 await fn();
 const coldUs=(performance.now()-coldStart)*1000;

 // Warmup
 const warmup=Math.min(50,Math.max(5,Math.floor(iterations/10)));
 for(let i=0;i<warmup;i++)await fn();

 const samples=new Float64Array(iterations);
 const memBefore=process.memoryUsage().heapUsed;
 const totalStart=performance.now();
 for(let i=0;i<iterations;i++){
  const s=performance.now();
  await fn();
  samples[i]=(performance.now()-s)*1000;
 }
 const totalMs=performance.now()-totalStart;
 const memAfter=process.memoryUsage().heapUsed;

 const sorted=[...samples].sort((a,b)=>a-b);
 const meanUs=(totalMs*1000)/iterations;
 const allocBytesPerOp=Math.max(0,Math.round((memAfter-memBefore)/iterations));
 const measuredOpsS=totalMs>0?Math.round((iterations/totalMs)*1000):0;

 return {
  algorithm_id:id,
  source,
  complexity,
  input_size:inputSize,
  iterations,
  cold_us:Number(coldUs.toFixed(2)),
  cpu_us_op:Number(meanUs.toFixed(2)),
  p50_us:Number(percentile(sorted,50).toFixed(2)),
  p95_us:Number(percentile(sorted,95).toFixed(2)),
  p99_us:Number(percentile(sorted,99).toFixed(2)),
  alloc_bytes_op:allocBytesPerOp,
  measured_ops_s:measuredOpsS,
  theoretical_ops_s:meanUs>0?Math.round(1_000_000/meanUs):0,
 };
}

async function benchConcurrency(concurrencyLevels,opsPerRun=64,simulatedIoMs=4){
 const results=[];
 for(const c of concurrencyLevels){
  // Baseline: global serial.then queue (PR #105 behavior)
  let tail=Promise.resolve();
  const baseTimes=[];
  const baseStart=performance.now();
  await Promise.all(Array.from({length:opsPerRun},()=>{
   const s=performance.now();
   const job=tail.then(async()=>{
    await new Promise(r=>setTimeout(r,simulatedIoMs));
    baseTimes.push(performance.now()-s);
   });
   tail=job.catch(()=>{});
   return job;
  }));
  const baseWallMs=performance.now()-baseStart;
  const baseRps=(opsPerRun/baseWallMs)*1000;
  baseTimes.sort((a,b)=>a-b);

  // Optimized: keyed concurrency scheduler (reads concurrent up to c, writes on shared key serialized)
  const sched=createKeyedScheduler({maxConcurrent:c,maxQueue:Math.max(64,opsPerRun*2)});
  const optTimes=[];
  const optStart=performance.now();
  await Promise.all(Array.from({length:opsPerRun},(_,i)=>{
   const s=performance.now();
   // 75% independent reads, 25% serialized writes across 4 distinct keys
   const isWrite=i%4===0;
   const key=isWrite?`res_${i%4}`:`read_${i}`;
   return sched.run({key,serialize:isWrite},async()=>{
    await new Promise(r=>setTimeout(r,simulatedIoMs));
    optTimes.push(performance.now()-s);
   });
  }));
  const optWallMs=performance.now()-optStart;
  const optRps=(opsPerRun/optWallMs)*1000;
  optTimes.sort((a,b)=>a-b);

  results.push({
   concurrency:c,
   ops:opsPerRun,
   simulated_io_ms:simulatedIoMs,
   baseline_rps:Number(baseRps.toFixed(1)),
   baseline_p95_ms:Number(percentile(baseTimes,95).toFixed(2)),
   optimized_rps:Number(optRps.toFixed(1)),
   optimized_p95_ms:Number(percentile(optTimes,95).toFixed(2)),
   factor:Number((optRps/baseRps).toFixed(2)),
   stats:sched.getStats(),
  });
 }
 return results;
}

async function main(){
 const png1k=makePng(64,64,1024-33);
 const png10k=makePng(128,128,10*1024-33);
 const png100k=makePng(256,256,100*1024-33);

 const html1k=makeHtml(1024);
 const html10k=makeHtml(10*1024);
 const html100k=makeHtml(100*1024);

 const gateway=createPluginGateway({
  handlers:{imagine:async({spec})=>({status:'SUCCESS',result_ref:'img_bench',summary:{action:spec.action}})},
  authorize:async()=>true,
 });

 const ledger=createPluginTaskLedger();
 const throttle=createActivityThrottle({intervalMs:100});

 const inventory=[];
 inventory.push(await measureSync('parsePluginCommand','modules/plugin-core/gateway.mjs','O(L)','short cmd',2000,()=>parsePluginCommand('imagine inspect --source-ref img_1234')));
 inventory.push(await measureSync('gateway.dispatch','modules/plugin-core/gateway.mjs','O(L+auth)','cached R op',500,()=>gateway.dispatch({source:'chat',actorId:'bench',taskId:'bench-t1',command:'imagine inspect --source-ref img_1234'})));
 inventory.push(await measureSync('validateImageBytes','modules/imagine/image-validator.mjs','O(B)','1 KiB PNG',500,()=>validateImageBytes(png1k)));
 inventory.push(await measureSync('validateImageBytes','modules/imagine/image-validator.mjs','O(B)','10 KiB PNG',300,()=>validateImageBytes(png10k)));
 inventory.push(await measureSync('validateImageBytes','modules/imagine/image-validator.mjs','O(B)','100 KiB PNG',100,()=>validateImageBytes(png100k)));
 inventory.push(await measureSync('stageImageStreamChunks','modules/imagine/adapter.mjs','O(B)','100 KiB / 16 KiB chunk',60,()=>stageImageStreamChunks(png100k,{chunkBytes:16384})));
 inventory.push(await measureSync('isPrivateOrReservedIp','modules/web/ssrf.mjs','O(1)','IPv4-mapped IPv6',3000,()=>isPrivateOrReservedIp('::ffff:7f00:1')));
 inventory.push(await measureSync('assertSafeHttpUrl','modules/web/ssrf.mjs','O(L)','HTTPS URL',2000,()=>assertSafeHttpUrl('https://example.com/path/to/resource?a=1')));
 inventory.push(await measureSync('extractWebContent','modules/web/extractor.mjs','O(B)','1 KiB HTML',500,()=>extractWebContent(html1k,{url:'https://example.com'})));
 inventory.push(await measureSync('extractWebContent','modules/web/extractor.mjs','O(B)','10 KiB HTML',200,()=>extractWebContent(html10k,{url:'https://example.com'})));
 inventory.push(await measureSync('extractWebContent','modules/web/extractor.mjs','O(B)','100 KiB HTML',50,()=>extractWebContent(html100k,{url:'https://example.com'})));
 inventory.push(await measureSync('makeScopedIdempotencyKey','modules/plugin-core/task-ledger.mjs','O(L)','cmd+actor',500,()=>makeScopedIdempotencyKey({actorId:'a1',command:'imagine generate --prompt "bench"',userKey:'k1'})));
 inventory.push(await measureSync('taskLedger.begin+update','modules/plugin-core/task-ledger.mjs','O(1) mem','in-memory',500,()=>{
  const t=ledger.begin({actorId:'bench',plugin:'imagine',action:'inspect'});
  ledger.update(t.task_id,{state:'DONE'});
 }));
 inventory.push(await measureSync('normalizeToolActivity','modules/chat/tool-activity.mjs','O(1)','zh descriptor',2000,()=>normalizeToolActivity({task_id:'t',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:1,total:2,unit:'image'},'zh')));
 inventory.push(await measureSync('activityThrottle','modules/chat/tool-activity.mjs','O(1)','emit check',3000,()=>throttle.shouldEmit('t1','running')));

 // Activity batch scheduler stress: 100 / 1,000 / 10,000 events
 const activityStress=[];
 for(const count of [100,1000,10000]){
  let flushed=0;
  let ts=0;
  const sched=createActivityBatchScheduler({
   intervalMs:50,
   isVisible:()=>false,
   requestFrame:cb=>queueMicrotask(cb),
   now:()=>ts,
   onFlush:rows=>{flushed+=rows.length;},
  });
  const s=performance.now();
  for(let i=0;i<count;i++){
   ts=i;
   sched.push({task_id:'s',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:i,total:count,unit:'px'});
  }
  sched.push({task_id:'s',tool:'imagine',action:'generate',phase:'DONE',state:'done',done:count,total:count,unit:'px'});
  const elapsedMs=performance.now()-s;
  activityStress.push({
   events:count,
   elapsed_ms:Number(elapsedMs.toFixed(2)),
   ops_s:Math.round((count/Math.max(0.001,elapsedMs))*1000),
   flushed_terminal_events:flushed,
   stats:sched.getStats(),
  });
 }

 const concurrency=await benchConcurrency([1,2,4,8,16,32],32,5);

 const report={
  environment:{
   node:process.version,
   platform:process.platform,
   arch:process.arch,
   cpus:process.availableParallelism?.()??null,
   timestamp:new Date().toISOString(),
  },
  algorithm_inventory:inventory,
  activity_batch_stress:activityStress,
  concurrency_comparison:concurrency,
  external_metrics:{
   cloudflare_worker_invocations_per_task:'UNMEASURED_EXTERNAL',
   cloudflare_worker_cpu_ms_per_task:'UNMEASURED_EXTERNAL',
   cloudflare_subrequests_per_task:'UNMEASURED_EXTERNAL',
   neon_sql_queries_per_task:'UNMEASURED_EXTERNAL',
   real_imagine_provider_latency_ms:'UNMEASURED_EXTERNAL',
   real_search_provider_latency_ms:'UNMEASURED_EXTERNAL',
   browser_layout_paint_fps:'UNMEASURED_EXTERNAL',
  },
 };

 console.log(JSON.stringify(report,null,2));
}

main().catch(err=>{console.error(err);process.exit(1);});
