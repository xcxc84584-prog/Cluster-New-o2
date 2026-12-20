import {sha256} from '../stream/vendor/sha256.mjs';
import {QUALITY_POLICY,qualityPlan,textLayout,rasterLayout,qualityReport} from '../artifact/pdf-quality.mjs';
import {RENDER_POLICY} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
const canvasFor=(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c};
export async function analyzePdf(bytes,{guard=()=>{},signal,progress=()=>{},allText=false,level,retainBytes=false}={}){
 guard();const lib=await import('../pdfjs/pdf.min.mjs'),dir=new URL('../pdfjs/',import.meta.url).href;
 lib.GlobalWorkerOptions.workerSrc=dir+'pdf.worker.min.mjs';
 const source=retainBytes?{range:new class extends lib.PDFDataRangeTransport{
  requestDataRange(begin,end){try{guard();this.onDataRange(begin,bytes.slice(begin,end));}catch{stop();}}
 }(bytes.byteLength,new Uint8Array(0),false),rangeChunkSize:QUALITY_POLICY.rangeBytes,disableStream:true,disableAutoFetch:true}:{data:bytes};
 const loading=lib.getDocument({...source,isEvalSupported:false,enableXfa:false,cMapUrl:dir+'cmaps/',cMapPacked:true,standardFontDataUrl:dir+'standard_fonts/'});
 const stop=()=>void loading.destroy().catch(()=>{});
 signal?.addEventListener('abort',stop,{once:true});
 let timer=setTimeout(stop,QUALITY_POLICY.timeoutMs);
 try{
  const doc=await loading.promise;guard();if(doc.numPages<1||doc.numPages>RENDER_POLICY.pdfMaxPages)throw fail('PDF_PAGE_LIMIT');
  const plan=qualityPlan(level,doc.numPages),samples=plan.raster,set=new Set(samples),selected=plan.structural?[]:allText?Array.from({length:doc.numPages},(_,i)=>i+1):samples,rows=[],fingerprint=sha256.create(),encoder=new TextEncoder();
  for(const i of selected){
   guard();const page=await doc.getPage(i);
   try{
    const vp=page.getViewport({scale:1}),content=await page.getTextContent();
    if(allText)for(const item of content.items){if(item.str)fingerprint.update(encoder.encode(item.str.normalize('NFC').replace(/\s/gu,'')))}
    const layout=textLayout(content.items,vp,lib.Util.transform,plan),row={page:i,width:Math.round(vp.width),height:Math.round(vp.height),...layout};
    if(set.has(i)){
     const v=page.getViewport({scale:QUALITY_POLICY.rasterSide/Math.max(vp.width,vp.height)}),c=canvasFor(Math.ceil(v.width),Math.ceil(v.height)),ctx=c.getContext('2d',{willReadFrequently:true});
     try{const task=page.render({canvas:c,canvasContext:ctx,viewport:v,background:'#ffffff'});const cancel=()=>task.cancel();signal?.addEventListener('abort',cancel,{once:true});try{await task.promise;guard();row.raster=rasterLayout(ctx.getImageData(0,0,c.width,c.height))}finally{signal?.removeEventListener('abort',cancel)}}finally{c.width=c.height=0}
    }
    rows.push(row);progress('VISUAL_CHECK',rows.length,selected.length);
   }finally{page.cleanup()}
  }
  return {pages:doc.numPages,quality:{...qualityReport(rows,doc.numPages,samples,plan.level),...(allText&&!plan.structural?{textFingerprint:fingerprint.hex()}: {})}};
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);await loading.destroy().catch(()=>{})}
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
