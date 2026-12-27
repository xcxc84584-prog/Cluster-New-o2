// Synthetic local CPU benchmark of provider parsing + downstream JSON/UTF-8
// serialization only; excludes network, database, provider latency and Worker
// scheduler. Run: node scripts/bench-chat-provider-stream.mjs
import {createProviderSseDecoder} from '../../modules/chat/provider-sse.mjs';
import {CHAT_POLICY} from '../../modules/core/ai-profile.mjs';
const encoder=new TextEncoder(),deltas=['this',' is',' a',' test','。','\n','測試','🌌'];
const frame=text=>encoder.encode('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n');
const createChunks=count=>{
 const payload=Array.from({length:count},(_,i)=>'data: '+JSON.stringify({type:'response.output_text.delta',delta:deltas[i%deltas.length]})+'\n\n').join('');
 const bytes=encoder.encode(payload),chunks=[];
 for(let i=0;i<bytes.length;i+=4096)chunks.push(bytes.subarray(i,i+4096));
 return chunks;
};
function before(chunks){
 let buf='',frames=0,bytes=0;const d=new TextDecoder();
 for(const chunk of chunks){buf+=d.decode(chunk,{stream:true});let i;
  while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!line.startsWith('data:'))continue;
   const e=JSON.parse(line.slice(5).trim());const b=frame(e.delta);frames++;bytes+=b.byteLength;
  }
 }
 return {frames,bytes};
}
function after(chunks){
 let frames=0,bytes=0,parts=[],n=0;
 const flush=()=>{if(n){const b=frame(parts.join(''));frames++;bytes+=b.byteLength;parts=[];n=0}};
 const d=createProviderSseDecoder({maxEventBytes:CHAT_POLICY.maxProviderEventBytes,maxStreamBytes:CHAT_POLICY.maxProviderStreamBytes,onEvent:e=>{parts.push(e.delta);n+=e.delta.length;if(n>=16384)flush()}});
 // Conservatively flush per 4KB transport chunk; production also batches
 // consecutive chunks within its 20ms visible-text window.
 for(const chunk of chunks){d.push(chunk);flush()}
 d.finish();flush();return {frames,bytes};
}
const median=v=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)];
for(const count of [10000,50000]){
 const chunks=createChunks(count);before(chunks);after(chunks);const result={count,transportBytes:chunks.reduce((n,b)=>n+b.byteLength,0),chunks:chunks.length};
 for(const [name,fn] of [['before',before],['after',after]]){
  const cpu=[],wall=[];let output;
  for(let i=0;i<9;i++){const t=performance.now(),start=process.cpuUsage();output=fn(chunks);const diff=process.cpuUsage(start);cpu.push((diff.user+diff.system)/1000);wall.push(performance.now()-t);}
  result[name]={cpuMsMedian:median(cpu),wallMsMedian:median(wall),...output};
 }
 result.cpuRatio=result.before.cpuMsMedian/result.after.cpuMsMedian;
 console.log(JSON.stringify(result));
}
