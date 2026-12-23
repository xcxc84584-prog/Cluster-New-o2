#!/usr/bin/env node
// Reproducible Text Plugin V1.3 benchmark & Free Plan capacity model (PRD-04, PRD-05).
// Reports real local measurements and explicitly separates measured values from
// modeled Free Plan theoretical task ceilings.
import {performance} from 'node:perf_hooks';
import {appendToManifest,buildChunkManifest,sha256Hex,verifyAndSealManifest} from '../modules/artifact/text-engine.mjs';
import {TEXT_PLUGIN_POLICY} from '../modules/core/ai-main-core.mjs';

const enc=new TextEncoder();

function percentile(sorted,p){
 if(!sorted.length)return null;
 const idx=Math.min(sorted.length-1,Math.max(0,Math.ceil(sorted.length*p)-1));
 return Math.round(sorted[idx]*1000)/1000;
}

function makeText(bytes){
 const seed='Cluster-New-o2 Text Plugin benchmark line 0123456789 中文測試.\n';
 const seedBytes=enc.encode(seed).byteLength;
 const repeats=Math.ceil(bytes/seedBytes);
 return enc.encode(seed.repeat(repeats)).subarray(0,bytes);
}

function benchmarkAppend(chunkSize,appends){
 const part=makeText(chunkSize);
 // Baseline: Markdown-style full re-hash on every append O(c * k^2)
 let fullBuf=new Uint8Array(0);
 let baselineBytesHashed=0;
 const t0=performance.now();
 for(let i=0;i<appends;i++){
  const next=new Uint8Array(fullBuf.byteLength+part.byteLength);
  next.set(fullBuf,0);
  next.set(part,fullBuf.byteLength);
  fullBuf=next;
  sha256Hex(fullBuf);
  baselineBytesHashed+=fullBuf.byteLength;
 }
 const baselineMs=performance.now()-t0;

 // Optimized: Chunk-incremental append O(c * k) + single commit stream hash O(n)
 const chunkStore=new Map();
 let manifest=buildChunkManifest({artifactId:'art_bench',filename:'bench.txt',bytes:new Uint8Array(0),chunkStore});
 let optLatencies=[];
 const t1=performance.now();
 for(let i=0;i<appends;i++){
  const s=performance.now();
  manifest=appendToManifest({manifest,appendBytes:part,chunkStore,revision:i+1});
  optLatencies.push(performance.now()-s);
 }
 const verified=verifyAndSealManifest(manifest,chunkStore);
 const optimizedMs=performance.now()-t1;
 optLatencies.sort((a,b)=>a-b);

 return {
  final_size_bytes:verified.bytes.byteLength,
  append_count:appends,
  chunk_size_bytes:chunkSize,
  baseline_full_rehash_ms:Math.round(baselineMs*100)/100,
  baseline_bytes_hashed:baselineBytesHashed,
  optimized_chunk_append_plus_commit_ms:Math.round(optimizedMs*100)/100,
  optimized_bytes_hashed_approx:verified.bytes.byteLength*2,
  optimized_append_p50_ms:percentile(optLatencies,0.5),
  optimized_append_p95_ms:percentile(optLatencies,0.95),
  optimized_append_p99_ms:percentile(optLatencies,0.99),
  hash_work_reduction_ratio:Math.round((baselineBytesHashed/(verified.bytes.byteLength*2))*100)/100,
  wall_speedup_ratio:optimizedMs>0?Math.round((baselineMs/optimizedMs)*100)/100:null,
  sha256_match:verified.manifest.sha256===sha256Hex(fullBuf),
 };
}

function capacityModel({workerRequestsPerTask=130,reservedFraction=0.3,egressBytesPerTask=65536}={}){
 const workerDailyBudget=Math.floor(100000*(1-reservedFraction));
 const workerTasksPerDay=Math.floor(workerDailyBudget/workerRequestsPerTask);
 const neonEgressLimitBytes=5*1024*1024*1024;
 const neonTasksPerMonthByEgress=Math.floor(neonEgressLimitBytes/egressBytesPerTask);
 return {
  assumptions:{
   cloudflare_worker_daily_requests:100000,
   reserved_fraction:reservedFraction,
   worker_requests_per_task:workerRequestsPerTask,
   neon_egress_monthly_bytes:neonEgressLimitBytes,
   egress_bytes_per_task:egressBytesPerTask,
  },
  modeled:{
   worker_tasks_per_day:workerTasksPerDay,
   worker_tasks_per_month_30d:workerTasksPerDay*30,
   neon_tasks_per_month_by_egress:neonTasksPerMonthByEgress,
   limiting_resource:workerTasksPerDay*30<=neonTasksPerMonthByEgress?'cloudflare_worker_requests':'neon_egress',
   neon_cu_hours:'NOT_MEASURED_MODELED_ONLY',
  },
 };
}

const memBefore=process.memoryUsage().heapUsed;
const sizes=[1024,65536,1048576,4194304,8388608,16777216];
const buildResults=[];
for(const size of sizes){
 const payload=makeText(size);
 const store=new Map();
 const t0=performance.now();
 const manifest=buildChunkManifest({artifactId:'art_size',filename:'sample.txt',bytes:payload,chunkStore:store});
 const elapsed=performance.now()-t0;
 buildResults.push({
  size_bytes:size,
  storage_mode:manifest.storage_mode,
  chunk_count:manifest.chunks.length,
  manifest_bytes:enc.encode(JSON.stringify(manifest)).byteLength,
  build_and_hash_ms:Math.round(elapsed*100)/100,
 });
}
const append1MiB=benchmarkAppend(65536,16);
const append4MiB=benchmarkAppend(65536,64);
const memAfter=process.memoryUsage().heapUsed;

const report={
 report:'TEXT-PERF-001',
 node_version:process.version,
 policy_chunk_bytes:TEXT_PLUGIN_POLICY.chunkBytes,
 policy_direct_blob_max_bytes:TEXT_PLUGIN_POLICY.directBlobMaxBytes,
 policy_stream_threshold_bytes:TEXT_PLUGIN_POLICY.streamThresholdBytes,
 measured:{
  size_matrix:buildResults,
  append_1mib_16x:append1MiB,
  append_4mib_64x:append4MiB,
  heap_delta_bytes:Math.max(0,memAfter-memBefore),
  worker_cpu_ms_p95:null,
  neon_queries:null,
  neon_egress_bytes:null,
  neon_cu_hours:null,
 },
 polling_capacity_scenarios:{
  poll_3s:capacityModel({workerRequestsPerTask:130}),
  poll_5s:capacityModel({workerRequestsPerTask:82}),
  poll_10s:capacityModel({workerRequestsPerTask:46}),
  poll_15s:capacityModel({workerRequestsPerTask:34}),
  poll_30s:capacityModel({workerRequestsPerTask:22}),
 },
};

console.log(JSON.stringify(report,null,2));
if(!append1MiB.sha256_match||!append4MiB.sha256_match){
 console.error('ERROR: Incremental append SHA-256 did not match full-buffer baseline!');
 process.exit(1);
}
