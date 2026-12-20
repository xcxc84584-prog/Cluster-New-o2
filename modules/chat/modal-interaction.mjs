// One pointer lifecycle for stacked Chat dialogs and nested attachment actions.
import {INTERACTION_POLICY as policy} from '../core/ai-main-core.mjs';
export function createModalInteraction(doc=document,onReject){
 const abort=new AbortController(),signal=abort.signal,stack=[];
 let press=null,suppressed=null,lastRejection=-Infinity;
 const states=new WeakMap(),localDownloads=new WeakSet();
 const top=()=>stack.findLast(d=>d.open)||null;
 const observer=new MutationObserver(records=>{
  for(const {target:d} of records){
   if(d.tagName!=='DIALOG')continue;
   const at=stack.lastIndexOf(d);
   if(d.open&&at===-1){stack.push(d);states.set(d,press?.fired?'WAIT_RELEASE':'ACTIVE')}
   else if(!d.open&&at!==-1){stack.splice(at,1);states.set(d,'CLOSED')}
  }
 });
 observer.observe(doc.documentElement,{attributes:true,attributeFilter:['open'],subtree:true});
 const stop=()=>{if(press)clearTimeout(press.timer)};
 function cancel(){stop();if(press)suppressed=press;press=null}
 const listen=(name,fn)=>doc.addEventListener(name,fn,{capture:true,signal});
 listen('pointerdown',e=>{
  if(press){if(e.pointerId===press.id&&e.isPrimary)finish(e);else{stop();press.invalid=true;return}}
  suppressed=null;
  const modal=top();
  if(modal&&(!modal.contains(e.target)||states.get(modal)==='PROCESSING'))block(e);
 });
 listen('pointermove',e=>{
  if(press?.id===e.pointerId&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>policy.movePx){stop();press.invalid=true}
 });
 function activateWaiting(){for(const d of stack)if(states.get(d)==='WAIT_RELEASE')states.set(d,'ACTIVE')}
 function finish(e){
  if(press?.id!==e.pointerId)return;
  if(e.type==='pointercancel'||press.invalid||press.fired)suppressed=press;
  stop();press=null;activateWaiting();
 }
 for(const name of ['pointerup','pointercancel']){
  listen(name,finish);
  // The workspace may resize its iframe when promoting a dialog. A release
  // retargeted to the same-origin parent must also unlock this modal.
  try{const parent=doc.defaultView?.parent;if(parent&&parent!==doc.defaultView)parent.document.addEventListener(name,finish,{capture:true,signal})}catch{}
 }
 listen('cancel',e=>{if(['WAIT_RELEASE','PROCESSING'].includes(states.get(e.target)))block(e)});
 function block(e){
  e.preventDefault();e.stopImmediatePropagation();
  const now=performance.now();
  if(now-lastRejection>=policy.auditIntervalMs){lastRejection=now;try{onReject?.()}catch{}}
 }
 listen('click',e=>{
  if(!e.isTrusted&&localDownloads.delete(e.target))return;
  const modal=top();
  if((press?.fired||suppressed)&&e.detail!==0){suppressed=null;block(e);return}
  if(modal&&(!modal.contains(e.target)||['WAIT_RELEASE','PROCESSING'].includes(states.get(modal))))block(e);
 });
 doc.defaultView?.addEventListener('blur',()=>{cancel();activateWaiting()},{signal});
 doc.addEventListener('visibilitychange',()=>{if(doc.hidden){cancel();activateWaiting()}},{signal});
 function bind(el,{hold,allow=()=>true}){
  el.addEventListener('pointerdown',e=>{
   if(press||!e.isPrimary||e.button!==0||!allow(e))return;
   const state=press={id:e.pointerId,x:e.clientX,y:e.clientY,el};
   state.timer=setTimeout(()=>{if(press!==state||state.invalid||!el.isConnected)return;state.fired=true;hold()},policy.holdMs);
  });
  el.addEventListener('contextmenu',e=>{
   if(!allow(e))return;
   e.preventDefault();e.stopPropagation();
   if(press){if(press.fired||press.invalid)return;stop();press.fired=true}
   hold();
  });
 }
 function open(dialog){
  if(dialog.open)return;
  states.set(dialog,'OPENING');dialog.showModal();stack.push(dialog);
  states.set(dialog,press?.fired?'WAIT_RELEASE':'ACTIVE');
  dialog.addEventListener('close',()=>{if(dialog.open)return;const at=stack.lastIndexOf(dialog);if(at!==-1)stack.splice(at,1);states.set(dialog,'CLOSED')},{once:true});
 }
 async function process(dialog,fn){
  if(states.get(dialog)!=='ACTIVE')return;
  states.set(dialog,'PROCESSING');
  try{return await fn()}finally{if(dialog.open)states.set(dialog,'ACTIVE')}
 }
 function clickDownload(link){
  if(link.tagName!=='A'||!link.hasAttribute('download')||!link.href.startsWith('blob:'))throw new TypeError('INVALID_LOCAL_DOWNLOAD');
  localDownloads.add(link);
  try{link.click()}finally{localDownloads.delete(link)}
 }
 return {bind,open,process,clickDownload,dispose(){cancel();observer.disconnect();abort.abort()}};
}


// Prefer one row. Otherwise use the widest exact factor that fits, never a
// short last row, and keep button ordering and keyboard traversal unchanged.
export function observeActionGrid(grid){
 function layout(){
  const real=grid.childElementCount,width=grid.clientWidth;
  if(real===0||!width)return;
  const gap=parseFloat(getComputedStyle(grid).columnGap)||0;
  let cols=Math.min(real,Math.max(1,Math.floor((width+gap)/(policy.actionMinWidth+gap))));
  while(real%cols!==0)cols--;
  grid.style.setProperty('--op-count',String(cols));
 }
 const size=new ResizeObserver(layout);size.observe(grid);
 const structure=new MutationObserver(layout);structure.observe(grid,{childList:true});
 return ()=>{size.disconnect();structure.disconnect()};
}
