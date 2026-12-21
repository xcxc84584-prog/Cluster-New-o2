// Keep viewer gestures off the browser's page zoom. Never rewrite the
// viewport meta or reset the user's native zoom on exit.
const bounded=s=>Math.max(1,Math.min(3,s));
const touchPair=touches=>{
 const [a,b]=Array.from(touches);
 return {x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,
  span:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
};
export function viewerZoom(dialog,{region,draw,anchor,onPinch,enabled=()=>true,pan=false}={}){
 dialog.dataset.localViewer='';
 const abort=new AbortController(),signal=abort.signal;
 let scale=1,pair=null,previousPair=null,initial=1,drag=null,mouse=null;
 function set(next,p=null,previous=p){
  if(!draw)return;
  next=bounded(next);
  const scroll=region(),rect=scroll?.getBoundingClientRect();
  const x=p&&rect?p.x-rect.left:(scroll?.clientWidth||0)/2;
  const y=p&&rect?p.y-rect.top:(scroll?.clientHeight||0)/2;
  const oldX=previous&&rect?previous.x-rect.left:x;
  const oldY=previous&&rect?previous.y-rect.top:y;
  const old=scale;
  const left=scroll?.scrollLeft||0,top=scroll?.scrollTop||0;
  const root=anchor?.(),origin=root?.getBoundingClientRect();
  scale=next;draw(scale);dialog.dataset.viewerScale=String(scale);
  if(root&&origin&&scroll&&rect){
   // Use the actual content origin, accounting for padding and centered layouts.
   const after=root.getBoundingClientRect();
   scroll.scrollLeft+=(oldX+rect.left-origin.left)*scale/old+after.left-(x+rect.left);
   scroll.scrollTop+=(oldY+rect.top-origin.top)*scale/old+after.top-(y+rect.top);
   return;
  }
  if(scroll){
   // Keep the document area under the gesture, including movement of the midpoint.
   // Text can reflow while zooming, so the anchor is approximate in Markdown.
   scroll.scrollLeft=(left+oldX)*scale/old-x;
   scroll.scrollTop=(top+oldY)*scale/old-y;
  }
 }
 const inside=e=>!pan||!!region()?.contains(e.target);
 function point(t){return {id:t.identifier,x:t.clientX,y:t.clientY}}
 function panBy(dx,dy){const el=region();if(el){el.scrollLeft-=dx;el.scrollTop-=dy;}}
 function finishPinch(){
  if(pair){pair=previousPair=null;onPinch?.(false);}
 }
 function reset(){pair=previousPair=null;initial=1;drag=mouse=null;scale=1;draw?.(1);delete dialog.dataset.viewerScale;}
 const touch={passive:false,signal};
 dialog.addEventListener('touchstart',e=>{
  if(!enabled()||!inside(e))return;
  if(e.touches.length<2){
   if(pan&&scale>1)drag=point(e.touches[0]);
   return;
  }
  if(e.cancelable)e.preventDefault();
  drag=null;
  if(draw&&!pair){pair=previousPair=touchPair(e.touches);initial=scale;onPinch?.(true);}
 },touch);
 dialog.addEventListener('touchmove',e=>{
  if(!enabled()||!inside(e))return;
  if(e.touches.length<2){
   if(pan&&scale>1&&drag&&e.touches.length){
    const next=point(e.touches[0]);
    if(e.cancelable)e.preventDefault();
    if(next.id===drag.id)panBy(next.x-drag.x,next.y-drag.y);
    drag=next;
   }
   return;
  }
  if(e.cancelable)e.preventDefault();
  if(pair){const next=touchPair(e.touches);set(initial*next.span/pair.span,next,previousPair);previousPair=next;}
 },touch);
 dialog.addEventListener('touchend',e=>{
  if(pan&&pair&&e.touches.length>=2){pair=previousPair=touchPair(e.touches);initial=scale;return;}
  finishPinch();
  drag=pan&&scale>1&&e.touches.length===1?point(e.touches[0]):null;
 },{signal});
 dialog.addEventListener('touchcancel',()=>{drag=null;finishPinch()},{signal});
 if(pan){
  dialog.addEventListener('pointerdown',e=>{
   if(e.pointerType!=='mouse'||e.button!==1||scale===1||!enabled()||!inside(e))return;
   e.preventDefault();dialog.setPointerCapture(e.pointerId);mouse={id:e.pointerId,x:e.clientX,y:e.clientY};
  },{signal});
  dialog.addEventListener('pointermove',e=>{
   if(mouse?.id!==e.pointerId)return;
   panBy(e.clientX-mouse.x,e.clientY-mouse.y);mouse={id:e.pointerId,x:e.clientX,y:e.clientY};
  },{signal});
  for(const name of ['pointerup','pointercancel','lostpointercapture'])dialog.addEventListener(name,e=>{if(mouse?.id===e.pointerId)mouse=null},{signal});
 }
 // WebKit exposes proprietary gesture events in addition to touch events.
 for(const event of ['gesturestart','gesturechange','gestureend'])dialog.addEventListener(event,e=>{if(enabled()&&inside(e))e.preventDefault()},{signal});
 dialog.addEventListener('wheel',e=>{
  if(!enabled()||!inside(e)||!(e.ctrlKey||e.metaKey)||e.defaultPrevented)return;
  e.preventDefault();
  set(scale*Math.exp(-e.deltaY*.002),{x:e.clientX,y:e.clientY});
 },{passive:false,signal});
 if(draw)dialog.addEventListener('keydown',e=>{
  if(!enabled()||e.isComposing||(!e.ctrlKey&&!e.metaKey&&e.target.closest('input,textarea,[contenteditable]')))return;
  const target={'+':scale*1.25,'=':scale*1.25,'-':scale/1.25,'0':1}[e.key];
  if(target!==undefined){e.preventDefault();set(target);}
 },{signal});
 dialog.addEventListener('close',()=>{if(!dialog.open)reset()},{signal});
 reset();
 return {reset,dispose(){reset();abort.abort();}};
}
