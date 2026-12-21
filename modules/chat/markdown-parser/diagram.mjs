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
function isolated(source,dark){
 return new Promise((resolve,reject)=>{
  const frame=document.createElement('iframe'),id=crypto.randomUUID();
  frame.sandbox='allow-scripts';frame.title='Diagram rendering sandbox';frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;left:-20000px;top:0;width:1200px;height:800px;pointer-events:none;border:0';
  let done=false,sent=false;
  function finish(err,svg){if(done)return;done=true;clearTimeout(timer);removeEventListener('message',message);frame.remove();err?reject(error(err)):resolve(svg)}
  function message(event){
   if(event.source!==frame.contentWindow||event.origin!=='null')return;
   if(event.data?.type==='cluster-diagram-ready'&&!sent){sent=true;frame.contentWindow.postMessage({type:'cluster-diagram-render',id,source,dark},'*');return}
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
function enqueue(source,dark,alive){
 if(source.length>policy.sourceChars||/%%\s*\{|^\s*---(?:\s|$)/m.test(source))return Promise.reject(error('DIAGRAM_CONFIG_OR_SIZE'));
 const key=JSON.stringify([dark,source]);
 if(cache.has(key)){const saved=cache.get(key);cache.delete(key);cache.set(key,saved);return Promise.resolve(saved)}
 if(queue.length>=policy.maxQueue)return Promise.reject(error('DIAGRAM_QUEUE_LIMIT'));
 return new Promise((resolve,reject)=>{queue.push({key,source,dark,alive,resolve,reject});void drain()});
}
async function drain(){
 if(running)return;running=true;
 try{
  while(queue.length){
   const job=queue.shift();if(!job.alive()){job.reject(error('DIAGRAM_CANCELLED'));continue}
   try{
    let svg=cache.get(job.key);
    if(!svg){
     svg=await isolated(job.source,job.dark);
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
export function mermaidBlock(source){
 const figure=document.createElement('figure');figure.className='md-diagram';
 const controls=document.createElement('div');controls.className='md-diagram-controls';
 const button=document.createElement('button');button.type='button';button.textContent=locale()[0];
 const code=document.createElement('pre'),text=document.createElement('code');text.textContent=source;code.append(text);
 const status=document.createElement('span');status.setAttribute('role','status');
 let img,loading=false,shown=false;
 async function start(){
  if(loading||img||!figure.isConnected)return;
  unwatch(figure);loading=true;button.disabled=true;status.textContent='…';
  try{
   const svg=await enqueue(source,darkMode(),()=>figure.isConnected);
   if(!figure.isConnected)return;
   img=document.createElement('img');img.className='md-svg md-mermaid';img.alt='Mermaid';img.decoding='async';img.referrerPolicy='no-referrer';
   // SVG image mode, never insert executable XML into the parent DOM.
   img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
   img.onerror=()=>{img?.remove();img=null;shown=false;code.hidden=false;button.textContent=locale()[0];status.textContent=locale()[3]};
   figure.append(img);shown=true;code.hidden=true;button.textContent=locale()[1];status.textContent='';
  }catch(e){status.textContent=locale()[3]+' ('+(e.code||'DIAGRAM_RENDER_FAILED')+')'}
  finally{button.disabled=false;loading=false}
 }
 button.onclick=()=>{if(!img){void start();return}shown=!shown;img.hidden=!shown;code.hidden=shown;button.textContent=locale()[shown?1:2]};
 controls.append(button,status);figure.append(controls,code);
 // renderMarkdown appends the figure synchronously, then lazy-observe.
 queueMicrotask(()=>{if(figure.isConnected)watch(figure,()=>void start())});
 return figure;
}
