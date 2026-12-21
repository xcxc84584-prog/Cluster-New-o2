// One encrypted staging area per session. Command Core holds the actor-wide lock.
import {fail} from './core.mjs';
const enc=new TextEncoder();
function open(){
 return new Promise((ok,no)=>{
  const r=indexedDB.open('cluster-o2:stream-v1',1);
  r.onupgradeneeded=()=>r.result.createObjectStore('staging');
  r.onsuccess=()=>ok(r.result);
  r.onerror=()=>no(r.error);
 });
}
export async function staging(id,scope){
 const db=await open();
 async function tx(mode,fn){
  return new Promise((ok,no)=>{
   const t=db.transaction('staging',mode),s=t.objectStore('staging');
   t.onabort=()=>no(fail(t.error?.name==='QuotaExceededError'?'STREAM_QUOTA_EXCEEDED':'STREAM_STORAGE_UNAVAILABLE'));
   t.oncomplete=()=>ok(result?.result);
   const result=fn(s);
  });
 }
 const get=k=>tx('readonly',s=>s.get(k));
 const prefix=id+'/',aad=k=>enc.encode(JSON.stringify([scope,prefix+k]));
 const range=x=>IDBKeyRange.bound(x+'/',x+'/\uffff');
 const remove=x=>tx('readwrite',s=>s.delete(range(x)));
 let key;
 async function seal(k,data){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  return {iv,data:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(k)},key,data)};
 }
 async function load(k){
  const item=await get(prefix+k);
  if(!item||!key)throw fail('STREAM_SESSION_NOT_FOUND');
  try{return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:item.iv,additionalData:aad(k)},key,item.data))}
  catch{throw fail('STREAM_SESSION_NOT_FOUND')}
 }
 return {
  close:()=>db.close(),
  async start(){
   const now=Date.now();
   await tx('readwrite',s=>{
    const r=s.openCursor(IDBKeyRange.bound('ttl/','ttl/\uffff'));
    r.onsuccess=()=>{const c=r.result;if(!c)return;if(typeof c.value==='number'&&c.value<=now){s.delete(range(c.key.slice(4)));c.delete()}c.continue()};
   });
   key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  },
  async exists(){return !!await get(prefix+'meta');},
  async read(){
   key=await get(prefix+'key');
   return JSON.parse(new TextDecoder().decode(await load('meta')));
  },
  chunk:load,
  async save(meta,index,data){
   const m=await seal('meta',enc.encode(JSON.stringify(meta)));
   const block=data&&await seal(index,data);
   await tx('readwrite',s=>{
    s.put(key,prefix+'key');s.put(m,prefix+'meta');
    // A possible publication must survive staging GC until reconciliation.
    s.put(meta.state==='COMMITTING'?null:meta.expiry,'ttl/'+id);
    if(block)s.put(block,prefix+index);
   });
  },
  async trimChunks(count){await tx('readwrite',s=>{for(let i=0;i<count;i++)s.delete(prefix+i);});},
  async clear(){await remove(id);await tx('readwrite',s=>s.delete('ttl/'+id))}
 };
}
