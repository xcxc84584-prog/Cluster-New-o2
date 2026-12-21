// Content-addressed snapshots with bounded streaming memory. The injected
// blob store must provide atomic, immutable putIfAbsent and actor isolation.
// Manifests are immutable; workspace replacement is by the trusted caller's CAS.
import {sha256} from '../../modules/stream/vendor/sha256.mjs';
import {TRANSFER_POLICY} from '../../modules/core/ai-main-core.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=code=>Object.assign(Error(code),{code});
const CHUNK=TRANSFER_POLICY.chunkBytes;
export function createWorkspace({blobs,maxBytes=512*1024*1024}){
 if(!blobs?.putIfAbsent||!blobs?.get||!Number.isSafeInteger(maxBytes)||maxBytes<0)throw fail('COLLAB_CONTENT_PORT_REQUIRED');
 async function snapshot(blob,{guard=async()=>{},progress=()=>{}}={}){
  if(!Number.isSafeInteger(blob?.size)||blob.size<0||blob.size>maxBytes)throw fail('COLLAB_CONTENT_LIMIT');
  const whole=sha256.create(),chunks=[];
  for(let offset=0;offset<blob.size;offset+=CHUNK){
   await guard();const bytes=new Uint8Array(await blob.slice(offset,offset+CHUNK).arrayBuffer());
   if(bytes.length!==Math.min(CHUNK,blob.size-offset))throw fail('COLLAB_CONTENT_CHANGED');
   const key=sha256(bytes);whole.update(bytes);
   await blobs.putIfAbsent(key,bytes);
   chunks.push(Object.freeze({hash:key,length:bytes.length}));progress(offset+bytes.length,blob.size);
  }
  await guard();return Object.freeze({schema:1,size:blob.size,hash:whole.hex(),chunks:Object.freeze(chunks)});
 }
 function validate(manifest){
  if(manifest?.schema!==1||!hash(manifest.hash)||!Number.isSafeInteger(manifest.size)||manifest.size<0||manifest.size>maxBytes||
   !Array.isArray(manifest.chunks)||manifest.chunks.length!==Math.ceil(manifest.size/CHUNK)||
   manifest.chunks.some((c,i)=>!hash(c.hash)||c.length!==Math.min(CHUNK,manifest.size-i*CHUNK)))throw fail('COLLAB_MANIFEST_INVALID');
 }
 async function* read(manifest,{guard=async()=>{}}={}){
  validate(manifest);const whole=sha256.create();
  for(const chunk of manifest.chunks){
   await guard();const data=await blobs.get(chunk.hash);
   if(!(data instanceof Uint8Array)||data.length!==chunk.length||sha256(data)!==chunk.hash)throw fail('COLLAB_CONTENT_CORRUPT');
   whole.update(data);yield data;
  }
  await guard();if(whole.hex()!==manifest.hash)throw fail('COLLAB_CONTENT_CORRUPT');
 }
 return Object.freeze({snapshot,read,validate,
  changeSet(base,next){validate(base);validate(next);return Object.freeze({before:base.hash,after:next.hash,changedChunks:next.chunks.filter((c,i)=>base.chunks[i]?.hash!==c.hash).map(c=>c.hash)});}
 });
}
