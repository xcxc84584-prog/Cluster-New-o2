// Bounded, deterministic document composition. Only declarative text is accepted:
// no HTML execution, remote resources, calls to arbitrary code, or template scripts.
import {RENDER_POLICY} from '../core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{artifactCode:code});
const palettes={academic:{accent:'#4B4380',ink:'#222432',muted:'#626575',soft:'#EFEDF7'},technical:{accent:'#18616A',ink:'#182B30',muted:'#53676A',soft:'#E9F3F3'},business:{accent:'#244E73',ink:'#182737',muted:'#5D6D7D',soft:'#EAF0F6'}};
const plain=s=>s.replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/`([^`]+)`/g,'$1');
function blocks(text){
 const out=[],lines=text.replace(/\r\n?/g,'\n').split('\n');let para=[],code=null;
 const flush=()=>{if(para.length){out.push({type:'p',text:plain(para.join(' '))});para=[]}};
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(/^\s*```/.test(line)){flush();if(code!==null){out.push({type:'code',text:code.join('\n')});code=null}else code=[];continue}
  if(code!==null){code.push(line);continue}
  if(!line.trim()){flush();continue}
  const h=/^(#{1,6})\s+(.+)$/.exec(line);if(h){flush();out.push({type:'h',level:h[1].length,text:plain(h[2])});continue}
  if(/^\s*\|.*\|\s*$/.test(line)&&/^\s*\|?[ :|\-]+\|?\s*$/.test(lines[i+1]||'')&&(lines[i+1]||'').includes('---')){
   flush();const row=s=>s.trim().replace(/^\||\|$/g,'').split('|').map(x=>plain(x.trim()));const rows=[row(line)];i++;
   while(i+1<lines.length&&/^\s*\|.*\|\s*$/.test(lines[i+1]))rows.push(row(lines[++i]));
   out.push({type:'table',rows});continue;
  }
  const list=/^\s*([-*+] |\d+\. )(.+)$/.exec(line);if(list){flush();out.push({type:'list',text:(/\d/.test(list[1])?list[1]:'• ')+plain(list[2])});continue}
  if(/^>\s?/.test(line)){flush();out.push({type:'quote',text:plain(line.replace(/^>\s?/,''))});continue}
  if(/^\s*---+\s*$/.test(line)){flush();out.push({type:'rule'});continue}
  para.push(line.trim());
 }
 flush();if(code!==null)throw fail('PDF_UNCLOSED_CODE');return out;
}
export async function composePdf(PDFDocument,{text,name,font,maxBytes,style='academic',progress=()=>{}}){
 if(!text?.trim())throw fail('PDF_EMPTY_SOURCE');
 if(!font)throw fail('PDF_FONT_UNAVAILABLE');
 const doc=new PDFDocument({size:'A4',autoFirstPage:false,bufferPages:false,margins:{top:56,bottom:56,left:52,right:52},info:{Title:name.replace(/\.pdf$/i,''),Creator:'Cluster'}});
 const parts=[];let size=0,pages=0,overflow=false;
 const finished=new Promise((resolve,reject)=>{doc.on('data',b=>{size+=b.length;if(size>maxBytes){overflow=true;return}parts.push(Uint8Array.from(b))});doc.on('error',reject);doc.on('end',resolve)});finished.catch(()=>{});
 const c=palettes[style]||palettes.academic,width=491;
 function glyphs(s){for(const ch of s){const cp=ch.codePointAt(0);if(cp<32||cp===0x200d||cp===0xfe0f)continue;if(!doc._font.font.hasGlyphForCodePoint(cp))throw fail('PDF_FONT_GLYPH_MISSING')}}
 let activeSize=11,activeColor=c.ink;
 function decorate(){
  if(++pages>RENDER_POLICY.pdfMaxPages)throw fail('PDF_PAGE_LIMIT');
  const y=doc.y,bottom=doc.page.margins.bottom;
  doc.save().strokeColor(c.accent).lineWidth(1.5).moveTo(52,39).lineTo(543,39).stroke().restore();
  // PDFKit normally generates a new page when text is below the content box.
  // Explicitly reserve the footer outside that box without changing body flow.
  doc.page.margins.bottom=0;
  try{doc.fillColor(c.muted).fontSize(8).text(String(pages),52,doc.page.height-34,{width,align:'right',lineBreak:false})}
  finally{doc.page.margins.bottom=bottom;doc.x=52;doc.y=y;doc.fontSize(activeSize).fillColor(activeColor)}
 }
 doc.addPage();doc.font(font,'NotoSansCJKtc-Regular');decorate();glyphs(text);
 doc.on('pageAdded',decorate);
 const set=(n,color)=>{activeSize=n;activeColor=color;doc.fontSize(n).fillColor(color)};
 const ensure=h=>{if(doc.y+h>doc.page.height-56)doc.addPage()};
 const gap=n=>{doc.y+=n};
 const textBlock=(s,n=11,color=c.ink,indent=0)=>{set(n,color);doc.text(s,52+indent,doc.y,{width:width-indent,lineGap:4});gap(8)};
 const rows=blocks(text);let index=0;
 for(const b of rows){
  if(overflow)throw fail('ARTIFACT_TOO_LARGE');
  if(b.type==='h'){const n=b.level===1?24:b.level===2?17:13;set(n,c.accent);ensure(Math.min(100,doc.heightOfString(b.text,{width})+30));gap(index?8:0);textBlock(b.text,n,c.accent);if(b.level===1){doc.strokeColor(c.accent).lineWidth(.7).moveTo(52,doc.y).lineTo(543,doc.y).stroke();gap(10)}}
  else if(b.type==='rule'){ensure(8);doc.strokeColor(c.muted).lineWidth(.4).moveTo(52,doc.y).lineTo(543,doc.y).stroke();gap(12)}
  else if(b.type==='code'){for(const line of b.text.split('\n'))textBlock(line||' ',9,c.muted,12)}
  else if(b.type==='quote')textBlock(b.text,11,c.accent,16);
  else if(b.type==='list')textBlock(b.text,11,c.ink,12);
  else if(b.type==='table'){
   const count=b.rows[0].length;if(count<1||count>12||b.rows.some(r=>r.length!==count))throw fail('PDF_TABLE_SCHEMA');
   const w=width/count;let header=true;
   function row(cells,head){set(9,head?c.accent:c.ink);const h=Math.max(...cells.map(s=>doc.heightOfString(s,{width:w-12,lineGap:2})))+12;
    if(h>doc.page.height-135)throw fail('PDF_TABLE_ROW_TOO_TALL');
    if(doc.y+h>doc.page.height-56){doc.addPage();if(!head)row(b.rows[0],true);if(doc.y+h>doc.page.height-56)throw fail('PDF_TABLE_ROW_TOO_TALL')}
    const y=doc.y;for(let j=0;j<count;j++){const x=52+j*w;doc.rect(x,y,w,h).fillAndStroke(head?c.soft:'#FFFFFF','#D6D9E0');set(9,head?c.accent:c.ink);doc.text(cells[j],x+6,y+6,{width:w-12,lineGap:2});}doc.x=52;doc.y=y+h;
   }
   for(const cells of b.rows){row(cells,header);header=false}gap(12);
  }else textBlock(b.text);
  progress('COMPOSING',++index,rows.length);
 }
 doc.end();await finished;if(overflow||size>maxBytes)throw fail('ARTIFACT_TOO_LARGE');
 const bytes=new Uint8Array(size);let at=0;for(const b of parts){bytes.set(b,at);at+=b.length}return {bytes,pages};
}
