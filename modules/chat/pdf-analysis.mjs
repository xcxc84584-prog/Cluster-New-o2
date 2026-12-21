import {sha256} from '../stream/vendor/sha256.mjs';
import {QUALITY_POLICY,qualityPlan,textLayout,rasterLayout,qualityReport} from '../artifact/pdf-quality.mjs';
import {RENDER_POLICY} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
const canvasFor=(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c};
export async function analyzePdf(bytes,{guard=()=>{},signal,progress=()=>{},allText=false,level,retainBytes=false,budgetMs=QUALITY_POLICY.timeoutMs}={}){
 guard();const lib=await import('../pdfjs/pdf.min.mjs'),dir=new URL('../pdfjs/',import.meta.url).href;
 lib.GlobalWorkerOptions.workerSrc=dir+'pdf.worker.min.mjs';
 let loading,renderTask,interruption=null,doc,plan,selected=[],rows=[];
 const fingerprint=sha256.create(),encoder=new TextEncoder();
 let seenText=false,pendingSpace=false;
 const fingerprintText=items=>{
  for(const item of items){
   if(typeof item.str!=='string')continue;
   const compact=item.str.normalize('NFC').replace(/\s+/gu,' '),body=compact.trim();
   if(body){
    const prefix=seenText&&(pendingSpace||compact.startsWith(' '))?' ':'';
    fingerprint.update(encoder.encode(prefix+body));seenText=true;
    pendingSpace=compact.endsWith(' ');
   }else if(compact)pendingSpace=true;
   if(item.hasEOL)pendingSpace=true;
  }
  pendingSpace=true; // Page breaks are layout whitespace, not a missing separator.
 };
 const stop=()=>{
  renderTask?.cancel();
  if(loading)void loading.destroy().catch(()=>{});
 };
 const abort=()=>{interruption=fail('ARTIFACT_CANCELLED');stop()};
 const check=()=>{guard();if(signal?.aborted)throw fail('ARTIFACT_CANCELLED');if(interruption)throw interruption};
 check();
 const source=retainBytes?{range:new class extends lib.PDFDataRangeTransport{
  requestDataRange(begin,end){try{check();this.onDataRange(begin,bytes.slice(begin,end));}catch(e){interruption=e;stop()}}
 }(bytes.byteLength,new Uint8Array(0),false),rangeChunkSize:QUALITY_POLICY.rangeBytes,disableStream:true,disableAutoFetch:true}:{data:bytes};
 loading=lib.getDocument({...source,isEvalSupported:false,enableXfa:false,cMapUrl:dir+'cmaps/',cMapPacked:true,standardFontDataUrl:dir+'standard_fonts/'});
 signal?.addEventListener('abort',abort,{once:true});
 const budget=Number.isFinite(budgetMs)?Math.max(0,Math.min(budgetMs,QUALITY_POLICY.timeoutMs)):QUALITY_POLICY.timeoutMs;
 const timer=setTimeout(()=>{interruption=fail('PDF_ANALYSIS_TIMEOUT');stop()},budget);
 const report=timedOut=>qualityReport(rows,doc.numPages,plan.raster,plan.level,{textPlanned:selected.length,timedOut});
 try{
  doc=await loading.promise;check();if(doc.numPages<1||doc.numPages>RENDER_POLICY.pdfMaxPages)throw fail('PDF_PAGE_LIMIT');
  plan=qualityPlan(level,doc.numPages);
  const rasterSet=new Set(plan.raster);
  selected=plan.structural?[]:allText?Array.from({length:doc.numPages},(_,i)=>i+1):plan.raster.length?plan.raster:qualityPlan(undefined,doc.numPages).raster;
  for(const i of selected){
   check();const page=await doc.getPage(i);
   try{
    const vp=page.getViewport({scale:1}),content=await page.getTextContent();check();
    if(allText)fingerprintText(content.items);
    const layout=textLayout(content.items,vp,lib.Util.transform,plan),row={page:i,width:Math.round(vp.width),height:Math.round(vp.height),...layout};
    rows.push(row);
    if(rasterSet.has(i)){
     const v=page.getViewport({scale:QUALITY_POLICY.rasterSide/Math.max(vp.width,vp.height)}),c=canvasFor(Math.ceil(v.width),Math.ceil(v.height)),ctx=c.getContext('2d',{willReadFrequently:true});
     try{
      renderTask=page.render({canvas:c,canvasContext:ctx,viewport:v,background:'#ffffff'});
      await renderTask.promise;check();row.raster=rasterLayout(ctx.getImageData(0,0,c.width,c.height));
     }finally{renderTask=null;c.width=c.height=0}
    }
    progress('VISUAL_CHECK',rows.length,selected.length);
   }finally{page.cleanup()}
  }
  check();
  const quality=report(false);
  if(allText&&seenText&&quality.coverage.text==='COMPLETE')quality.textFingerprint=fingerprint.hex();
  return {pages:doc.numPages,quality};
 }catch(error){
  guard();
  if(signal?.aborted)throw fail('ARTIFACT_CANCELLED');
  if(interruption?.artifactCode==='PDF_ANALYSIS_TIMEOUT'){
   if(plan)interruption.quality=report(true);
   throw interruption;
  }
  throw interruption??error;
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);await loading.destroy().catch(()=>{})}
}

export async function analyzeExample({bytes,name,guard,signal,progress}){
 guard();
 if(new TextDecoder().decode(bytes.subarray(0,5))==='%PDF-')return {kind:'pdf',...(await analyzePdf(bytes,{guard,signal,progress})).quality};
 // Browser-native raster formats only; no SVG/HTML execution or external resources.
 if(/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name)){
  const mime=({jpg:'jpeg',jpeg:'jpeg',png:'png',webp:'webp',gif:'gif',bmp:'bmp',avif:'avif'})[name.split('.').pop().toLowerCase()];
  const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/'+mime}),{resizeWidth:480,resizeHeight:480,resizeQuality:'medium'});
  try{guard();const h=Math.max(1,Math.min(480,bitmap.height)),c=canvasFor(480,h);try{const ctx=c.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bitmap,0,0,c.width,c.height);return {kind:'image',...rasterLayout(ctx.getImageData(0,0,c.width,c.height)),limitations:['FIRST_FRAME','RASTER_ONLY','NORMALIZED_SQUARE']}}finally{c.width=c.height=0}}finally{bitmap.close()}
 }
 if(/\.(md|markdown|typ|txt)$/i.test(name)){
  const s=new TextDecoder('utf-8',{fatal:true}).decode(bytes),lines=s.split('\n');
  return {kind:'source',lines:lines.length,headings:lines.filter(l=>/^\s*(?:#{1,6}|={1,6})\s/.test(l)).length,tableRows:lines.filter(l=>/^\s*\|/.test(l)).length,codeFences:lines.filter(l=>/^\s*```/.test(l)).length,limitations:['SOURCE_ONLY']};
 }
 return {kind:'unsupported',limitations:['NO_SAFE_RENDERER']};
}
