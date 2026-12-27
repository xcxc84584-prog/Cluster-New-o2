import {bindOverflowTips} from './text-overflow.mjs';
// PDF.js is pinned and served locally. Palette affects display only, not the Blob.
import {createDocumentIndex} from './document-index.mjs';
import {createPdfMemoryManager} from './pdf-memory.mjs';
import {createViewerReadSession} from './viewer-shell.mjs';
import {viewerZoom} from "./viewer-zoom.mjs";
import {RENDER_POLICY,STORAGE_POLICY} from '../core/ai-main-core.mjs';
export const isPdfFile=f=>/\.pdf$/i.test(f?.name||'')&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=STORAGE_POLICY.attachmentUploadBytes;
export function paletteMatrix(bg,fg){
 const weights=[.2126,.7152,.0722];
 return [...bg.flatMap((b,i)=>{const d=(b-fg[i])/255;return [...weights.map((w,j)=>d*w+.35*((i===j?1:0)-w)),0,fg[i]/255]}),0,0,0,1,0];
}
const messages={
 zh:['設定','下載','關閉','啟用調色盤','頁碼','搜尋 PDF','上一筆','下一筆','載入中','無法開啟 PDF','找不到結果','正在搜尋'],
 en:['Settings','Download','Close','Enable palette','Page number','Search PDF','Previous match','Next match','Loading','Could not open PDF','No matches','Searching'],
 fr:['Paramètres','Télécharger','Fermer','Activer la palette','Numéro de page','Rechercher','Précédent','Suivant','Chargement','Impossible d’ouvrir le PDF','Aucun résultat','Recherche'],
 ja:['設定','ダウンロード','閉じる','配色を有効化','ページ番号','PDF を検索','前の結果','次の結果','読み込み中','PDF を開けません','一致なし','検索中'],
 es:['Ajustes','Descargar','Cerrar','Activar paleta','Página','Buscar PDF','Anterior','Siguiente','Cargando','No se pudo abrir el PDF','Sin resultados','Buscando'],
 hi:['सेटिंग','डाउनलोड','बंद करें','रंग योजना चालू करें','पृष्ठ संख्या','PDF खोजें','पिछला परिणाम','अगला परिणाम','लोड हो रहा है','PDF नहीं खुल सका','कोई परिणाम नहीं','खोज रहे हैं']
};
const glyphs=['M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M18 6l-2 2M8 16l-2 2 M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8','M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4','M6 6l12 12M18 6 6 18','m6 15 6-6 6 6','m6 9 6 6 6-6'];
const ns='http://www.w3.org/2000/svg';
const element=(tag,cls)=>Object.assign(document.createElement(tag),{className:cls||''});
const rgb=(value,fallback)=>{const c=document.createElement('canvas').getContext('2d');if(!c)return fallback;c.fillStyle='#000';c.fillStyle=value;const m=c.fillStyle.match(/^#([0-9a-f]{6})$/i);return m?[0,2,4].map(i=>parseInt(m[1].slice(i,i+2),16)):fallback};
export function createPdfViewer({getBlob,getRange,download,indexStore,indexReport,language='en',engine=()=>import('../pdfjs/pdf.min.mjs')}){
 const dialog=element('dialog','mdv pdfv');
 dialog.innerHTML='<div class="mdv-header"><button data-p="settings" type="button"></button><div class="mdv-meta"><h2 data-p="name"></h2><small data-p="size"></small></div><div class="mdv-header-actions"><button data-p="download" type="button"></button><button data-p="close" type="button"></button></div></div><div class="pdfv-settings" data-p="panel" hidden><label><input data-p="palette" type="checkbox"><span data-p="paletteName"></span></label></div><main data-p="reader" class="pdfv-reader"><div data-p="pages" class="pdfv-pages"></div></main><div class="mdv-tools"><div class="pdfv-page"><input data-p="page" inputmode="numeric" autocomplete="off" value="1"><span data-p="total">/ —</span></div><div class="mdv-search"><input type="search" data-p="query" maxlength="128"><span data-p="count" role="status"></span></div><button type="button" data-p="prev"></button><button type="button" data-p="next"></button></div><span class="pdfv-status" data-p="status" role="status"></span>';
 dialog.setAttribute('aria-label','PDF');
 document.body.append(dialog);
 for(const el of dialog.querySelectorAll('[data-p="name"],[data-p="size"]')){el.dataset.overflowTip='touch';el.tabIndex=0;}
 const stopOverflowTips=bindOverflowTips(dialog);
 const e=k=>dialog.querySelector('[data-p="'+k+'"]'),reader=e('reader'),pages=e('pages');
 const memory=createPdfMemoryManager();
 let documentIndex,searchCancel;
 let viewScale=1,renderScale=1,zoomTimer,pinching=false;
 function settleZoom(){
  clearTimeout(zoomTimer);
  if(!pinching&&renderScale!==viewScale)zoomTimer=setTimeout(()=>{
   renderScale=viewScale;refreshVisible();
  },220);
 }
 const zoom=viewerZoom(dialog,{region:()=>reader,anchor:()=>pages,onPinch:active=>{
  pinching=active;settleZoom();
 },draw:scale=>{
  // Keep the currently painted page through the gesture; refine once it settles.
  viewScale=scale;pages.style.setProperty('--viewer-zoom',scale);settleZoom();
 }});
 const svg=document.createElementNS(ns,'svg'),defs=document.createElementNS(ns,'defs'),filter=document.createElementNS(ns,'filter'),matrix=document.createElementNS(ns,'feColorMatrix');
 filter.id='cluster-pdf-palette';filter.setAttribute('color-interpolation-filters','sRGB');matrix.setAttribute('type','matrix');filter.append(matrix);defs.append(filter);svg.append(defs);svg.style.cssText='position:absolute;width:0;height:0;pointer-events:none';dialog.append(svg);
 for(const [k,i] of [['settings',0],['download',1],['close',2],['prev',3],['next',4]]){
  const image=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');image.setAttribute('viewBox','0 0 24 24');image.setAttribute('aria-hidden','true');p.setAttribute('d',glyphs[i]);image.append(p);e(k).append(image);
 }
 let lang=language,doc,task,lib,file,sourceSession,pendingLoad,generation=0,observer,resizeObserver,searchSeq=0,searchTimer,scrollFrame,rows=[],active=1,visible=new Set(),rendering=false,matches=[],matchIndex=-1,layoutWidth=0;
 let palette=false;try{palette=localStorage.getItem('cluster-pdf-palette')==='true'}catch{}
 e('palette').checked=palette;
 const t=i=>(messages[lang]||messages.en)[i];
 function localize(l=lang){lang=l;for(const [k,i] of [['settings',0],['download',1],['close',2],['page',4],['query',5],['prev',6],['next',7]]){e(k).title=t(i);e(k).setAttribute('aria-label',t(i))}e('query').placeholder=t(5);e('paletteName').textContent=t(3)}
 function updatePalette(){const style=getComputedStyle(dialog);matrix.setAttribute('values',paletteMatrix(rgb(style.getPropertyValue('--bg').trim(),[255,255,255]),rgb(style.getPropertyValue('--ink').trim(),[0,0,0])).join(' '));dialog.classList.toggle('pdfv-colored',palette)}
 const themeObserver=new MutationObserver(updatePalette);themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['style','class']});
 e('palette').onchange=()=>{palette=e('palette').checked;try{localStorage.setItem('cluster-pdf-palette',String(palette))}catch{}updatePalette()};
 e('settings').onclick=()=>{e('panel').hidden=!e('panel').hidden;e('settings').setAttribute('aria-expanded',String(!e('panel').hidden))};
 function setPage(n){active=n;if(document.activeElement!==e('page'))e('page').value=String(n)}
 function jump(n){if(!Number.isInteger(n)||n<1||n>rows.length)return;setPage(n);if(document.activeElement!==e('page'))e('page').value=String(n);rows[n-1].el.scrollIntoView({block:'start',behavior:'instant'});}
 e('page').oninput=()=>jump(Number(e('page').value));e('page').onblur=()=>{e('page').value=String(active)};
 function release(row){memory.release(row);row.blocked=false;row.job?.cancel();row.textLayer?.cancel();row.job=null;row.textLayer=null;if(row.canvas){row.canvas.width=row.canvas.height=0;row.canvas=null}row.el.replaceChildren();row.surface=null;row.done=false;}
 function clear(){pendingLoad?.abort();pendingLoad=null;sourceSession?.close();sourceSession=null;searchCancel?.abort();documentIndex=null;pinching=false;zoom.reset();clearTimeout(zoomTimer);renderScale=1;generation++;searchSeq++;clearTimeout(searchTimer);observer?.disconnect();resizeObserver?.disconnect();cancelAnimationFrame(scrollFrame);for(const row of rows)release(row);rows=[];visible.clear();pages.replaceChildren();void task?.destroy().catch(()=>{});task=null;doc=null;file=null;matches=[];matchIndex=-1;layoutWidth=0;}
 function close(){clear();if(dialog.open)dialog.close();}
 e('close').onclick=close;dialog.addEventListener('close',()=>{if(!dialog.open&&file)clear()});dialog.addEventListener('cancel',ev=>{ev.preventDefault();close()});
 e('download').onclick=()=>{if(file)Promise.resolve(download(file)).catch(()=>e('status').textContent=t(9))};
 function scroll(){cancelAnimationFrame(scrollFrame);scrollFrame=requestAnimationFrame(()=>{const mid=reader.getBoundingClientRect().top+reader.clientHeight*.4;let lo=0,hi=rows.length-1;while(lo<hi){const m=(lo+hi)>>1;if(rows[m].el.getBoundingClientRect().bottom<mid)lo=m+1;else hi=m}if(rows.length&&lo+1!==active){setPage(lo+1);for(const row of visible)row.blocked=false;void pump()}})}
 reader.addEventListener('scroll',scroll,{passive:true});
 function reserveRaster(owner,bytes,current){
  if(memory.reserve(owner,bytes))return true;
  const window=reader.getBoundingClientRect();
  const candidates=[...visible].filter(row=>row!==current&&row.canvas).sort((a,b)=>Math.abs(b.n-active)-Math.abs(a.n-active));
  for(const row of candidates){
   const box=row.el.getBoundingClientRect();
   if(box.bottom>window.top&&box.top<window.bottom)continue;
   if(Math.abs(row.n-active)<Math.abs(current.n-active))continue;
   release(row);row.blocked=true;if(memory.reserve(owner,bytes))return true;
  }
  return false;
 }
 function refreshVisible(){for(const row of visible){row.done=false;row.failed=false;row.blocked=false}void pump()}
 async function pump(){
  if(rendering||!doc)return;rendering=true;const token=generation;
  try{
   while(token===generation&&doc){
    const row=[...visible].filter(r=>!r.done&&!r.failed&&!r.blocked).sort((a,b)=>Math.abs(a.n-active)-Math.abs(b.n-active))[0];if(!row)break;
    let page,canvas,layerJob;const pending={};try{
     page=await doc.getPage(row.n);if(token!==generation||!visible.has(row))continue;
     const natural=page.getViewport({scale:1});
     const width=row.el.getBoundingClientRect().width/viewScale,quality=renderScale;
     const viewport=page.getViewport({scale:width/natural.width});
     const anchor=rows[active-1]?.el,oldTop=anchor?.getBoundingClientRect().top;
     row.el.style.aspectRatio=natural.width+'/'+natural.height;
     if(anchor&&oldTop!==undefined)reader.scrollTop+=anchor.getBoundingClientRect().top-oldTop;
     const dpr=Math.min(Math.min((devicePixelRatio||1)*quality,memory.profile.dpr),Math.sqrt(Math.min(RENDER_POLICY.pdfCanvasPixels,memory.profile.canvasBytes/32)/(viewport.width*viewport.height)));
     const w=Math.max(1,Math.floor(viewport.width*dpr)),h=Math.max(1,Math.floor(viewport.height*dpr));
     const surfaceAtStart=row.surface,sameLayout=surfaceAtStart&&Math.abs(row.width-width)<.75;
     if(!sameLayout||row.canvas.width!==w||row.canvas.height!==h){
      if(!reserveRaster(pending,w*h*4,row)){row.blocked=true;continue}
      canvas=element('canvas');canvas.width=w;canvas.height=h;
      row.job=page.render({canvasContext:canvas.getContext('2d',{alpha:false}),canvas,viewport,background:'#fff',transform:[dpr,0,0,dpr,0,0]});await row.job.promise;
      if(token!==generation||!visible.has(row))continue;
      if(sameLayout&&row.surface===surfaceAtStart){row.canvas.replaceWith(canvas)}
      else{
       const surface=element('div','pdfv-surface'),layer=element('div','pdfv-text textLayer');
       layer.style.setProperty('--total-scale-factor',String(viewport.scale));layer.style.setProperty('--scale-factor',String(viewport.scale));surface.append(canvas,layer);
       layerJob=row.textLayer=new lib.TextLayer({textContentSource:page.streamTextContent(),container:layer,viewport});await layerJob.render();
       if(token!==generation||!visible.has(row))continue;
       row.el.replaceChildren(surface);row.surface=surface;row.width=width;
      }
      if(row.canvas)row.canvas.width=row.canvas.height=0;
      memory.replace(row,pending);row.canvas=canvas;canvas=null;
     }
     row.done=quality===renderScale&&Math.abs(width-row.el.getBoundingClientRect().width/viewScale)<.75;
    }catch(err){if(token===generation&&visible.has(row)&&err?.name!=='RenderingCancelledException'){row.failed=true;if(!row.canvas)e('status').textContent=t(9)}}
    finally{memory.release(pending);if(canvas)canvas.width=canvas.height=0;if(row.textLayer===layerJob)row.textLayer=null;row.job=null;page?.cleanup();if(!visible.has(row)||token!==generation)release(row)}
   }
  }finally{rendering=false;if(doc&&[...visible].some(r=>!r.done&&!r.failed&&!r.blocked))void pump()}
 }
 async function open(descriptor,{alive=()=>true,signal}={}){
  const cancelled={status:'CANCELLED'};
  if(!alive()||signal?.aborted)return cancelled;
  clear();file=descriptor;const token=generation;e('name').textContent=file.name;e('size').textContent=(file.size/1024).toFixed(1)+' KiB';e('page').value='1';e('total').textContent='/ —';e('query').value='';e('count').textContent='';e('status').textContent=t(8);e('panel').hidden=true;active=1;dialog.showModal();updatePalette();
  const current=()=>token===generation&&dialog.open&&alive()&&!signal?.aborted;
  const abort=()=>{if(token===generation)close();};
  signal?.addEventListener('abort',abort,{once:true});
  function cancelLoad(){abort();return cancelled;}
  // PDF.js destroy() does not always settle the original loading promise
  // when a custom range transport rejects. Own the lifecycle independently.
  const load=new AbortController();pendingLoad=load;
  let rejectLoad;
  const interrupted=new Promise((_,reject)=>{rejectLoad=reject;});
  void interrupted.catch(()=>{});
  const onInterrupted=()=>rejectLoad(Error('VIEWER_SESSION_CLOSED'));
  load.signal.addEventListener('abort',onInterrupted,{once:true});
  const timer=setTimeout(()=>rejectLoad(Error('PDF_OPEN_TIMEOUT')),RENDER_POLICY.pdfOpenTimeoutMs);
  const wait=value=>Promise.race([value,interrupted]);
  try{
   const range=getRange?.(descriptor);
   const [loaded,blob]=await wait(Promise.all([engine(),range?null:getBlob(descriptor)]));if(!current())return cancelLoad();lib=loaded;
   sourceSession=createViewerReadSession(descriptor.size,range??(async(begin,end)=>new Uint8Array(await blob.slice(begin,end).arrayBuffer())),{alive:()=>dialog.open&&alive()});
   const {read}=sourceSession;
   const dir=new URL('../pdfjs/',import.meta.url).href;lib.GlobalWorkerOptions.workerSrc=dir+'pdf.worker.min.mjs';
   const transport=new class extends lib.PDFDataRangeTransport{requestDataRange(begin,end){Promise.resolve().then(()=>read(begin,end)).then(b=>{if(token===generation)this.onDataRange(begin,b)}).catch(error=>{if(token===generation){rejectLoad(error);e('status').textContent=t(9);void task?.destroy().catch(()=>{})}})}}(descriptor.size,new Uint8Array(0),false);
   task=lib.getDocument({range:transport,disableStream:true,disableAutoFetch:true,isEvalSupported:false,enableXfa:false,cMapUrl:dir+'cmaps/',cMapPacked:true,standardFontDataUrl:dir+'standard_fonts/',wasmUrl:dir+'wasm/',iccUrl:dir+'iccs/'});
   const pdf=await wait(task.promise);if(!current())return cancelLoad();doc=pdf;const first=await wait(doc.getPage(1));if(!current()){first.cleanup();return cancelLoad();}const v=first.getViewport({scale:1});first.cleanup();
   let persist;try{persist=indexStore?.()}catch{}
   documentIndex=createDocumentIndex({size:descriptor.size,read,store:persist,adapter:{id:'pdf',count:pdf.numPages,async text(n,signal){
    const page=await pdf.getPage(n);try{
     signal?.throwIfAborted();const contents=await page.getTextContent();
     return contents.items.map(item=>item.str||'').join(' ');
    }finally{if(!visible.has(rows[n-1]))page.cleanup()}
   }}});
   const fragment=document.createDocumentFragment();
   for(let n=1;n<=doc.numPages;n++){const el=element('article','pdfv-sheet');el.style.aspectRatio=v.width+'/'+v.height;el.dataset.page=n;el.setAttribute('aria-label',t(4)+' '+n);const row={n,el,done:false};rows.push(row);fragment.append(el)}
   pages.append(fragment);e('total').textContent='/ '+doc.numPages;e('status').textContent='';
   const lookup=new Map(rows.map(r=>[r.el,r]));observer=new IntersectionObserver(entries=>{for(const entry of entries){const row=lookup.get(entry.target);if(entry.isIntersecting)visible.add(row);else{visible.delete(row);release(row)}}for(const row of visible)row.blocked=false;void pump()},{root:reader,rootMargin:memory.profile.marginPx+'px 0px'});for(const row of rows)observer.observe(row.el);
   layoutWidth=reader.clientWidth;resizeObserver=new ResizeObserver(()=>{if(reader.clientWidth===layoutWidth)return;layoutWidth=reader.clientWidth;refreshVisible()});resizeObserver.observe(reader);reader.scrollTo(0,0);
   return {status:'READY'};
  }catch{
   if(!current())return cancelLoad();
   clear();
   // Keep the interactive error row and the original download available.
   file=descriptor;
   e('status').textContent=t(9);
   return {status:'FAILED'};
  }finally{clearTimeout(timer);load.signal.removeEventListener('abort',onInterrupted);if(pendingLoad===load)pendingLoad=null;signal?.removeEventListener('abort',abort)}
 }
 function next(delta){if(!matches.length){jump(active+delta);return}matchIndex=(matchIndex+delta+matches.length)%matches.length;jump(matches[matchIndex]);e('count').textContent=(matchIndex+1)+'/'+matches.length}
 e('prev').onclick=()=>next(-1);e('next').onclick=()=>next(1);
 e('query').oninput=()=>{
  clearTimeout(searchTimer);searchCancel?.abort();const seq=++searchSeq,q=e('query').value.trim();matches=[];matchIndex=-1;e('count').textContent='';
  if(!q||!documentIndex)return;
  searchCancel=new AbortController();const {signal}=searchCancel,index=documentIndex;
  searchTimer=setTimeout(async()=>{
   e('count').textContent=t(11);
   try{
    const result=await index.search(q,{signal,onReport:stats=>{if(seq===searchSeq&&!signal.aborted)indexReport?.(stats)},onProgress:(n,total)=>{if(seq===searchSeq&&!signal.aborted)e('count').textContent=n+'/'+total}});
    if(seq!==searchSeq||signal.aborted)return;
    matches=result;if(matches.length){matchIndex=0;jump(matches[0]);e('count').textContent='1/'+matches.length}else e('count').textContent=t(10);
   }catch{if(seq===searchSeq&&!signal.aborted)e('count').textContent=t(9)}
  },250);
 };
 localize();return {open,close,getDialog:()=>dialog,setLanguage:localize,dispose(){close();stopOverflowTips();zoom.dispose();themeObserver.disconnect();dialog.remove()}};
}
