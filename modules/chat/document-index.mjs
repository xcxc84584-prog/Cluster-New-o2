import {sha256} from '../stream/vendor/sha256.mjs';
import {RENDER_POLICY,TRANSFER_POLICY} from '../core/ai-main-core.mjs';

const normalize=s=>s.normalize('NFC').toLowerCase();
export function createDocumentIndex({size,read,store,adapter,limits=RENDER_POLICY.pdfIndex}){
 const local=new Map(),enc=new TextEncoder();
 let fingerprint,used=0;
 async function resolveFingerprint(check){
  if(fingerprint)return fingerprint;
  const hash=sha256.create();
  for(let offset=0;offset<size;offset+=TRANSFER_POLICY.chunkBytes){
   check();
   const end=Math.min(size,offset+TRANSFER_POLICY.chunkBytes),data=await read(offset,end);
   if(data.byteLength!==end-offset)throw Error('DOCUMENT_INDEX_RANGE_LENGTH');
   hash.update(data);
  }
  check();return fingerprint=hash.hex();
 }
 async function search(query,{signal,onProgress,onReport}={}){
  const check=()=>signal?.throwIfAborted(),q=normalize(query.trim()),matches=[];
  if(!q)return matches;
  const stats={memory:0,disk:0,parsed:0};
  const hash=store?await resolveFingerprint(check):null;
  const key=hash&&JSON.stringify([adapter.id,limits.schema,hash]);
  for(let page=1;page<=adapter.count;page++){
   check();
   let entry=local.get(page);if(entry)stats.memory++;
   if(!entry&&key){try{const text=await store.read(key,page);if(typeof text==='string'){entry={text,bytes:enc.encode(text).byteLength};stats.disk++;}}catch{}}
   check();
   if(!entry){
    stats.parsed++;
    const text=normalize(await adapter.text(page,signal));check();
    entry={text,bytes:enc.encode(text).byteLength};
    if(key&&entry.bytes<=limits.pageBytes){try{await store.write(key,page,entry.text,entry.bytes)}catch{}}
   }
   check();
   if(entry.text.includes(q))matches.push(page);
   if(entry.bytes<=limits.pageBytes&&!local.has(page)){
    while(used+entry.bytes>limits.memoryBytes&&local.size){const n=local.keys().next().value;used-=local.get(n).bytes;local.delete(n)}
    if(used+entry.bytes<=limits.memoryBytes){local.set(page,entry);used+=entry.bytes}
   }
   onProgress?.(page,adapter.count);if(page%16===0)await new Promise(resolve=>setTimeout(resolve,0));
  }
  check();try{onReport?.(Object.freeze(stats))}catch{}return matches;
 }
 return {search};
}
