import '../pdfkit/pdfkit.standalone.js';
import {composePdf} from './pdf-compose.mjs';
let busy=false;
self.onmessage=async({data})=>{
 if(busy)return;busy=true;
 try{
  const response=await fetch(new URL('../pdfkit/NotoSansCJK-Regular.ttc',import.meta.url));
  if(!response.ok)throw Object.assign(Error('PDF_FONT_UNAVAILABLE'),{artifactCode:'PDF_FONT_UNAVAILABLE'});
  const font=await response.arrayBuffer();
  const result=await composePdf(self.PDFDocument,{...data,font,progress:(phase,done,total)=>self.postMessage({phase,done,total})});
  self.postMessage({bytes:result.bytes,pages:result.pages},[result.bytes.buffer]);
 }catch(e){self.postMessage({error:e?.artifactCode||'PDF_RENDER_FAILED'})}
};
