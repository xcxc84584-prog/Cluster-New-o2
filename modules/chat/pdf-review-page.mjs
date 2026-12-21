import {PDF_VISION_POLICY as p,PDF_QUALITY_POLICY} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
export async function reviewPdfPage({size,page,read,guard,signal}){
 guard();
 if(signal?.aborted)throw fail('ARTIFACT_CANCELLED');
 if(!Number.isSafeInteger(size)||size<1||!Number.isSafeInteger(page)||page<1)throw fail('PDF_VISION_PAGE_UNAVAILABLE');
 const lib=await import('../pdfjs/pdf.min.mjs'),dir=new URL('../pdfjs/',import.meta.url).href;
 lib.GlobalWorkerOptions.workerSrc=dir+'pdf.worker.min.mjs';
 let loading,task,canvas,rangeFailure,expired=false;
 const stop=()=>{task?.cancel();if(loading)void loading.destroy().catch(()=>{})};
 const check=()=>{guard();if(signal?.aborted)throw fail('ARTIFACT_CANCELLED');if(expired)throw fail('PDF_VISION_TIMEOUT')};
 const timer=setTimeout(()=>{expired=true;stop()},p.timeoutMs);
 signal?.addEventListener('abort',stop,{once:true});
 try{
  check();
  const range=new class extends lib.PDFDataRangeTransport{
   requestDataRange(begin,end){
    void (async()=>{try{
     check();if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end>size||end<=begin||end-begin>p.maxRangeBytes)throw fail('PDF_VISION_IMAGE_LIMIT');
     const buffer=new Uint8Array(end-begin);
     for(let at=begin;at<end;){const next=Math.min(at+PDF_QUALITY_POLICY.rangeBytes,end);const chunk=await read(at,next);check();
      if(!(chunk instanceof Uint8Array)||chunk.byteLength!==next-at)throw fail('PDF_VISION_RENDER_FAILED');
      buffer.set(chunk,at-begin);at=next;}
     this.onDataRange(begin,buffer);
    }catch(error){rangeFailure=error;stop()}})();
   }
  }(size,new Uint8Array(),false);
  loading=lib.getDocument({range,rangeChunkSize:PDF_QUALITY_POLICY.rangeBytes,disableStream:true,disableAutoFetch:true,
   isEvalSupported:false,enableXfa:false,cMapUrl:dir+'cmaps/',cMapPacked:true,standardFontDataUrl:dir+'standard_fonts/'});
  const doc=await loading.promise;check();if(page>doc.numPages)throw fail('PDF_VISION_PAGE_UNAVAILABLE');
  const sheet=await doc.getPage(page),base=sheet.getViewport({scale:1});check();
  if(!Number.isFinite(base.width)||!Number.isFinite(base.height)||base.width<=0||base.height<=0)throw fail('PDF_VISION_RENDER_FAILED');
  const v=sheet.getViewport({scale:p.maxSide/Math.max(base.width,base.height)});
  canvas=document.createElement('canvas');canvas.width=Math.min(p.maxSide,Math.max(1,Math.ceil(v.width)));canvas.height=Math.min(p.maxSide,Math.max(1,Math.ceil(v.height)));
  task=sheet.render({canvas,canvasContext:canvas.getContext('2d'),viewport:v,background:'#ffffff'});
  await task.promise;task=null;check();
  const url=canvas.toDataURL('image/jpeg',.72),prefix='data:image/jpeg;base64,';
  if(!url.startsWith(prefix)||url.length-prefix.length>p.maxBase64Chars)throw fail('PDF_VISION_IMAGE_LIMIT');
  return url.slice(prefix.length);
 }catch(error){check();const cause=rangeFailure??error;throw cause?.artifactCode?cause:fail('PDF_VISION_RENDER_FAILED')}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);if(canvas)canvas.width=canvas.height=0;await loading?.destroy().catch(()=>{})}
}
