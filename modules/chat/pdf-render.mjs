import {analyzePdf} from './pdf-analysis.mjs';
import {PDF_COMPILER_POLICY as policy} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
let idle,idleTimer,active=0;
function takeIdle(){clearTimeout(idleTimer);const slot=idle;idle=null;return slot}
function recycle(slot){takeIdle()?.worker.terminate();idle=slot;idleTimer=setTimeout(()=>takeIdle()?.worker.terminate(),policy.idleMs)}
globalThis.addEventListener?.('pagehide',()=>takeIdle()?.worker.terminate());
export async function renderPdf({text,name,style,format,signal,progress,guard,maxBytes,level,observePdf}){
 guard();
 if(signal?.aborted)throw fail('ARTIFACT_CANCELLED');
 if(typeof text!=='string'||text.length>policy.sourceChars){observePdf?.('PDF_RESOURCE_BUDGET_EXCEEDED');throw fail('ARTIFACT_TOO_LARGE')}
 // Only engine and fonts are cached; compose constructs a clean compiler each task.
 const desktop=(globalThis.navigator?.deviceMemory??0)>=policy.desktopMemoryGiB&&globalThis.matchMedia?.('(pointer:fine)')?.matches;
 if(active>=(desktop?policy.desktopConcurrency:1)){observePdf?.('PDF_RESOURCE_BUDGET_EXCEEDED');throw fail('PDF_COMPILER_BUSY')}
 const reused=desktop&&takeIdle();
 const slot=reused||{worker:new Worker(new URL('../artifact/pdf-worker.mjs',import.meta.url),{type:'module'}),jobs:0};
 const {worker}=slot;
 active++;
 if(reused)observePdf?.('PDF_WORKER_REUSE');
 observePdf?.('PDF_COMPILE_START');
 let reusable=false,wasmLinearBytes=null;
 let result;
 try{
  result=await new Promise((resolve,reject)=>{
   let timer,deadline,settled=false;
   const done=(fn,value)=>{if(settled)return;settled=true;clearInterval(timer);clearTimeout(deadline);signal?.removeEventListener('abort',abort);globalThis.removeEventListener?.('pagehide',abort);fn(value)};
   const abort=()=>done(reject,fail('ARTIFACT_CANCELLED'));
   signal?.addEventListener('abort',abort,{once:true});
   globalThis.addEventListener?.('pagehide',abort,{once:true});
   deadline=setTimeout(()=>done(reject,fail('PDF_RENDER_TIMEOUT')),policy.deadlineMs);
   timer=setInterval(()=>{try{guard()}catch(e){done(reject,e)}},policy.guardIntervalMs);
   worker.onmessage=({data})=>{try{guard();if(Number.isSafeInteger(data.wasmLinearBytes)&&data.wasmLinearBytes>0)wasmLinearBytes=data.wasmLinearBytes;if(data.phase)progress?.(data.phase,data.done,data.total);else if(data.error)done(reject,Object.assign(fail(data.error),{diagnostic:data.error==='PDF_TYPST_COMPILE_FAILED'&&typeof data.diagnostic==='string'?data.diagnostic.slice(0,512):undefined}));else done(resolve,data)}catch(e){done(reject,e)}};
   worker.onerror=()=>done(reject,fail('PDF_WORKER_LOAD_FAILED'));
   worker.onmessageerror=()=>done(reject,fail('PDF_WORKER_LOAD_FAILED'));
   try{worker.postMessage({text,name,style,format,maxBytes})}catch(e){done(reject,e)}
   if(signal?.aborted)abort();
  });
  reusable=true;
 }catch(e){reusable=e?.artifactCode==='PDF_TYPST_COMPILE_FAILED';if(e?.artifactCode==='ARTIFACT_TOO_LARGE')observePdf?.('PDF_RESOURCE_BUDGET_EXCEEDED');throw e}
 finally{
  observePdf?.('PDF_COMPILE_END',wasmLinearBytes);
  active--;worker.onmessage=worker.onerror=worker.onmessageerror=null;
  // The allocator may keep its historical high-water mark after a job.
  // Refuse to park a large or unmeasurable live WASM heap between jobs.
  const fitsIdle=wasmLinearBytes!==null&&wasmLinearBytes<=policy.idleWasmBytes;
  if(desktop&&reusable&&!fitsIdle)observePdf?.('PDF_RESOURCE_BUDGET_EXCEEDED');
  if(desktop&&reusable&&fitsIdle&&++slot.jobs<policy.maxJobs&&!signal?.aborted)recycle(slot);else{worker.terminate();observePdf?.('PDF_WORKER_RELEASE')}
 }
 guard();observePdf?.('PDF_QUALITY_ANALYZE');progress?.('VISUAL_CHECK');
 let analysis;try{analysis=await analyzePdf(result.bytes,{guard,signal,progress,allText:true,level,retainBytes:true})}catch(e){guard();throw e?.artifactCode?e:fail('PDF_VISUAL_CHECK_FAILED')}
 return {...result,...analysis,engine:'typst-wasm'};
}
