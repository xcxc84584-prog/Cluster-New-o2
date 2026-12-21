import {DIAGRAM_POLICY as policy} from '../../core/ai-main-core.mjs';
const words={
 zh:['渲染圖表','原始碼','圖表','圖表解析失敗'],en:['Render diagram','Source','Diagram','Diagram rendering failed'],
 fr:['Rendre le diagramme','Source','Diagramme','Échec du rendu'],ja:['図を描画','ソース','図','図の描画失敗'],
 es:['Renderizar diagrama','Código','Diagrama','Error de renderizado'],hi:['आरेख बनाएँ','स्रोत','आरेख','आरेख विफल']
};
const locale=()=>words[document.documentElement.lang.split('-')[0]]||words.en;
const pending=new Map(),cache=new Map();let cacheBytes=0,queue=[],running=false,watcher,observer;
const error=code=>Object.assign(Error(code),{code});
const darkMode=()=>{const rgb=getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g)?.map(Number);return !!rgb&&rgb.length>=3&&rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722<100&&rgb[3]!==0};
// Each render gets a fresh opaque origin. No trusted same-origin DOM or
// credentials are available to diagram syntax, even if the parser errs.
function isolated(source,dark,palette){
 return new Promise((resolve,reject)=>{
  const frame=document.createElement('iframe'),id=crypto.randomUUID();
  frame.sandbox='allow-scripts';frame.title='Diagram rendering sandbox';frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;left:-20000px;top:0;width:1200px;height:800px;pointer-events:none;border:0';
  let done=false,sent=false;
  function finish(err,svg){if(done)return;done=true;clearTimeout(timer);removeEventListener('message',message);frame.remove();err?reject(error(err)):resolve(svg)}
  function message(event){
   if(event.source!==frame.contentWindow||event.origin!=='null')return;
   if(event.data?.type==='cluster-diagram-ready'&&!sent){sent=true;frame.contentWindow.postMessage({type:'cluster-diagram-render',id,source,dark,palette},'*');return}
   if(event.data?.type!=='cluster-diagram-result'||event.data.id!==id||!sent)return;
   const svg=event.data.svg;
   if(typeof svg!=='string'||svg.length>policy.svgChars||!/^\s*<svg(?:\s|>)/i.test(svg))finish(event.data.error||'DIAGRAM_RENDER_FAILED');
   else finish(null,svg);
  }
  const timer=setTimeout(()=>finish('DIAGRAM_TIMEOUT'),policy.timeoutMs);
  addEventListener('message',message);
  frame.src=new URL('./diagram-frame.html',import.meta.url).href;document.body.append(frame);
 });
}
function enqueue(source,dark,alive,palette=null){
 if(source.length>policy.sourceChars||/%%\s*\{|^\s*---(?:\s|$)/m.test(source))return Promise.reject(error('DIAGRAM_CONFIG_OR_SIZE'));
 const key=JSON.stringify([dark,palette,source]);
 if(cache.has(key)){const saved=cache.get(key);cache.delete(key);cache.set(key,saved);return Promise.resolve(saved)}
 if(queue.length>=policy.maxQueue)return Promise.reject(error('DIAGRAM_QUEUE_LIMIT'));
 return new Promise((resolve,reject)=>{queue.push({key,source,dark,palette,alive,resolve,reject});void drain()});
}
async function drain(){
 if(running)return;running=true;
 try{
  while(queue.length){
   const job=queue.shift();if(!job.alive()){job.reject(error('DIAGRAM_CANCELLED'));continue}
   try{
    let svg=cache.get(job.key);
    if(!svg){
     svg=await isolated(job.source,job.dark,job.palette);
     const size=2*(svg.length+job.key.length);
     if(size<=policy.cacheBytes){
      while(cache.size&&(cache.size>=policy.cacheEntries||cacheBytes+size>policy.cacheBytes)){
       const k=cache.keys().next().value;cacheBytes-=2*(k.length+cache.get(k).length);cache.delete(k);
      }
      cache.set(job.key,svg);cacheBytes+=size;
     }
    }
    job.resolve(svg);
   }catch(e){job.reject(e)}
  }
 }finally{running=false}
}
function unwatch(node){
 pending.delete(node);observer?.unobserve(node);
 if(!pending.size){observer?.disconnect();watcher?.disconnect();observer=watcher=null}
}
function watch(node,start){
 if(typeof IntersectionObserver!=='function')return;
 if(!observer){
  observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const fn=pending.get(entry.target);unwatch(entry.target);fn?.()}},{rootMargin:'100px'});
  watcher=new MutationObserver(()=>{for(const n of pending.keys())if(!n.isConnected)unwatch(n)});
  watcher.observe(document.body,{childList:true,subtree:true});
 }
 pending.set(node,start);observer.observe(node);
}
const navWords={
 zh:['縮小','放大','還原','全螢幕','關閉'],
 en:['Zoom out','Zoom in','Reset zoom','Fullscreen','Close'],
 fr:['Zoom arrière','Zoom avant','Réinitialiser','Plein écran','Fermer'],
 ja:['縮小','拡大','リセット','全画面','閉じる'],
 es:['Alejar','Acercar','Restablecer','Pantalla completa','Cerrar'],
 hi:['ज़ूम घटाएँ','ज़ूम बढ़ाएँ','रीसेट','पूर्ण स्क्रीन','बंद करें']
};
function diagramNavigation(figure,img){
 const labels=navWords[document.documentElement.lang.split('-')[0]]||navWords.en;
 const panel=document.createElement('div'),tools=document.createElement('div'),viewport=document.createElement('div');
 panel.className='md-diagram-panel';tools.className='md-diagram-controls';viewport.className='md-diagram-viewport';
 viewport.tabIndex=0;viewport.setAttribute('aria-label',locale()[2]);viewport.append(img);
 let scale=1;
 function setZoom(next){
  const x=(viewport.scrollLeft+viewport.clientWidth/2)/(viewport.scrollWidth||1),y=(viewport.scrollTop+viewport.clientHeight/2)/(viewport.scrollHeight||1);
  scale=Math.max(1,Math.min(8,next));
  img.style.inlineSize='min('+(scale*100)+'%, '+((img.naturalWidth||viewport.clientWidth||1)*scale)+'px)';
  viewport.scrollLeft=x*viewport.scrollWidth-viewport.clientWidth/2;
  viewport.scrollTop=y*viewport.scrollHeight-viewport.clientHeight/2;
  reset.textContent=Math.round(scale*100)+'%';
  minus.disabled=scale===1;plus.disabled=scale===8;
 }
 function button(content,label,action){const b=document.createElement('button');b.type='button';b.textContent=content;b.setAttribute('aria-label',label);b.title=label;b.onclick=action;return b}
 const minus=button('−',labels[0],()=>setZoom(scale/1.5)),plus=button('+',labels[1],()=>setZoom(scale*1.5)),reset=button('100%',labels[2],()=>setZoom(1));
 const modal=document.createElement('dialog');modal.className='md-diagram-dialog';modal.setAttribute('aria-label',locale()[2]);
 const close=button('×',labels[4],()=>modal.close());close.className='md-diagram-close';
 const full=button('⛶',labels[3],()=>{if(!modal.open){modal.append(panel);modal.showModal();setZoom(scale);close.focus()}});
 modal.addEventListener('close',()=>{figure.insertBefore(panel,modal);setZoom(scale);full.focus()});
 tools.append(minus,reset,plus,full);panel.append(tools,viewport);modal.append(close);figure.append(panel,modal);
 img.draggable=false;
 img.addEventListener('load',()=>setZoom(scale),{once:true});
 let drag=null;
 viewport.addEventListener('pointerdown',e=>{
  if(e.pointerType!=='mouse'||e.button!==0||viewport.scrollWidth<=viewport.clientWidth&&viewport.scrollHeight<=viewport.clientHeight)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};viewport.setPointerCapture(e.pointerId);viewport.classList.add('dragging');e.preventDefault();
 });
 viewport.addEventListener('pointermove',e=>{if(drag?.id===e.pointerId){viewport.scrollLeft=drag.left+drag.x-e.clientX;viewport.scrollTop=drag.top+drag.y-e.clientY}});
 for(const event of ['pointerup','pointercancel','lostpointercapture'])viewport.addEventListener(event,e=>{if(drag?.id===e.pointerId){drag=null;viewport.classList.remove('dragging')}});
 setZoom(1);
 return {set hidden(value){panel.hidden=value;if(value&&modal.open)modal.close()},remove(){modal.remove();panel.remove()}};
}
export function mermaidBlock(source,{inline=false}={}){
 if(inline)return inlineDiagram(source);
 const figure=document.createElement('figure');figure.className='md-diagram';
 const controls=document.createElement('div');controls.className='md-diagram-controls';
 const button=document.createElement('button');button.type='button';button.textContent=locale()[0];
 const code=document.createElement('pre'),text=document.createElement('code');text.textContent=source;code.append(text);
 const status=document.createElement('span');status.setAttribute('role','status');
 let img,nav,loading=false,shown=false;
 async function start(){
  if(loading||img||!figure.isConnected)return;
  unwatch(figure);loading=true;button.disabled=true;status.textContent='…';
  try{
   const svg=await enqueue(source,darkMode(),()=>figure.isConnected);
   if(!figure.isConnected)return;
   img=document.createElement('img');img.className='md-svg md-mermaid';img.alt='Mermaid';img.decoding='async';img.referrerPolicy='no-referrer';
   // SVG image mode, never insert executable XML into the parent DOM.
   img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
   img.onerror=()=>{nav?.remove();img?.remove();img=null;shown=false;code.hidden=false;button.textContent=locale()[0];status.textContent=locale()[3]};
   nav=diagramNavigation(figure,img);shown=true;code.hidden=true;button.textContent=locale()[1];status.textContent='';
  }catch(e){status.textContent=locale()[3]+' ('+(e.code||'DIAGRAM_RENDER_FAILED')+')'}
  finally{button.disabled=false;loading=false}
 }
 button.onclick=()=>{if(!img){void start();return}shown=!shown;nav.hidden=!shown;code.hidden=shown;button.textContent=locale()[shown?1:2]};
 controls.append(button,status);figure.append(controls,code);
 // renderMarkdown appends the figure synchronously, then lazy-observe.
 queueMicrotask(()=>{if(figure.isConnected)watch(figure,()=>void start())});
 return figure;
}


function inlineDiagram(source){
 const host=document.createElement('div');host.className='md-mermaid-inline';
 const status=document.createElement('span');status.role='status';host.append(status);
 let epoch=0,started=false,requested;
 const colorHex=value=>{
  const rgb=/^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
  return rgb?'#'+rgb.slice(1).map(v=>Number(v).toString(16).padStart(2,'0')).join(''):null;
 };
 async function render(){
  if(!host.isConnected)return;
  const style=getComputedStyle(host.closest('dialog')||document.body);
  const bg=colorHex(style.backgroundColor),ink=colorHex(style.color);
  const palette=bg&&ink?{bg,ink}:null;
  const dark=bg?([1,3,5].reduce((n,i,j)=>n+parseInt(bg.slice(i,i+2),16)*[.2126,.7152,.0722][j],0)<120):darkMode();
  const key=JSON.stringify([palette,dark]);if(key===requested)return;requested=key;
  const ticket=++epoch;
  try{
   const svg=await enqueue(source,dark,()=>host.isConnected&&epoch===ticket,palette);
   if(!host.isConnected||epoch!==ticket)return;
   const img=document.createElement('img');img.className='md-svg md-mermaid';img.alt='Mermaid';img.decoding='async';img.referrerPolicy='no-referrer';
   img.onerror=()=>{if(epoch===ticket){img.remove();status.textContent=locale()[3]}};
   img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
   host.replaceChildren(img,status);status.textContent='';
  }catch(e){
   if(epoch===ticket&&host.isConnected)status.textContent=locale()[3]+' ('+(e.code||'DIAGRAM_RENDER_FAILED')+')';
  }
 }
 const start=()=>{started=true;void render()};
 host.addEventListener('mdv-palette',()=>{if(started)void render()});
 queueMicrotask(()=>{if(host.isConnected){if(typeof IntersectionObserver==='function')watch(host,start);else start();}});
 return host;
}
