// V42 workspace chrome. The rail is one native button: pointer releases
// implement taps; keyboard/assistive activation uses the native click.
window.createWorkspaceSidebar=function({body,panel,edge,shade,toggle,label}){
 const wide=matchMedia('(min-width:900px)');
 const storageKey='cluster-o2:sidebar-width-ratios',holdMs=350,slop=10;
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
 function setWidth(value,remember=false){
  const w=available();
  const max=wide.matches?Math.min(w*.65,w-420):w*.85;
  width=Math.round(Math.min(max,Math.max(Math.min(w*.55,wide.matches?200:140),value)));
  body.style.setProperty('--sidebar-width',width+'px');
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
  edge.setAttribute('aria-label',name);
  edge.title=label('resizeNav');
  toggle.setAttribute('aria-label',name);
  toggle.title=name;
 }
 function updateInert(){
  const overlay=open&&!wide.matches&&!blocked;
  for(const content of document.querySelectorAll('body > main'))content.inert=overlay;
  panel.inert=!open||blocked;
  edge.inert=blocked;
 }
 function show(next){
  if(!next&&panel.contains(document.activeElement))(toggle.closest('[inert]')?edge:toggle).focus({preventScroll:true});
  open=Boolean(next);body.toggleAttribute('data-sidebar-open',open);
  panel.classList.toggle('open',open);shade.classList.toggle('open',open);
  for(const control of [edge,toggle])control.setAttribute('aria-expanded',String(open));
  localize();updateInert();
 }
 function finish(cancel=false){
  if(!gesture)return;
  const g=gesture;gesture=null;clearTimeout(g.timer);
  if(edge.hasPointerCapture(g.id))edge.releasePointerCapture(g.id);
  if(g.drag){
   if(cancel){fit();show(g.open)}else setWidth(width,true);
   body.removeAttribute('data-sidebar-drag');
  }else if(!cancel&&!g.moved)show(!open);
 }
 edge.addEventListener('pointerdown',e=>{
  if(gesture||blocked||!e.isPrimary||e.button!==0)return;
  edge.setPointerCapture(e.pointerId);
  const g=gesture={id:e.pointerId,x:e.clientX,y:e.clientY,width,open};
  g.timer=setTimeout(()=>{
   if(gesture!==g||g.moved)return;
   g.drag=true;body.setAttribute('data-sidebar-drag','');show(true);
  },holdMs);
 });
 edge.addEventListener('pointermove',e=>{
  const g=gesture;if(g?.id!==e.pointerId)return;
  if(g.drag)setWidth(g.open?g.width+e.clientX-g.x:e.clientX);
  else if(Math.hypot(e.clientX-g.x,e.clientY-g.y)>slop){g.moved=true;clearTimeout(g.timer)}
 });
 edge.addEventListener('pointerup',e=>{
  if(gesture?.id!==e.pointerId)return;
  if(!gesture.drag&&Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>slop)gesture.moved=true;
  finish();
 });
 for(const name of ['pointercancel','lostpointercapture'])edge.addEventListener(name,e=>{if(gesture?.id===e.pointerId)finish(true)});
 edge.addEventListener('contextmenu',e=>e.preventDefault());
 edge.addEventListener('click',e=>{if(!blocked&&e.detail===0&&!e.pointerType)show(!open)});
 edge.addEventListener('keydown',e=>{
  if(blocked||!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();show(true);setWidth(width+(e.key==='ArrowRight'?20:-20),true);
 });
 toggle.addEventListener('click',()=>{finish(true);show(!open)});
 function dismissOutside(){if(open&&!blocked){finish(true);show(false)}}
 document.addEventListener('click',e=>{
  const path=e.composedPath();
  if(![panel,edge,toggle].some(el=>path.includes(el)))dismissOutside();
 });
 const observedFrames=new WeakSet();
 function observeFrame(doc){
  if(!doc||observedFrames.has(doc))return;
  observedFrames.add(doc);
  doc.addEventListener('click',dismissOutside);
 }
 addEventListener('resize',()=>{finish(true);fit();updateInert()});
 addEventListener('blur',()=>finish(true));
 addEventListener('pagehide',()=>finish(true));
 document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(true)});
 fit();show(false);
 return {show(value){finish(true);show(value)},localize,observeFrame,block(value){if(value)finish(true);blocked=value;updateInert()}};
};
