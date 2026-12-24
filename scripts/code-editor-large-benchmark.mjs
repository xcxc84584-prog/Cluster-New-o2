#!/usr/bin/env node
// Reproducible V1.1 large-file benchmark (20 / 100 / 500 / 1,000 MB decimal; MB = 1,000,000 B).
// Exercises bounded window open, sparse line index build, random line jumps,
// EditJournal edits, streaming search, and 1,000 MB streaming commit + SHA-256 verification.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {sha256} from '../modules/stream/vendor/sha256.mjs';
import {createMemoryStore} from '../modules/code-editor/large-range.mjs';
import {commitLargeDocument,createEditJournal} from '../modules/code-editor/edit-journal.mjs';
import {createLargeDocumentController} from '../modules/code-editor/large-controller.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const enc=new TextEncoder();
const MB=1000000;

function percentile(sorted,p){
 if(!sorted.length)return null;
 return Math.round(sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(sorted.length*p)-1))]*1000)/1000;
}

function makeVirtualCorpus(totalBytes){
 const line=enc.encode('export function row(i) { return "中文😀_" + i; } // pad_0123456789\n');
 const patLen=line.byteLength;
 const readRange=async(offset,length)=>{
  const lo=Math.max(0,Math.min(totalBytes,offset));
  const hi=Math.max(lo,Math.min(totalBytes,lo+Math.max(0,length)));
  const out=new Uint8Array(hi-lo);
  let p=0;
  while(p<out.length){
   const g=lo+p;
   const srcOff=g%patLen;
   const take=Math.min(out.length-p,patLen-srcOff);
   out.set(line.subarray(srcOff,srcOff+take),p);
   p+=take;
  }
  return out;
 };
 return {totalBytes,lineBytes:patLen,linesEstimate:Math.floor(totalBytes/patLen),readRange};
}

async function benchSize(sizeMB,{commit=false}={}){
 const totalBytes=sizeMB*MB;
 const corpus=makeVirtualCorpus(totalBytes);
 const indexStore=createMemoryStore();
 const chunkStore=createMemoryStore();
 const journalStore=createMemoryStore();
 let maxReadBytes=0;
 const io={
  sourceKind:'opfs',
  async stat(){return {name:`bench-${sizeMB}mb.js`,size:totalBytes,lastModified:1,type:'text/javascript',fingerprint:`fp-${sizeMB}mb`,editable:true};},
  async readRange(offset,length){
   if(length>maxReadBytes)maxReadBytes=length;
   return corpus.readRange(offset,length);
  },
  async openLargeWriter(){throw Error('unused');},
 };
 const heapBefore=process.memoryUsage().heapUsed;
 const rssBefore=process.memoryUsage().rss;

 const tOpen=performance.now();
 const ctrl=createLargeDocumentController({io,file:{name:`bench-${sizeMB}mb.js`,size:totalBytes},languageId:'javascript',source:'opfs',windowBytes:2*1024*1024,indexStore,chunkStore,journalStore});
 const opened=await ctrl.open({editable:true,startIndexInBackground:false});
 const openMs=Math.round((performance.now()-tOpen)*1000)/1000;

 // Random line jumps (uses sparse index lazily)
 const jumpSamples=[];
 const targetLines=[
  Math.max(1,Math.floor(corpus.linesEstimate*0.1)),
  Math.max(1,Math.floor(corpus.linesEstimate*0.5)),
  Math.max(1,Math.floor(corpus.linesEstimate*0.9)),
 ];
 for(const ln of targetLines){
  const t0=performance.now();
  await ctrl.gotoLine(ln);
  jumpSamples.push(performance.now()-t0);
 }
 jumpSamples.sort((a,b)=>a-b);

 // Edit latency inside active window
 const editSamples=[];
 for(let i=0;i<5;i++){
  const t0=performance.now();
  await ctrl.applyWindowChange({cmFrom:0,cmTo:0,insertText:`//e${i}\n`});
  editSamples.push(performance.now()-t0);
 }
 editSamples.sort((a,b)=>a-b);

 // Streaming search (first 20 hits)
 const tSearch=performance.now();
 const sRes=await ctrl.searchStream('中文😀',{maxMatches:20});
 const searchMs=Math.round((performance.now()-tSearch)*1000)/1000;

 let commitReport=null;
 if(commit){
  // Streaming commit of full edited logical size with incremental SHA-256 verification (zero full-file RAM copy!).
  const j=createEditJournal({originalSize:totalBytes,fileId:`commit-${sizeMB}mb`,baseFingerprint:`fp-${sizeMB}`,chunkStore});
  await j.applyEdit({offset:0,deleteLength:0,insertBytes:enc.encode('/*HDR*/')});
  await j.applyEdit({offset:Math.floor(totalBytes/2),deleteLength:5,insertBytes:enc.encode('PATCH')});
  const tCommit=performance.now();
  const sinkHash=sha256.create();
  let sinkBytes=0;
  const res=await commitLargeDocument({
   journal:j,
   readOrigRange:corpus.readRange,
   estimateFreeBytes:async()=>totalBytes*3,
   verifyPostCommitSha256:false,
   target:{
    atomicity:'ATOMIC_RENAME',
    openWriter:async()=>({
     atomicity:'ATOMIC_RENAME',
     async write(chunk){sinkHash.update(chunk);sinkBytes+=chunk.byteLength;},
     async close(){},
     async abort(){},
    }),
   },
  });
  const commitMs=Math.round((performance.now()-tCommit)*1000)/1000;
  const matched=sinkBytes===res.bytesWritten&&sinkHash.hex()===res.sha256;
  if(!matched)throw new Error(`Streaming commit hash mismatch at ${sizeMB} MB`);
  commitReport={
   bytes_written:res.bytesWritten,
   sha256:res.sha256,
   sink_sha256_match:matched,
   duration_ms:commitMs,
   throughput_mb_s:Math.round((res.bytesWritten/MB)/(commitMs/1000)*10)/10,
  };
  j.dispose();
 }

 const heapAfter=process.memoryUsage().heapUsed;
 const rssAfter=process.memoryUsage().rss;
 ctrl.dispose();
 return {
  size_mb:sizeMB,
  size_bytes:totalBytes,
  unit:'MB (1,000,000 bytes)',
  open_ms:openMs,
  window_text_chars:opened.windowText.length,
  max_single_read_bytes:maxReadBytes,
  syntax_mode:opened.syntaxMode,
  jump_p50_ms:percentile(jumpSamples,0.5),
  jump_p95_ms:percentile(jumpSamples,0.95),
  edit_p50_ms:percentile(editSamples,0.5),
  edit_p95_ms:percentile(editSamples,0.95),
  search_20_hits_ms:searchMs,
  search_hits:sRes.count,
  streaming_commit:commitReport,
  heap_delta_bytes:Math.max(0,heapAfter-heapBefore),
  rss_bytes:rssAfter,
  peak_rss_delta_bytes:Math.max(0,rssAfter-rssBefore),
 };
}

async function main(){
 let manifestSummary=null;
 try{
  const m=JSON.parse(await fs.readFile(path.join(ROOT,'backend/dist/assets/codemirror/manifest.json'),'utf8'));
  manifestSummary={
   schema:m.schema,
   build_hash:m.buildHash,
   singleton_state_chunk:m.singletonStateChunk,
   total_raw_bytes:m.totalRawBytes,
   total_gzip_bytes:m.totalGzipBytes,
   total_brotli_bytes:m.totalBrotliBytes,
   cold_open_core:m.coldOpen.core,
   cold_open_js:m.coldOpen['lang-javascript'],
  };
 }catch{}

 const results=[];
 for(const sizeMB of [20,100,500,1000]){
  results.push(await benchSize(sizeMB,{commit:sizeMB===1000}));
 }

 const report={
  report:'CODE-EDITOR-V1-1-LARGE-BENCH',
  timestamp_utc:new Date().toISOString(),
  environment:{
   node_version:process.version,
   platform:process.platform,
   arch:process.arch,
   cpus:os.cpus().length,
   cpu_model:os.cpus()[0]?.model||'unknown',
   total_memory_bytes:os.totalmem(),
  },
  bundle_v2:manifestSummary,
  sizes:results,
  not_measured:[
   'Real physical 1,000 MB disk write (1,000 MB uses streaming virtual sink; 25 MB real disk commit verified in code-editor.test.mjs & OPFS Chromium E2E)',
   'Cloudflare Worker production CPU ms',
   'Neon production CU-hours and latency',
   'Physical Android/iOS IME hardware latency',
  ],
 };
 console.log(JSON.stringify(report,null,2));
}

main().catch(err=>{
 console.error(err);
 process.exit(1);
});
