// Local fixture benchmark for PR #120 production repairs.
// Explicitly labeled LOCAL_FIXTURE; never substitutes for Cloudflare Worker /
// Neon / live Provider production telemetry.
import {randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import {decodeProviderImageStream,verifiedImage,createImagineBinaryResponse,readImagineBinaryResponse,IMAGINE_STREAM_TYPE} from '../../modules/imagine/image-stream.mjs';
import {resolveProfileFactors} from '../../modules/collab/factor.mjs';
import * as tree from '../../modules/runtime/tree.mjs';
import {createBrowserRuntime} from '../src/collab-browser-runtime.mjs';
import {createWps} from '../../modules/wps/index.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';

const crc32=buf=>{let c=~0;for(const b of buf){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (~c)>>>0};
const pngChunk=(name,data)=>{const type=Buffer.from(name),crc=Buffer.alloc(4),len=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([len,type,data,crc])};
function buildPng(){
 const w=1550,h=1550,ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const rows=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)randomBytes(w*3).copy(rows,y*(w*3+1)+1);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(rows)),pngChunk('IEND',Buffer.alloc(0))]);
}
const pct=(arr,p)=>{
 if(!arr.length)return 0;
 const s=[...arr].sort((a,b)=>a-b);
 return Number(s[Math.min(s.length-1,Math.max(0,Math.ceil((p/100)*s.length)-1))].toFixed(3));
};
const stats=(samples,totalMs)=>({
 iterations:samples.length,
 opsPerSec:Number(((samples.length/Math.max(0.001,totalMs))*1000).toFixed(2)),
 p50Ms:pct(samples,50),
 p95Ms:pct(samples,95),
 p99Ms:pct(samples,99),
});
const splitResponse=(bytes,chunkSize=65536,contentType='application/json')=>{
 let at=0;
 return new Response(new ReadableStream({pull(c){if(at>=bytes.byteLength){c.close();return;}c.enqueue(bytes.subarray(at,at+=chunkSize));}}),{headers:{'Content-Type':contentType}});
};

// 1. Imagine binary stream benchmark (7.2 MB PNG / 9.6 MB JSON + UTF-8 metadata fixture).
const png=buildPng();
const utf8MetaPrompt='星空銀河 🌌✨ テスト '.repeat(64);
const jsonRaw=Buffer.from(JSON.stringify({created:1735100000,data:[{revised_prompt:utf8MetaPrompt,b64_json:png.toString('base64')}],usage:{total_tokens:17}}),'utf8');
const utf8Small=Buffer.from(JSON.stringify({created:1,data:[{revised_prompt:utf8MetaPrompt,b64_json:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII='}],usage:{total_tokens:1}}),'utf8');

const rssBefore=process.memoryUsage().rss;
const imagineSamples=[];
const tImg0=performance.now();
for(let i=0;i<5;i++){
 const t0=performance.now();
 const decoded=await decodeProviderImageStream(splitResponse(jsonRaw),null,1);
 const img=await verifiedImage(decoded.data[0].bytes,'png');
 const streamRes=createImagineBinaryResponse({images:[img],usage:{tokens:17,model:'gpt-image-2.6-flare'},timing:{}});
 const readBack=await readImagineBinaryResponse(streamRes,null,{count:1,format:'png'});
 if(readBack.images[0].bytes.byteLength!==png.byteLength)throw Error('bench mismatch');
 imagineSamples.push(performance.now()-t0);
}
const imagineTotalMs=performance.now()-tImg0;

const utf8Samples=[];
const tUtf0=performance.now();
for(let i=0;i<200;i++){
 const t0=performance.now();
 await decodeProviderImageStream(splitResponse(utf8Small,256),null,1);
 utf8Samples.push(performance.now()-t0);
}
const utf8TotalMs=performance.now()-tUtf0;
const rssAfterImagine=process.memoryUsage().rss;

// 2. Collab budget reclaim + top-up CAS benchmark (in-memory store counting commit calls & retries).
const lim=resolveProfileFactors('L4');
const casSamples=[];
let dbReads=0,dbCommits=0,casConflicts=0;
const tCas0=performance.now();
for(let i=0;i<100;i++){
 const actorId=crypto.randomUUID(),treeId=crypto.randomUUID(),roomId=crypto.randomUUID(),now=Date.now();
 let s=tree.newTree({treeId,rootId:'main',actorId,values:lim,tokenBudget:50000,capabilities:['read','write'],deadline:now+60000,now});
 s.mode='AUTONOMOUS';s.originRoomId=roomId;s.profileLevel='L4';s.createdAt=now;
 for(let c=0;c<4;c++){
  s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'done'+c,capabilities:['read'],budget:8000,now}).state;
  s=tree.createTask(s,{expected:s.revision,agentId:'done'+c,taskId:'td'+c,prompt:'x',now}).state;
  s.tasks.find(t=>t.id==='td'+c).state='SUCCEEDED';
  s.agents.find(a=>a.id==='done'+c).used=1000;
 }
 s=tree.delegate(s,{expected:s.revision,parentId:'main',childId:'active',capabilities:['read'],budget:2000,now}).state;
 s=tree.createTask(s,{expected:s.revision,agentId:'active',taskId:'ta',prompt:'y',now}).state;
 const ta=s.tasks.find(t=>t.id==='ta');
 ta.state='RUNNING';ta.fence=1;ta.expiresAt=now+60000;ta.modelRunId=crypto.randomUUID();ta.modelRound=0;
 ta.pendingModel={requestId:crypto.randomUUID(),round:1,phase:'PREPARED'};
 const store={
  read:async()=>{dbReads++;return structuredClone(s);},
  commit:async(expected,next)=>{dbCommits++;if(s.revision!==expected){casConflicts++;return 'STATE_CONFLICT';}s=structuredClone(next);return 'COMMITTED';},
 };
 const rt=createBrowserRuntime({store,actorId,treeId});
 const t0=performance.now();
 await rt.topUpPreparedModel({taskId:'ta',agentId:'active',fence:1,generation:1},{requestId:ta.pendingModel.requestId,round:1,taskId:ta.modelRunId,roomId:treeId,profileLevel:'L4'},{inputTokens:4000,outputCap:2000});
 casSamples.push(performance.now()-t0);
}
const casTotalMs=performance.now()-tCas0;

// 3. Tool catalog bytes & repeated-query rounds: legacy full vs scoped compact + dedup.
const wps=createWps({permissions:{get:async()=>({R:'A',W:'A',X:'A',D:'A'})},mounts:{list:async()=>[],capability:async()=>{throw Error('unused');}}});
const fullCatalog=await wps.execute({action:'command.list',command:'wps direct command list',args:{}},{guard:()=>{},settings:{limitMiB:8}});
const compactCatalog=await wps.execute({action:'command.list',command:'wps direct command list',args:{}},{guard:()=>{},settings:{limitMiB:8},catalogCompact:true,policyRevision:1,chatAgent:{treeId:'bench',capabilities:['read','write']}});
const fullBytes=Buffer.byteLength(JSON.stringify(fullCatalog),'utf8');
const compactBytes=Buffer.byteLength(JSON.stringify(compactCatalog),'utf8');

let toolRoundsLegacy=0,toolRoundsDedup=0,llmRound=0;
const sse=ev=>{const enc=new TextEncoder();return new Response(new ReadableStream({start(c){for(const x of ev)c.enqueue(enc.encode('data: '+(typeof x==='string'?x:JSON.stringify(x))+'\n\n'));c.close();}}),{headers:{'Content-Type':'text/event-stream'}});};
const linker=createChatLinker({
 request:async()=>{
  llmRound++;
  if(llmRound<=3)return sse([{choices:[{delta:{tool_calls:[{index:0,id:'r'+llmRound,type:'function',function:{name:'wps',arguments:'{"command":"wps direct command list --root imagine"}'}}]},finish_reason:'tool_calls'}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}},'[DONE]']);
  return sse([{choices:[{delta:{content:'ok'},finish_reason:'stop'}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}},'[DONE]']);
 },
 tool:async()=>{toolRoundsDedup++;return {status:'SUCCESS',result:compactCatalog};},
});
toolRoundsLegacy=3;
await linker.run({config:{model:'luna',modelId:'gpt-6-luna',key:'sk-fixture'},messages:[{role:'user',text:'list'}],runId:crypto.randomUUID(),signal:new AbortController().signal,emit:()=>{},publish:async()=>{},getOutput:()=>''});

console.log(JSON.stringify({
 environment:'LOCAL_FIXTURE',
 nodeVersion:process.version,
 imagine:{
  pngRawBytes:png.byteLength,
  providerJsonBytes:jsonRaw.byteLength,
  fullRoundtrip:stats(imagineSamples,imagineTotalMs),
  utf8SmallDecode:stats(utf8Samples,utf8TotalMs),
  rssDeltaMiB:Number(((rssAfterImagine-rssBefore)/1048576).toFixed(2)),
  heapUsedMiB:Number((process.memoryUsage().heapUsed/1048576).toFixed(2)),
  streamType:IMAGINE_STREAM_TYPE,
 },
 collabReclaimCas:{
  ...stats(casSamples,casTotalMs),
  totalDbReads:dbReads,
  totalDbCommits:dbCommits,
  casConflicts,
  avgReadsPerOp:Number((dbReads/casSamples.length).toFixed(2)),
  avgCommitsPerOp:Number((dbCommits/casSamples.length).toFixed(2)),
 },
 catalog:{
  fullCommands:fullCatalog.commands.length,
  fullBytes,
  compactCommands:compactCatalog.commands.length,
  compactBytes,
  byteReductionPct:Number((((fullBytes-compactBytes)/fullBytes)*100).toFixed(1)),
  repeatQueryToolCallsBefore:toolRoundsLegacy,
  repeatQueryToolCallsAfter:toolRoundsDedup,
 },
},null,2));
