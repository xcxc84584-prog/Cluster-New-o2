import {analyzePdf} from './pdf-analysis.mjs';
// Rendering lives in a disposable worker. Verify real PDF page structure before commit.
export async function renderPdf({text,name,style,format,signal,progress,guard,maxBytes}){
 const fail=code=>Object.assign(Error(code),{artifactCode:code});
 guard();
 const worker=new Worker(new URL('../artifact/pdf-worker.mjs',import.meta.url),{type:'module'});
 let result;
 try{
  result=await new Promise((resolve,reject)=>{
   let timer,deadline,settled=false;
   const done=(fn,value)=>{if(settled)return;settled=true;clearInterval(timer);clearTimeout(deadline);signal?.removeEventListener('abort',abort);fn(value)};
   const abort=()=>done(reject,fail('ARTIFACT_CANCELLED'));
   signal?.addEventListener('abort',abort,{once:true});
   deadline=setTimeout(()=>done(reject,fail('PDF_RENDER_TIMEOUT')),120000);
   timer=setInterval(()=>{try{guard()}catch(e){done(reject,e)}},300);
   worker.onmessage=({data})=>{try{guard();if(data.phase)progress?.(data.phase,data.done,data.total);else if(data.error)done(reject,Object.assign(fail(data.error),{diagnostic:data.error==='PDF_TYPST_COMPILE_FAILED'&&typeof data.diagnostic==='string'?data.diagnostic.slice(0,512):undefined}));else done(resolve,data)}catch(e){done(reject,e)}};
   worker.onerror=()=>done(reject,fail('PDF_WORKER_LOAD_FAILED'));
   worker.postMessage({text,name,style,format,maxBytes});if(signal?.aborted)abort();
  });
 }finally{worker.terminate()}
 guard();let analysis;try{analysis=await analyzePdf(result.bytes.slice(),{guard,signal,progress,allText:true})}catch(e){guard();throw e?.artifactCode?e:fail('PDF_VISUAL_CHECK_FAILED')}
 return {...result,...analysis,engine:'typst-wasm'};
}
