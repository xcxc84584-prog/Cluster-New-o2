#!/usr/bin/env node
// Reproducible Code Editor V1 benchmark (PRD-31, PRD-32, PRD-35).
// Separates real local measurements from modeled Free Plan capacity estimates.
import os from 'node:os';
import {performance} from 'node:perf_hooks';
import {EditorState} from '../backend/node_modules/@codemirror/state/dist/index.js';
import {history,undo} from '../backend/node_modules/@codemirror/commands/dist/index.js';
import {javascriptLanguage} from '../backend/node_modules/@codemirror/lang-javascript/dist/index.js';
import {
 classifyCodeEditorFile,
 computeMinimalUtf8Patch,
 decodeEditorBytes,
 encodeEditorText,
 extractFallbackOutline,
 extractOutlineFromSyntaxTree,
 resolveEditorLanguage,
 searchDocumentText,
 utf16ToUtf8Offset,
 utf8ToUtf16Offset,
} from '../modules/code-editor/core.mjs';
import {CODE_EDITOR_POLICY} from '../modules/core/ai-main-core.mjs';
import {buildChunkManifest,patchManifestBytes} from '../modules/artifact/text-engine.mjs';

const enc=new TextEncoder();
function percentile(sorted,p){
 if(!sorted.length)return null;
 return Math.round(sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(sorted.length*p)-1))]*1000)/1000;
}
function bench(iterations,warmup,fn){
 for(let i=0;i<warmup;i++)fn(i);
 const samples=[];
 const t0=performance.now();
 for(let i=0;i<iterations;i++){
  const s=performance.now();
  fn(i);
  samples.push(performance.now()-s);
 }
 const totalMs=performance.now()-t0;
 samples.sort((a,b)=>a-b);
 return {
  iterations,
  total_ms:Math.round(totalMs*1000)/1000,
  ops_per_sec:totalMs>0?Math.round((iterations/(totalMs/1000))*10)/10:null,
  p50_ms:percentile(samples,0.5),
  p95_ms:percentile(samples,0.95),
  p99_ms:percentile(samples,0.99),
 };
}
function makeJsCorpus(targetBytes){
 const fn='export function computeItem(x) { const label = "中文測試😀"; return x * 2 + label.length; }\n';
 const reps=Math.ceil(targetBytes/enc.encode(fn).byteLength);
 return fn.repeat(reps).slice(0,targetBytes);
}

const memStart=process.memoryUsage().heapUsed;
const sizes=[1024,65536,524288,1048576,2097152,8388608,16777216];

// 1. Classify & language resolution
const classifyBench=bench(2000,200,i=>{
 const names=['a.js','b.ts','c.py','d.cpp','e.json','f.html','g.css','h.txt','i.md'];
 classifyCodeEditorFile({name:names[i%names.length],size:4096,type:''});
 resolveEditorLanguage(names[i%names.length],'');
});

// 2. Size matrix: decode/encode, CM6 EditorState.create, incremental tx vs full string copy, search, outline
const sizeMatrix=[];
for(const size of sizes){
 const text=makeJsCorpus(size);
 const bytes=enc.encode(text);
 const row={size_bytes:bytes.byteLength,tier:classifyCodeEditorFile({name:'bench.js',size:bytes.byteLength}).tier};
 if(bytes.byteLength<=CODE_EDITOR_POLICY.maxEditableBytes){
  row.decode=bench(5,1,()=>decodeEditorBytes(bytes,{maxBytes:CODE_EDITOR_POLICY.maxEditableBytes}));
  row.encode=bench(5,1,()=>encodeEditorText(text,{eol:'\n',hasBom:false,maxBytes:CODE_EDITOR_POLICY.maxEditableBytes}));
  let cmState=EditorState.create({doc:text,extensions:[history()]});
  row.cm_create=bench(3,1,()=>EditorState.create({doc:text,extensions:[history()]}));
  row.cm_incremental_edit=bench(100,10,i=>{
   cmState=cmState.update({changes:{from:10,to:10,insert:'a'}}).state;
  });
  // Undo check
  row.cm_undo=bench(20,2,()=>{undo({state:cmState,dispatch:tr=>{cmState=tr.state;}});});
  // Baseline naive full-string rewrite
  let rawDoc=text;
  row.baseline_full_string_splice=bench(50,5,()=>{rawDoc=rawDoc.slice(0,10)+'a'+rawDoc.slice(10);});
  // Bounded literal search
  row.search_multi_hit=bench(5,1,()=>searchDocumentText(text,'computeItem'));
  row.search_zero_hit=bench(5,1,()=>searchDocumentText(text,'__NO_MATCH_TOKEN__'));
  row.search_cjk=bench(5,1,()=>searchDocumentText(text,'中文測試'));
  if(bytes.byteLength<=CODE_EDITOR_POLICY.maxOutlineBytes){
   const tree=javascriptLanguage.parser.parse(text);
   row.outline_lezer=bench(5,1,()=>extractOutlineFromSyntaxTree(tree,text,'javascript'));
   row.outline_fallback_regex=bench(5,1,()=>extractFallbackOutline(text,'javascript'));
  }else{
   row.outline_lezer='SKIPPED_ABOVE_MAX_OUTLINE_BYTES';
  }
 }else{
  row.decode='ROUTED_TO_PAGED_TEXT_VIEWER';
 }
 sizeMatrix.push(row);
}

// 3. Minimal UTF-8 patch vs full write on 1 MiB chunked artifact
const oneMiB=makeJsCorpus(1048576);
const oneMiBEdited=oneMiB.slice(0,500)+'/*patched*/'+oneMiB.slice(500);
const oneMiBBytes=enc.encode(oneMiB);
const store=new Map();
const manifest=buildChunkManifest({artifactId:'art_bench',filename:'bench.js',bytes:oneMiBBytes,chunkStore:store});
const patchInfo=computeMinimalUtf8Patch(oneMiB,oneMiBEdited);
const patchBench=bench(5,1,()=>patchManifestBytes({manifest,chunkStore:store,offset:patchInfo.offset,deleteLength:patchInfo.deleteLength,insertBytes:patchInfo.insertBytes,revision:2}));
const fullWriteBench=bench(5,1,()=>buildChunkManifest({artifactId:'art_bench',filename:'bench.js',bytes:enc.encode(oneMiBEdited),chunkStore:new Map(),revision:2}));

// 4. UTF-16/UTF-8 offset mapping
const unicodeSample='Prefix 中文測試😀 '.repeat(200);
const offsetBench=bench(500,50,()=>{
 const b=utf16ToUtf8Offset(unicodeSample,100);
 utf8ToUtf16Offset(unicodeSample,b);
});

const memEnd=process.memoryUsage().heapUsed;
const report={
 report:'CODE-EDITOR-PERF-V1',
 timestamp_utc:new Date().toISOString(),
 environment:{
  node_version:process.version,
  platform:process.platform,
  arch:process.arch,
  cpus:os.cpus().length,
  cpu_model:os.cpus()[0]?.model||'unknown',
  total_memory_bytes:os.totalmem(),
 },
 policy:CODE_EDITOR_POLICY,
 measured:{
  classify_and_lang:classifyBench,
  unicode_offset_roundtrip:offsetBench,
  patch_vs_full_1mib:{
   patch_bytes:patchInfo.insertBytes.byteLength,
   full_bytes:oneMiBBytes.byteLength,
   patch:patchBench,
   full_write:fullWriteBench,
  },
  size_matrix:sizeMatrix,
  heap_delta_bytes:Math.max(0,memEnd-memStart),
 },
 not_measured:[
  'Cloudflare Worker production CPU ms',
  'Neon production CU-hours and query latency',
  'Physical Android IME latency',
  'Production network RTT',
 ],
};
console.log(JSON.stringify(report,null,2));
