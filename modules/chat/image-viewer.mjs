import {bindOverflowTips} from './text-overflow.mjs';
import {viewerZoom} from "./viewer-zoom.mjs";
// Local attachment preview only. Inspect a bounded header before passing any
// bytes to the browser decoder; non-image attachments remain download-only.
const MAX_FILE = 20 * 1024 * 1024;
const MAX_PIXELS = 24_000_000;
const HEADER_LIMIT = 384 * 1024;
const MIME = /^data:(image\/(?:jpeg|png)|application\/octet-stream);base64,/i;
const dimensionsOK = (width,height) => width > 0 && height > 0 && width <= 16384 && height <= 16384
 && width * height <= MAX_PIXELS;
function mimeFor(file) {
 if (!file || typeof file.data !== 'string' || typeof file.name !== 'string') return '';
 const typed = typeof file.type === 'string' ? file.type.toLowerCase() : '';
 const raw = MIME.exec(file.data)?.[1].toLowerCase();
 const declared = raw === 'application/octet-stream' ? '' : raw;
 const other = typed === 'application/octet-stream' ? '' : typed;
 if (!raw || (declared && other && declared !== other)) return '';
 const mimetype = declared || other || (/\.png$/i.test(file.name) ? 'image/png' : /\.jpe?g$/i.test(file.name) ? 'image/jpeg' : '');
 return mimetype === 'image/png' || mimetype === 'image/jpeg' ? mimetype : '';
}
export function supportsImage(file) { return Boolean(mimeFor(file)); }
function pngDims(data) {
 const bytes = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82];
 if (data.length < 33 || !bytes.every((n,i) => n === data.charCodeAt(i))) return null;
 const uint = i => data.charCodeAt(i)*0x1000000+data.charCodeAt(i+1)*0x10000+data.charCodeAt(i+2)*256+data.charCodeAt(i+3);
 return [uint(16),uint(20)];
}
function jpegDims(data) {
 const n = i => data.charCodeAt(i), word = i => n(i)*256+n(i+1);
 if (word(0)!==0xffd8) return null;
 for (let i=2; i+3<data.length;) {
  if (n(i++)!==255) return null;
  while (n(i)===255) i++;
  const tag=n(i++);
  if (!tag || tag===0xda || tag===0xd9) return null;
  const length=word(i);
  if (length<2||i+length>data.length) return null;
  if (tag>=0xc0&&tag<=0xcf&&![0xc4,0xc8,0xcc].includes(tag))
   return length>=8?[word(i+5),word(i+3)]:null;
  i+=length;
 }
 return null;
}
export function localImageMime({name,type,size}={}){
 const mime=/\.png$/i.test(name||'')?'image/png':/\.jpe?g$/i.test(name||'')?'image/jpeg':'';
 if(!mime||!Number.isSafeInteger(size)||size<=0||size>MAX_FILE)return '';
 return !type||type==='application/octet-stream'||type.toLowerCase()===mime?mime:'';
}

export async function validateLocalImageBlob(file,blob){
 const mime=localImageMime(file);
 if(!mime||!(blob instanceof Blob)||blob.size!==file.size)throw Error('INVALID_IMAGE');
 const bytes=new Uint8Array(await blob.slice(0,mime==='image/png'?33:HEADER_LIMIT).arrayBuffer());
 let header='';
 for(let i=0;i<bytes.length;i+=8192)header+=String.fromCharCode(...bytes.subarray(i,i+8192));
 const shape=mime==='image/png'?pngDims(header):jpegDims(header);
 if(!shape||!dimensionsOK(...shape))throw Error('INVALID_IMAGE');
 return blob.slice(0,blob.size,mime);
}

function inspect(file) {
 const mime=mimeFor(file);
 if (!mime) return null;
 const start=MIME.exec(file.data)[0].length;
 const count=file.data.length-start;
 const padding=file.data.endsWith('==')?2:file.data.endsWith('=')?1:0;
 const bytes=count*3/4-padding;
 if (!count||count%4||bytes>MAX_FILE||bytes!==file.size) return null;
 try {
  const header=atob(file.data.slice(start,start+Math.min(count,mime==='image/png'?44:HEADER_LIMIT)));
  const shape=mime==='image/png'?pngDims(header):jpegDims(header);
  return shape&&dimensionsOK(...shape)?{mime,start}:null;
 } catch { return null; }
}
export function isViewableImage(file) { return Boolean(inspect(file)); }
function asBlob(file, checked) {
 const parts=[];
 for (let i=checked.start; i<file.data.length; i+=65536) {
  const chunk=file.data.slice(i,i+65536);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)||(i+65536<file.data.length&&chunk.endsWith('='))) throw Error('INVALID_IMAGE');
  parts.push(Uint8Array.from(atob(chunk),c=>c.charCodeAt(0)));
 }
 return new Blob(parts,{type:checked.mime});
}
const words={
 zh:['關閉','縮小','放大','重置縮放','下載','載入中…','無法顯示圖片','左右滑動切換・雙指縮放','雙指縮放・拖曳移動圖片','圖片檢視器'],
 en:['Close','Zoom out','Zoom in','Reset zoom','Download','Loading…','Unable to display image','Swipe to browse · Pinch to zoom','Pinch to zoom · Drag to pan','Image viewer'],
 fr:['Fermer','Réduire','Agrandir','Réinitialiser le zoom','Télécharger','Chargement…','Impossible d’afficher l’image','Glisser pour changer · Pincer pour zoomer','Pincer pour zoomer · Glisser pour déplacer','Visionneuse'],
 ja:['閉じる','縮小','拡大','倍率をリセット','ダウンロード','読み込み中…','画像を表示できません','左右にスワイプ・ピンチで拡大','ピンチで拡大・ドラッグで移動','画像ビューア'],
 es:['Cerrar','Alejar','Acercar','Restablecer zoom','Descargar','Cargando…','No se puede mostrar la imagen','Desliza para cambiar · Pellizca para ampliar','Pellizca para ampliar · Arrastra para mover','Visor de imágenes'],
 hi:['बंद करें','ज़ूम घटाएँ','ज़ूम बढ़ाएँ','ज़ूम रीसेट करें','डाउनलोड','लोड हो रहा है…','चित्र नहीं दिख सका','बदलने के लिए स्वाइप करें · ज़ूम के लिए पिंच करें','ज़ूम के लिए पिंच करें · हिलाने के लिए खींचें','चित्र दर्शक'],
};
const keys=['close','minus','plus','fit','download','loading','failed','browse','pan','title'];
const glyph={
 close:'M6 6l12 12M18 6 6 18',minus:'M5 12h14',
 plus:'M5 12h14M12 5v14',fit:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
};
const limit=(v,min,max)=>Math.min(max,Math.max(min,v));
/** Transform scale and position around a moving focal point, in stage pixels. */
export function anchorZoom(base,next,from,to=from) {
 const scale=limit(next,1,8), ratio=scale/base.scale;
 return {scale,x:to.x-(from.x-base.x)*ratio,y:to.y-(from.y-base.y)*ratio};
}
export function createImageViewer({language,download,load=async file=>file,preview=null}) {
 const dialog=document.createElement('dialog');
 dialog.className='civ';
 dialog.innerHTML=`<div class="civ-panel"><div class="civ-header"><button type="button" data-civ="close" autofocus></button><div class="civ-title"><strong></strong><small></small></div><button type="button" data-civ="download"></button></div><div class="civ-stage"><div class="civ-image"></div><p class="civ-state" role="status"></p></div><div class="civ-footer"><p class="civ-hint"></p><div class="civ-controls"><button type="button" data-civ="minus"></button><output>100%</output><button type="button" data-civ="plus"></button><button type="button" data-civ="fit"></button></div></div></div>`;
 document.body.append(dialog);
 for(const el of dialog.querySelectorAll('.civ-title strong,.civ-title small')){el.dataset.overflowTip='touch';el.tabIndex=0;}
 const stopOverflowTips=bindOverflowTips(dialog);
 const nativeGuard=viewerZoom(dialog);
 const $=s=>dialog.querySelector(s), stage=$('.civ-stage'), holder=$('.civ-image'), status=$('.civ-state');
 const buttons=Object.fromEntries([...dialog.querySelectorAll('[data-civ]')].map(b=>[b.dataset.civ,b]));
 for (const [name,b] of Object.entries(buttons)) b.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+glyph[name]+'"/></svg>';
 let entries=[],index=0,img=null,objectURL='',blob=null,state='',generation=0,trigger=null;
 let pose={scale:1,x:0,y:0},gesture=null,didPinch=false,previewActive=false,originalPromise=null,promoting=false,previewSize=null;
 const points=new Map();
 const t=k=>(words[language()]||words.en)[keys.indexOf(k)];
 const current=()=>entries[index];
 const valid=()=>img?.naturalWidth&&img?.naturalHeight;
 function boxSize() {
  if (!valid()) return [0,0];
  const [width,height]=previewSize||[img.naturalWidth,img.naturalHeight];
  const fit=Math.min(stage.clientWidth/width,stage.clientHeight/height,1);
  return [width*fit,height*fit];
 }
 function bounded(next) {
  const [w,h]=boxSize(), maxX=Math.max(0,(w*next.scale-stage.clientWidth)/2), maxY=Math.max(0,(h*next.scale-stage.clientHeight)/2);
  return {...next,x:limit(next.x,-maxX,maxX),y:limit(next.y,-maxY,maxY)};
 }
 function paint() {
  pose=bounded(pose);
  if (img) {
   const [w,h]=boxSize();
   img.style.width=w+'px'; img.style.height=h+'px';
   img.style.transform='translate3d('+pose.x+'px,'+pose.y+'px,0) scale('+pose.scale+')';
  }
  $('output').value=Math.round(pose.scale*100)+'%';
  $('.civ-hint').textContent=valid()?t(pose.scale>1?'pan':'browse'):'';
  buttons.minus.disabled=buttons.fit.disabled=!valid()||pose.scale<=1;
  buttons.plus.disabled=!valid()||pose.scale>=8;
  buttons.download.disabled=(!blob&&!previewActive)||state!=='';
  if(previewActive&&pose.scale>1&&!promoting)void promoteOriginal();
 }
 function localize() {
  dialog.setAttribute('aria-label',t('title'));
  for(const [key,b] of Object.entries(buttons)){b.title=t(key);b.setAttribute('aria-label',t(key));}
  status.textContent=state?t(state):'';
  paint();
 }
 const resize=new ResizeObserver(()=>{if(dialog.open)paint()});resize.observe(stage);
 function clearImage() {
  generation++;
  img=null;blob=null;previewActive=false;previewSize=null;originalPromise=null;promoting=false;holder.replaceChildren();
  if(objectURL){URL.revokeObjectURL(objectURL);objectURL='';}
 }
 function cancelGesture() {
  for(const id of points.keys())if(stage.hasPointerCapture(id))stage.releasePointerCapture(id);
  points.clear();gesture=null;didPinch=false;
 }
 async function original(token,entry){
  if(token!==generation||!dialog.open)throw Error('IMAGE_VIEW_CHANGED');
  if(blob)return blob;
  if(!originalPromise)originalPromise=(async()=>{
   const file=await load(entry.file);
   if(!dialog.open||token!==generation)throw Error('IMAGE_VIEW_CHANGED');
   if(file instanceof Blob){
    const validated=await validateLocalImageBlob(entry.file,file);
    if(!dialog.open||token!==generation)throw Error('IMAGE_VIEW_CHANGED');
    return blob=validated;
   }
   const checked=entry.checked||inspect(file);if(!checked)throw Error('INVALID_IMAGE');
   return blob=asBlob(file,checked);
  })().catch(error=>{if(token===generation)originalPromise=null;throw error;});
  return originalPromise;
 }
 async function install(value,token,entry,isPreview=false){
  const url=URL.createObjectURL(value),next=new Image();
  next.alt=entry.file.name;next.draggable=false;
  try{
   await new Promise((ok,no)=>{next.onload=ok;next.onerror=no;next.src=url;});
   if(token!==generation||!dialog.open){URL.revokeObjectURL(url);return false;}
   if(objectURL)URL.revokeObjectURL(objectURL);
   objectURL=url;img=next;previewActive=isPreview;
   if(isPreview)previewSize=[next.naturalWidth,next.naturalHeight];
   next.dataset.ready='';holder.replaceChildren(next);state='';localize();return true;
  }catch(e){URL.revokeObjectURL(url);throw e;}
 }
 async function promoteOriginal(){
  if(!previewActive||promoting)return;
  const token=generation,entry=current();promoting=true;
  try{const value=await original(token,entry);if(token===generation&&previewActive)await install(value,token,entry);}
  catch{if(token===generation)status.textContent=t('failed');}
  finally{if(token===generation)promoting=false;}
 }
 function show() {
  clearImage(); cancelGesture(); pose={scale:1,x:0,y:0}; state='loading';
  const token=generation, entry=current();
  $('strong').textContent=entry.file.name;
  $('small').textContent=(index+1)+' / '+entries.length+' · '+((entry.checked?.mime||entry.file.type)==='image/png'||/\.png$/i.test(entry.file.name)?'PNG':'JPG');
  localize();
  requestAnimationFrame(async()=>{
   const alive=()=>dialog.open&&token===generation;
   if(!alive())return;
   try {
    if(preview){
     const value=await preview(entry.file,alive).catch(()=>null);
     if(!alive())return;
     if(value&&await install(value,token,entry,true))return;
    }
    const value=await original(token,entry);if(alive())await install(value,token,entry);
   } catch {if(token===generation){clearImage();state='failed';localize();}}
  });
 }
 function navigate(delta) {
  const next=index+delta;
  if(next>=0&&next<entries.length){index=next;show();}
 }
 function zoom(scale,p={x:0,y:0}) {
  if (!valid()) return;
  pose=anchorZoom(pose,scale,p);paint();
 }
 const actions={close:()=>dialog.close(),minus:()=>zoom(pose.scale/1.35),
  plus:()=>zoom(pose.scale*1.35),fit:()=>zoom(1),download:()=>{if(state||(!blob&&!previewActive))return;const token=generation,entry=current();void original(token,entry).then(value=>{if(token===generation&&dialog.open)download(value,entry.file.name);}).catch(()=>{if(token===generation)status.textContent=t('failed');});}};
 for(const [key,b] of Object.entries(buttons))b.onclick=actions[key];
 function relative(e) {
  const r=stage.getBoundingClientRect();
  return {x:e.clientX-r.left-r.width/2,y:e.clientY-r.top-r.height/2};
 }
 function pair() {
  const [a,b]=points.values();
  return {mid:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
 }
 stage.addEventListener('pointerdown',e=>{
  if(e.target.closest('button')||e.button!==0||points.size>=2||!valid())return;
  e.preventDefault();const p=relative(e);points.set(e.pointerId,p);stage.setPointerCapture(e.pointerId);
  if(points.size===2){didPinch=true;gesture={...pair(),pose:{...pose}};}
  else {didPinch=false;gesture={start:p,pose:{...pose}};}
 });
 stage.addEventListener('pointermove',e=>{
  if(!points.has(e.pointerId))return;
  const p=relative(e);points.set(e.pointerId,p);
  if(points.size===2){
   const q=pair();
   pose=anchorZoom(gesture.pose,gesture.pose.scale*q.distance/gesture.distance,gesture.mid,q.mid);
  } else if(pose.scale>1&&gesture.start) {
   pose={...pose,x:gesture.pose.x+p.x-gesture.start.x,y:gesture.pose.y+p.y-gesture.start.y};
  }
  paint();
 });
 function end(e, cancelled=false) {
  if(!points.delete(e.pointerId))return;
  if(points.size){gesture={start:points.values().next().value,pose:{...pose}};return;}
  const start=gesture?.start;gesture=null;
  if(cancelled||didPinch||pose.scale>1||!start)return;
  const p=relative(e),dx=p.x-start.x,dy=p.y-start.y;
  if(Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.4)navigate(dx<0?1:-1);
 }
 stage.addEventListener('pointerup',e=>end(e));
 stage.addEventListener('pointercancel',e=>end(e,true));
 stage.addEventListener('lostpointercapture',e=>end(e,true));
 stage.addEventListener('wheel',e=>{if(e.target.closest('button')||!valid())return;e.preventDefault();zoom(pose.scale*Math.exp(-e.deltaY*.002),relative(e));},{passive:false});
 stage.addEventListener('dblclick',e=>{if(!e.target.closest('button'))zoom(pose.scale>1?1:2.5,relative(e));});
 dialog.addEventListener('keydown',e=>{
  const fn={'+':actions.plus,'=':actions.plus,'-':actions.minus,'0':actions.fit}[e.key];
  if(fn){e.preventDefault();fn();}
 });
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  cancelGesture();clearImage();entries=[];trigger?.focus({preventScroll:true});trigger=null;
 });
 return {
  open(files,selectedIndex=0){
   const next=files.flatMap((file,original)=>{const checked=inspect(file);return checked||file?._viewable===true?[{file,original,checked}]:[];});
   const found=next.findIndex(e=>e.original===selectedIndex);
   if(found<0)return false;
   entries=next;index=found;
   if(!dialog.open){trigger=document.activeElement;dialog.showModal();}
   show();return true;
  },
  close(){if(dialog.open)dialog.close();},
  getDialog:()=>dialog,
  localize,setLanguage:localize,
  dispose(){nativeGuard.dispose();stopOverflowTips();if(dialog.open)dialog.close();cancelGesture();clearImage();entries=[];resize.disconnect();dialog.remove();},
 };
}
