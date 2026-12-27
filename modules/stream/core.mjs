import {TRANSFER_POLICY as policy} from '../core/ai-main-core.mjs';
import {sha256} from './vendor/sha256.mjs';
export const fail=code=>Object.assign(new Error(code),{code});
export function route({size,wire=size,limit=policy.threshold,resume=false}){
 return resume||size==null||size>policy.threshold||wire>limit?'STREAM':'DIRECT';
}
export async function scan(blob,{verify,progress=()=>{},phase='VERIFYING',consume,calculateDigest=true}){
 const hash=calculateDigest?sha256.create():null;
 for(let offset=0;offset<blob.size;offset+=policy.chunkBytes){
  await verify();
  const block=new Uint8Array(await blob.slice(offset,offset+policy.chunkBytes).arrayBuffer());
  hash?.update(block);
  await consume?.(block,offset);
  progress(phase,offset+block.length,blob.size);
 }
 await verify();
 return hash?.hex()??null;
}
export function chunkRange(index,size){
 if(!Number.isSafeInteger(index)||index<0||index>=Math.ceil(size/policy.chunkBytes))throw fail('INVALID_RANGE');
 const offset=index*policy.chunkBytes;
 return {offset,length:Math.min(policy.chunkBytes,size-offset)};
}
export function encode(bytes){
 if(typeof bytes.toBase64==='function')return bytes.toBase64();
 let s='';
 for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(s);
}
// Browser native codecs avoid an intermediate binary string and per-byte
// callbacks. Fallback remains allocation-bounded on older devices.
export function decode(text){
 if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(text);
 const raw=atob(text),out=new Uint8Array(raw.length);
 for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
 return out;
}
export const digest=bytes=>sha256(bytes);

// FileSystemHandle identity is trusted only after resolving the mounted path
// again. The check is not atomic with FileSystemWritableFileStream.close().
export async function readMountedSnapshot({handle,resolve,verify,compare,conflict='CONFLICT'}){
 await verify();
 const same=async()=>{
  const live=await resolve();
  if(!live||typeof handle.isSameEntry!=='function'||!await handle.isSameEntry(live))throw fail(conflict);
  return live;
 };
 const live=await same(),snapshot=await live.getFile();
 if(compare){
  await compare(snapshot);
  const fresh=await (await same()).getFile();
  if(fresh.size!==snapshot.size||fresh.lastModified!==snapshot.lastModified)throw fail(conflict);
 }
 await verify();
 return snapshot;
}
