// The toolbar is the only Explorer disclosure. The straight divider only resizes.
window.createWorkspaceSidebar=function({body,panel,divider,dismiss,toggle,label}){
 const wide=matchMedia('(min-width:900px)');
 // Keep the main surface usable rather than shrinking it to a narrow column.
 const minContentWidth=420,gutter=8;
 const storageKey='cluster-o2:sidebar-width-ratios';
 let prefs={},width=0,gesture=null,open=false,blocked=false;
 try{
  const stored=JSON.parse(localStorage.getItem(storageKey));
  for(const key of ['mobile','desktop']){
   const value=stored?.[key];
   if(Number.isFinite(value)&&value>0&&value<1)prefs[key]=value;
  }
 }catch{}
 const mode=()=>wide.matches?'desktop':'mobile';
 const available=()=>document.documentElement.clientWidth;
 function bounds(w){
  const max=Math.max(0,Math.min(w*(wide.matches ? .65 : .72),w-64));
  return {min:Math.floor(Math.min(max,wide.matches?200:160)),max:Math.floor(max)};
 }
 function setWidth(value,remember=false){
  const w=available(),{min,max}=bounds(w);
  width=Math.max(Math.min(min,max),Math.min(max,Math.round(value)));
  body.style.setProperty('--sidebar-width',width+'px');
  body.toggleAttribute('data-sidebar-overlay',w-width-gutter<minContentWidth);
  divider.setAttribute('aria-valuemin',min);
  divider.setAttribute('aria-valuemax',max);
  divider.setAttribute('aria-valuenow',width);
  if(remember&&w>0){
   prefs[mode()]=width/w;
   try{localStorage.setItem(storageKey,JSON.stringify(prefs))}catch{}
  }
 }
 function fit(){
  const w=available(),saved=prefs[mode()];
  setWidth(saved?saved*w:Math.min(360,Math.max(200,w*.32+95)));
 }
 function localize(){
  const name=label(open?'collapseNav':'expandNav');
  toggle.setAttribute('aria-label',name);toggle.title=name;
  divider.setAttribute('aria-label',label('resizeNav'));
 }
 function updateInert(){
  panel.inert=!open||blocked;
  divider.inert=!open||blocked;
 }
 function show(next){
  if(!next&&(panel.contains(document.activeElement)||divider===document.activeElement))
   toggle.focus({preventScroll:true});
  open=Boolean(next);body.toggleAttribute('data-sidebar-open',open);
  panel.classList.toggle('open',open);
  divider.hidden=!open;
  toggle.setAttribute('aria-expanded',String(open));
  localize();updateInert();
 }
 function finish(cancel=false){
  if(!gesture)return;
  const g=gesture;gesture=null;
  if(divider.hasPointerCapture(g.id))divider.releasePointerCapture(g.id);
  if(cancel)fit();
  else if(g.moved)setWidth(width,true);
  body.removeAttribute('data-sidebar-drag');
 }
 divider.addEventListener('pointerdown',e=>{
  if(gesture||blocked||!open||!e.isPrimary||e.button!==0)return;
  divider.setPointerCapture(e.pointerId);
  gesture={id:e.pointerId,x:e.clientX,width,moved:false};
  body.setAttribute('data-sidebar-drag','');
 });
 divider.addEventListener('pointermove',e=>{
  const g=gesture;if(g?.id!==e.pointerId)return;
  const delta=e.clientX-g.x;
  if(Math.abs(delta)>4)g.moved=true;
  if(g.moved)setWidth(g.width+delta);
 });
 divider.addEventListener('pointerup',e=>{if(gesture?.id===e.pointerId)finish()});
 for(const name of ['pointercancel','lostpointercapture'])
  divider.addEventListener(name,e=>{if(gesture?.id===e.pointerId)finish(true)});
 divider.addEventListener('contextmenu',e=>e.preventDefault());
 divider.addEventListener('keydown',e=>{
  if(blocked||!open||!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();setWidth(width+(e.key==='ArrowRight'?20:-20),true);
 });
 dismiss.addEventListener('click',()=>{if(!blocked){finish(true);show(false)}});
 for(const target of [panel,divider,toggle])target.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&open&&!blocked&&body.hasAttribute('data-sidebar-overlay')){
   e.preventDefault();finish(true);show(false);toggle.focus({preventScroll:true});
  }
 });
 toggle.addEventListener('click',()=>{if(!blocked){finish(true);show(!open)}});
 addEventListener('resize',()=>{finish(true);fit()});
 addEventListener('blur',()=>finish(true));
 addEventListener('pagehide',()=>finish(true));
 document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(true)});
 fit();show(false);
 return {show(value){finish(true);show(value)},localize,block(value){if(value)finish(true);blocked=value;updateInert()}};
};
