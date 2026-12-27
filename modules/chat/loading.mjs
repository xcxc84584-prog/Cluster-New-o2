// Derived data only. Never erase attachment bodies or agent checkpoints.
export class ByteLRU{
 constructor(bytes,entries){this.bytes=bytes;this.entries=entries;this.size=0;this.items=new Map();}
 get(key){const entry=this.items.get(key);if(!entry)return;this.items.delete(key);this.items.set(key,entry);return entry.value;}
 set(key,value,size){
  if(!Number.isFinite(size)||size<0||size>this.bytes)return;
  const prior=this.items.get(key);if(prior){this.size-=prior.size;this.items.delete(key);}
  this.items.set(key,{value,size});this.size+=size;
  while(this.size>this.bytes||this.items.size>this.entries){
   const oldest=this.items.keys().next().value;this.size-=this.items.get(oldest).size;this.items.delete(oldest);
  }
 }
 delete(key){const item=this.items.get(key);if(!item)return false;this.size-=item.size;return this.items.delete(key);}
 clear(){this.items.clear();this.size=0;}
}
export function createThumbnailLoader({concurrency=2,bytes=32*1024*1024,entries=256,resize}){
 const cache=new ByteLRU(bytes,entries),pending=new Map(),queue=[];
 let active=0,epoch=0;
 function pump(){
  while(active<concurrency&&queue.length){
   const job=queue.shift();
   if(job.epoch!==epoch||!job.alive.some(fn=>fn())){pending.delete(job.key);job.resolve(null);continue;}
   active++;
   Promise.resolve().then(()=>job.load(()=>job.epoch===epoch&&job.alive.some(fn=>fn()))).then(resize).then(blob=>{
    if(job.epoch===epoch&&blob)cache.set(job.key,blob,blob.size);
    job.resolve(job.epoch===epoch?blob:null);
   },job.reject).finally(()=>{if(pending.get(job.key)===job)pending.delete(job.key);active--;pump();});
  }
 }
 return {
  load(key,load,alive=()=>true,priority=false){
   const cached=cache.get(key);if(cached)return Promise.resolve(cached);
   const existing=pending.get(key);if(existing){existing.alive.push(alive);const pos=queue.indexOf(existing);if(priority&&pos>0){queue.splice(pos,1);queue.unshift(existing);}return existing.promise;}
   let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});
   const job={key,load,alive:[alive],epoch,promise,resolve,reject};pending.set(key,job);if(priority)queue.unshift(job);else queue.push(job);pump();return promise;
  },
  clear(){epoch++;cache.clear();pending.clear();for(const job of queue.splice(0))job.resolve(null);}
 };
}
export async function resizeThumbnail(file,side=256){
 const data=file?.data;if(typeof data!=='string')return null;
 const comma=data.indexOf(',');if(comma<0||!/^data:(?:image\/(?:png|jpeg)|application\/octet-stream);base64,/i.test(data))return null;
 const raw=atob(data.slice(comma+1)),bytes=new Uint8Array(raw.length);
 for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
 const mime=data.slice(5,data.indexOf(';'));
 const blob=new Blob([bytes],{type:mime==='application/octet-stream'?(/\.png$/i.test(file.name)?'image/png':'image/jpeg'):mime});
 let url,bitmap;
 if(typeof createImageBitmap==='function')bitmap=await createImageBitmap(blob);
 else{url=URL.createObjectURL(blob);try{bitmap=new Image();await new Promise((ok,no)=>{bitmap.onload=ok;bitmap.onerror=no;bitmap.src=url;});}catch(e){URL.revokeObjectURL(url);throw e;}}
 try{
  const ratio=Math.min(1,side/Math.max(bitmap.width,bitmap.height));
  const width=Math.max(1,Math.round(bitmap.width*ratio)),height=Math.max(1,Math.round(bitmap.height*ratio));
  const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(width,height):Object.assign(document.createElement('canvas'),{width,height});
  const ctx=canvas.getContext('2d');if(!ctx)return null;ctx.drawImage(bitmap,0,0,width,height);
  return canvas.convertToBlob?await canvas.convertToBlob({type:'image/webp',quality:.8}):
   await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',.8));
 }finally{bitmap.close?.();if(url)URL.revokeObjectURL(url);}
}

// Scheduler owns concurrency; each decoder is isolated and disposed on
// completion, failure, cancellation, or timeout. Only the derived Blob leaves
// the worker. Fallback is limited to browsers without the required APIs.
export async function resizeThumbnailOffThread(file,side,{alive=()=>true,timeoutMs=15000}={}){
 if(!alive())return null;
 if(typeof Worker!=='function'||typeof OffscreenCanvas!=='function'||typeof createImageBitmap!=='function')
  return resizeThumbnail(file,side);
 let worker;
 try{worker=new Worker(new URL('./thumbnail-worker.mjs',import.meta.url),{type:'module'});}
 catch{return resizeThumbnail(file,side);}
 const result=await new Promise(resolve=>{
  let settled=false,timer,watch;
  const finish=value=>{
   if(settled)return;settled=true;clearTimeout(timer);clearInterval(watch);worker.terminate();resolve(value);
  };
  timer=setTimeout(()=>finish(null),timeoutMs);
  watch=setInterval(()=>{if(!alive())finish(null);},100);
  worker.onmessage=e=>finish(e.data);
  worker.onerror=()=>finish(null);
  worker.onmessageerror=()=>finish(null);
  try{worker.postMessage({file:{data:file.data,name:file.name},side});}catch{finish(null);}
 });
 if(!alive())return null;
 if(result?.fallback)return resizeThumbnail(file,side);
 return result?.blob instanceof Blob?result.blob:null;
}

// A bounded RAM-only cache of safe parser-created, inert DOM templates.
// No innerHTML is assigned. Interactive/media-containing output always runs
// the original parser; code-copy handlers are reattached to each clone.
export function createMarkdownRenderCache({render,bytes,entries,maxSourceChars,maxNodes}){
 const cache=new ByteLRU(bytes,entries);
 return {
  clear:()=>cache.clear(),
  drop(room,seq){
   for(const key of cache.items.keys()){
    const [r,n]=JSON.parse(key);if(r===room&&n===seq)cache.delete(key);
   }
  },
  render(root,{room,seq,source,locale,context='chat'}){
   const text=String(source??'');
   if(!Number.isSafeInteger(seq)||typeof room!=='string'||text.length>maxSourceChars){
    render(root,text);return false;
   }
   const key=JSON.stringify([room,seq,locale,context]);
   const saved=cache.get(key);
   if(saved?.source===text){
    const fragment=saved.template.cloneNode(true);
    for(const button of fragment.querySelectorAll('.md-code > button.md-copy')){
     const raw=button.parentElement.querySelector('pre code')?.textContent;
     button.onclick=()=>navigator.clipboard?.writeText(raw??'');
    }
    root.append(fragment);return true;
   }
   if(saved)cache.delete(key);
   render(root,text);
   if(root.querySelector('img,svg,iframe,video,audio,object,embed,dialog,.md-diagram,.md-mermaid-inline,button:not(.md-copy)'))return false;
   const nodes=root.querySelectorAll('*').length;
   if(nodes>maxNodes)return false;
   const size=2*(key.length+text.length+root.innerHTML.length)+nodes*128;
   if(size>bytes)return false;
   const template=document.createDocumentFragment();
   for(const child of root.childNodes)template.append(child.cloneNode(true));
   cache.set(key,{source:text,template},size);
   return false;
  }
 };
}

// Reconcile only direct children; unchanged rows never leave the live DOM.
export function reconcileChildren(root,desired){
 const wanted=new Set(desired);
 for(const node of [...root.children])if(!wanted.has(node))node.remove();
 let cursor=root.firstElementChild;
 for(const node of desired){
  if(node===cursor){cursor=cursor.nextElementSibling;continue;}
  root.insertBefore(node,cursor);
 }
}

// Pure height/range model. Spacers model every loaded logical row; the
// renderer mounts a bounded slice around the viewport.
export function createVirtualRangeIndex(heights){
 const prefix=[0];for(const value of heights)prefix.push(prefix.at(-1)+Math.max(1,value));
 Object.freeze(prefix);
 const n=heights.length,total=prefix[n];
 function range({scroll=0,viewport=0,min=20,max=40,overscan=8}={}){
  if(n<=max)return {start:0,end:n,top:0,bottom:0,total,prefix};
  const at=offset=>{let lo=0,hi=n;while(lo<hi){const mid=(lo+hi)>>>1;if(prefix[mid+1]<=offset)lo=mid+1;else hi=mid;}return Math.min(n-1,lo);};
  const first=at(Math.max(0,scroll)),last=at(Math.max(0,scroll+viewport));
  let start=Math.max(0,first-overscan),end=Math.min(n,Math.max(last+1+overscan,start+min));
  if(end-start>max){start=Math.max(0,Math.min(first,n-max,Math.max(start,last+1-max)));end=Math.min(n,start+max);}
  if(end-start<min)start=Math.max(0,end-min);
  return {start,end,top:prefix[start],bottom:total-prefix[end],total,prefix};
 }
 return Object.freeze({total,offset:index=>prefix[index],range});
}
// Stateless compatibility path; repeated viewport queries should reuse an index.
export function virtualRange(heights,options){
 return createVirtualRangeIndex(heights).range(options);
}
