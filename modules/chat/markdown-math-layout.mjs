// Reflow native MathML only, not the source document. Nested mathematical
// structures are atomic: never split a fraction, matrix, radical or fence.
import {RENDER_POLICY} from '../core/ai-main-core.mjs';
const breaks=new Set(['=','≠','≈','≃','≅','≡','≤','≥','<','>','∈','∉','→','⇒','⇔','↔','+','−','-','±','∓']);
const opening=new Set(['(','[','{','⟨','⌊','⌈']);
const closing=new Set([')',']','}','⟩','⌋','⌉']);
function segments(math){
 const semantics=math.querySelector('semantics'),row=semantics?.firstElementChild;
 if(row?.localName!=='mrow'||row.children.length>RENDER_POLICY.markdownMathReflowNodes)return [math.cloneNode(true)];
 const groups=[];let start=0,depth=0,previous='';
 for(const [i,node] of Array.from(row.children).entries()){
  const op=node.localName==='mo'?node.textContent.trim():'';
  if(opening.has(op))depth++;
  else if(closing.has(op))depth=Math.max(0,depth-1);
  if(!depth&&i>start&&breaks.has(op)&&!breaks.has(previous)){
   groups.push([start,i]);start=i;
  }
  previous=op;
 }
 if(!groups.length)return [math.cloneNode(true)];
 groups.push([start,row.children.length]);
 return groups.map(([a,b])=>{
  const part=math.cloneNode(false),inner=row.cloneNode(false);
  part.removeAttribute('display');
  inner.append(...Array.from(row.children).slice(a,b).map(node=>node.cloneNode(true)));
  part.append(inner);return part;
 });
}
export function createMarkdownMathLayout(preview){
 const doc=preview.ownerDocument;
 const fontsAbort=new AbortController();
 let records=[],frame=0,epoch=0,active=false;
 const metrics=node=>{
  const style=getComputedStyle(node);
  return node.clientWidth-parseFloat(style.paddingLeft||0)-parseFloat(style.paddingRight||0);
 };
 const widthFor=r=>{
  if(r.block){
   const suffix=r.line.querySelector('.md-math-punctuation');
   return metrics(r.block)-(suffix?suffix.offsetWidth+6:0);
  }
  const container=r.current.closest('p,li,td,th,blockquote,h1,h2,h3,h4,h5,h6');
  return Math.min(metrics(preview),container?metrics(container):Infinity);
 };
 function layout(r,width,font){
  if(r.width===width&&r.font===font)return;
  r.width=width;r.font=font;
  const probe=doc.createElement('span');probe.className='mdv-math-probe';
  probe.style.fontSize=font+'px';
  const visualScale=preview.offsetWidth?preview.getBoundingClientRect().width/preview.offsetWidth:1;
  const whole=r.math.cloneNode(true);
  whole.removeAttribute('display');
  probe.append(whole);preview.append(probe);
  try{
   if(whole.getBoundingClientRect().width/visualScale<=width){
    if(r.current!==r.math){r.current.replaceWith(r.math);r.current=r.math}
    return;
   }
   const flow=doc.createElement('span');flow.className='mdv-math-flow';
   flow.style.maxInlineSize=width+'px';
   for(const math of segments(r.math)){
    const part=doc.createElement('span');part.className='mdv-math-part';
    math.removeAttribute('display');part.append(math);probe.replaceChildren(part);
    const rect=math.getBoundingClientRect(),box={width:rect.width/visualScale,height:rect.height/visualScale};
    if(box.width>width){
     // CSS/MathML minimum script size can prevent font-size from scaling
     // matrices linearly. Use the measured typeset box instead.
     const scale=(width-4)/box.width;
     part.classList.add('mdv-math-scaled');
     part.style.inlineSize=width+'px';
     part.style.blockSize=Math.ceil(box.height*scale+4)+'px';
     math.style.transform='scale('+scale+')';
    }
    flow.append(part);
   }
   r.current.replaceWith(flow);r.current=flow;
  }finally{probe.remove()}
 }
 function schedule(){
  if(!active||frame)return;
  const token=++epoch;
  let index=0;
  function batch(){
   frame=0;
   if(token!==epoch||!active||!preview.clientWidth)return;
   const limit=Math.min(records.length,index+RENDER_POLICY.markdownMathReflowBatch);
   for(;index<limit;index++){
    const r=records[index];if(!r.current.isConnected)continue;
    const width=Math.floor(widthFor(r))-1;
    if(width>8){
     const host=r.line||r.current.parentElement;
     layout(r,width,parseFloat(getComputedStyle(host).fontSize)*(r.block?1.1:1));
    }
   }
   if(index<records.length)frame=requestAnimationFrame(batch);
  }
  frame=requestAnimationFrame(batch);
 }
 function refresh(){
  cancelAnimationFrame(frame);frame=0;epoch++;active=true;
  records=[...preview.querySelectorAll('math')].map(math=>{
   const line=math.closest('.md-math-line');return {math,current:math,line,block:line?.closest('.md-math-block')};
  });
  schedule();
 }
 function clear(){cancelAnimationFrame(frame);frame=0;epoch++;active=false;records=[]}
 const observer=new ResizeObserver(schedule);observer.observe(preview);
 doc.fonts?.addEventListener('loadingdone',()=>{for(const r of records)r.width=null;schedule()},{signal:fontsAbort.signal});
 return {refresh,schedule,clear,dispose(){clear();observer.disconnect();fontsAbort.abort()}};
}
