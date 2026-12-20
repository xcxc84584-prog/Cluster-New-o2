import {sha256} from '../stream/vendor/sha256.mjs';
import {QUALITY_POLICY,samplePages,textLayout,rasterLayout,qualityReport} from '../artifact/pdf-quality.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
const canvasFor=(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c};
export async function analyzePdf(bytes,{guard=()=>{},signal,progress=()=>{},allText=false}={}){
 guard();const lib=await import('../pdfjs/pdf.min.mjs'),dir=new URL('../pdfjs/',import.meta.url).href;
 lib.GlobalWorkerOptions.workerSrc=dir+'pdf.worker.min.mjs';
 const loading=lib.getDocument({data:bytes,isEvalSupported:false,enableXfa:false,cMapUrl:dir+'cmaps/',cMapPacked:true,standardFontDataUrl:dir+'standard_fonts/'});
 const stop=()=>void loading.destroy().catch(()=>{});
 signal?.addEventListener('abort',stop,{once:true});
 let timer=setTimeout(stop,90000);
 try{
  const doc=await loading.promise;guard();if(doc.numPages<1||doc.numPages>2000)throw fail('PDF_PAGE_LIMIT');
  const samples=samplePages(doc.numPages),set=new Set(samples),selected=allText?Array.from({length:doc.numPages},(_,i)=>i+1):samples,rows=[],fingerprint=sha256.create();
  for(const i of selected){
   guard();const page=await doc.getPage(i);
   try{
    const vp=page.getViewport({scale:1}),content=await page.getTextContent();
    if(allText)for(const item of content.items){if(item.str)fingerprint.update(new TextEncoder().encode(item.str.normalize('NFC').replace(/\s/gu,'')))}
    const layout=textLayout(content.items,vp,lib.Util.transform),row={page:i,width:Math.round(vp.width),height:Math.round(vp.height),...layout};
    if(set.has(i)){
     const v=page.getViewport({scale:QUALITY_POLICY.rasterSide/Math.max(vp.width,vp.height)}),c=canvasFor(Math.ceil(v.width),Math.ceil(v.height)),ctx=c.getContext('2d',{willReadFrequently:true});
     try{const task=page.render({canvas:c,canvasContext:ctx,viewport:v,background:'#ffffff'});const cancel=()=>task.cancel();signal?.addEventListener('abort',cancel,{once:true});try{await task.promise;guard();row.raster=rasterLayout(ctx.getImageData(0,0,c.width,c.height))}finally{signal?.removeEventListener('abort',cancel)}}finally{c.width=c.height=0}
    }
    rows.push(row);progress('VISUAL_CHECK',rows.length,selected.length);
   }finally{page.cleanup()}
  }
  return {pages:doc.numPages,quality:{...qualityReport(rows,doc.numPages,samples),...(allText?{textFingerprint:fingerprint.hex()}: {})}};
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
