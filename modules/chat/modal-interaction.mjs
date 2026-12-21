// One pointer lifecycle for stacked Chat dialogs and nested attachment actions.
import {INTERACTION_POLICY as policy} from '../core/ai-main-core.mjs';
export function createModalInteraction(doc=document,onReject){
 const abort=new AbortController(),signal=abort.signal,stack=[];
 let press=null,suppressed=null,lastRejection=-Infinity;
 const states=new WeakMap(),localDownloads=new WeakSet();
 const setState=(dialog,state)=>{states.set(dialog,state);dialog.dataset.modalState=state};
 const top=()=>stack.findLast(d=>d.open)||null;
 const motion=new WeakMap(),closing=new Set();
 function animations(dialog){
  return (dialog.getAnimations?.()||[]).filter(animation=>{
   const duration=animation.effect?.getComputedTiming().endTime;
   return Number.isFinite(duration)&&animation.playState!=='finished'&&animation.playState!=='idle';
  });
 }
 function settle(dialog){
  if(dialog.open&&['OPENING','WAIT_RELEASE'].includes(states.get(dialog))&&!motion.has(dialog)){
   setState(dialog,press?.fired?'WAIT_RELEASE':'ACTIVE');
  }
 }
 function track(dialog,isOpen){
  const token={};motion.set(dialog,token);
  const finite=animations(dialog);
  const complete=()=>{
   if(motion.get(dialog)!==token)return;
   motion.delete(dialog);
   if(dialog.open)settle(dialog);
   else{setState(dialog,'CLOSED');closing.delete(dialog)}
  };
  if(finite.length){
   if(!isOpen)closing.add(dialog);
   void Promise.allSettled(finite.map(a=>a.finished)).then(complete);
  }else complete();
 }
 function register(dialog){
  closing.delete(dialog);setState(dialog,'OPENING');stack.push(dialog);track(dialog,true);
 }
 function unregister(dialog){
  const at=stack.lastIndexOf(dialog);if(at===-1)return;
  stack.splice(at,1);setState(dialog,'CLOSING');track(dialog,false);
 }
 const observer=new MutationObserver(records=>{
  for(const {target:d} of records){
   if(d.tagName!=='DIALOG')continue;
   if(d.open&&!stack.includes(d))register(d);
   else if(!d.open)unregister(d);
  }
 });
 observer.observe(doc.documentElement,{attributes:true,attributeFilter:['open'],subtree:true});
 const stop=()=>{if(press)clearTimeout(press.timer)};
 function cancel(){stop();if(press)suppressed=press;press=null}
 const listen=(name,fn)=>doc.addEventListener(name,fn,{capture:true,signal});
 listen('pointerdown',e=>{
  if(press){
   // An old touch can be cancelled or released outside a replaced subtree.
   // A new primary press of the same device is then the next gesture, not
   // another finger of the original one.
   if(e.isPrimary&&e.pointerType===press.type){cancel();activateWaiting()}
   else{stop();press.invalid=true;return}
  }
  suppressed=null;
  const modal=top();
  if(closing.size||modal&&(!modal.contains(e.target)||states.get(modal)==='PROCESSING'))block(e);
 });
 listen('pointermove',e=>{
  if(press?.id===e.pointerId&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>policy.movePx){stop();press.invalid=true}
 });
 function activateWaiting(){for(const d of stack)settle(d)}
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
 listen('cancel',e=>{if(['OPENING','WAIT_RELEASE','PROCESSING'].includes(states.get(e.target)))block(e)});
 function block(e){
  e.preventDefault();e.stopImmediatePropagation();
  const now=performance.now();
  if(now-lastRejection>=policy.auditIntervalMs){lastRejection=now;try{onReject?.()}catch{}}
 }
 listen('click',e=>{
  if(!e.isTrusted&&localDownloads.delete(e.target))return;
  const modal=top();
  if((press?.fired||suppressed)&&e.detail!==0){suppressed=null;block(e);return}
  if(closing.size||modal&&(!modal.contains(e.target)||['OPENING','WAIT_RELEASE','PROCESSING'].includes(states.get(modal))))block(e);
 });
 const release=()=>{cancel();activateWaiting()};
 doc.defaultView?.addEventListener('blur',release,{signal});
 doc.defaultView?.addEventListener('pagehide',release,{signal});
 listen('touchcancel',release);
 doc.addEventListener('visibilitychange',()=>{if(doc.hidden){cancel();activateWaiting()}},{signal});
 function bind(el,{hold,allow=()=>true,canHold=()=>true}){
  el.addEventListener('pointerdown',e=>{
   if(press||!e.isPrimary||e.button!==0||!allow(e))return;
   const state=press={id:e.pointerId,type:e.pointerType,x:e.clientX,y:e.clientY,el};
   if(canHold())state.timer=setTimeout(()=>{if(press!==state||state.invalid||!el.isConnected)return;state.fired=true;hold()},policy.holdMs);
  });
  for(const name of ['pointerup','pointercancel'])el.addEventListener(name,finish,{signal});
  el.addEventListener('contextmenu',e=>{
   if(!allow(e)||!canHold())return;
   e.preventDefault();e.stopPropagation();
   if(press){if(press.fired||press.invalid)return;stop();press.fired=true}
   hold();
  });
 }
 function open(dialog){
  if(dialog.open)return;
  dialog.showModal();if(!stack.includes(dialog))register(dialog);
  dialog.addEventListener('close',()=>{if(!dialog.open)unregister(dialog)},{once:true});

 }
 async function process(dialog,fn){
  if(states.get(dialog)!=='ACTIVE')return;
  setState(dialog,'PROCESSING');
  try{return await fn()}finally{if(dialog.open)setState(dialog,'ACTIVE')}
 }
 function clickDownload(link){
  if(link.tagName!=='A'||!link.hasAttribute('download')||!link.href.startsWith('blob:'))throw new TypeError('INVALID_LOCAL_DOWNLOAD');
  localDownloads.add(link);
  try{link.click()}finally{localDownloads.delete(link)}
 }
 return {bind,open,process,clickDownload,dispose(){cancel();observer.disconnect();abort.abort()}};
}


// Use the fewest rows that fit, distributing extras to the first rows.
export function actionRowSizes(count,capacity){
 const rows=Math.ceil(count/capacity);
 if(!rows)return [];
 const each=Math.floor(count/rows);
 return Array.from({length:rows},(_,i)=>each+Number(i<count%rows));
}

export function observeActionGrid(grid){
 let lastCount=-1,lastCapacity=0,first;
 function layout(){
  const width=grid.clientWidth,buttons=Array.from(grid.children);
  if(!width)return;
  const gap=parseFloat(getComputedStyle(grid).columnGap)||0;
  const capacity=Math.max(1,Math.min(policy.actionMaxColumns,Math.floor((width+gap)/(policy.actionMinWidth+gap))));
  if(first===buttons[0]&&lastCount===buttons.length&&lastCapacity===capacity)return;
  first=buttons[0];lastCount=buttons.length;lastCapacity=capacity;
  const sizes=actionRowSizes(buttons.length,capacity),columns=sizes[0]||1;
  grid.style.setProperty('--op-tracks',String(columns*2));
  let index=0;
  for(const [row,size] of sizes.entries()){
   for(let col=0;col<size;col++){
    const button=buttons[index++];
    button.style.gridColumn=(columns-size+1+col*2)+' / span 2';
    button.style.gridRow=String(row+1);
   }
  }
 }
 const size=new ResizeObserver(layout);size.observe(grid);
 const structure=new MutationObserver(()=>{lastCount=-1;layout()});structure.observe(grid,{childList:true});
 layout();
 return ()=>{size.disconnect();structure.disconnect()};
}
