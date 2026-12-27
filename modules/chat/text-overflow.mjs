// Full labels only when visually truncated. Touch opt-in on non-action text;
// card selection gestures remain owned by their existing controllers.
export function bindOverflowTips(root){
 const doc=root.ownerDocument||root,win=doc.defaultView;
 const abort=new AbortController(),signal=abort.signal;
 let tip=null,active=null,timer=null,press=null,touchShown=false;
 if(root!==doc)root.dataset.overflowScope='';
 const target=e=>{
  const el=e.target?.closest?.('[data-overflow-tip]');
  return el&&(root!==doc||!el.closest('[data-overflow-scope]'))?el:null;
 };
 function hide(){clearTimeout(timer);timer=null;tip?.remove();tip=null;active=null;touchShown=false;}
 function show(el,touch=false){
  hide();
  if(!el?.isConnected||el.clientWidth<=0||el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1)return;
  const label=el.textContent?.trim();if(!label)return;
  active=el;touchShown=touch;
  tip=doc.createElement('div');tip.setAttribute('role','tooltip');tip.textContent=label;
  tip.style.cssText='position:fixed;z-index:2147483647;max-width:min(360px,calc(100vw - 20px));padding:8px 11px;border:1px solid var(--line,#68768b);border-radius:9px;background:var(--surface,#202b39);color:var(--ink,#fff);font:inherit;font-size:13px;line-height:1.4;overflow-wrap:anywhere;white-space:pre-wrap;box-shadow:0 4px 20px #0004;pointer-events:none;box-sizing:border-box;max-height:50vh;overflow:hidden';
  (el.closest('dialog')||doc.body).append(tip);
  const r=el.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
  tip.style.left=Math.max(10,Math.min(r.left,win.innerWidth-w-10))+'px';
  tip.style.top=Math.max(10,r.bottom+h+8<win.innerHeight?r.bottom+6:r.top-h-6)+'px';
 }
 function listen(node,type,fn){node.addEventListener(type,fn,{signal,capture:true});}
 listen(root,'pointerover',e=>{if(e.pointerType!=='touch'&&target(e))show(target(e))});
 listen(root,'pointerout',e=>{if(!touchShown&&active&&!active.contains(e.relatedTarget))hide()});
 listen(root,'focusin',e=>{if(target(e))show(target(e))});
 listen(root,'focusout',()=>{if(!touchShown)hide()});
 listen(root,'pointerdown',e=>{
  hide();press=null;const el=target(e);
  if(e.pointerType!=='touch'||!el||el.dataset.overflowTip!=='touch')return;
  press={id:e.pointerId,x:e.clientX,y:e.clientY};timer=setTimeout(()=>show(el,true),520);
 });
 listen(root,'pointermove',e=>{if(press&&e.pointerId===press.id&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>9){press=null;hide()}});
 listen(root,'pointerup',()=>{clearTimeout(timer);press=null});
 listen(root,'pointercancel',()=>{press=null;hide()});
 listen(root,'click',e=>{if(touchShown&&active?.contains(e.target)){e.preventDefault();e.stopPropagation();}});
 listen(root,'contextmenu',e=>{if(touchShown&&target(e)===active)e.preventDefault()});
 listen(doc,'scroll',hide);listen(win,'resize',hide);
 if(root!==doc)listen(doc,'pointerdown',e=>{if(!root.contains(e.target))hide()});
 return ()=>{hide();abort.abort();if(root!==doc)delete root.dataset.overflowScope};
}
