import {RENDER_POLICY} from '../core/ai-main-core.mjs';

export function createPdfMemoryManager({policy=RENDER_POLICY.pdfViewer,device=globalThis.navigator||{}}={}){
 const memory=device.deviceMemory,cores=device.hardwareConcurrency;
 const profile=memory<=4||cores<=4?policy.low:memory>=12&&cores>=8?policy.high:policy.standard;
 const live=new Map();
 let bytes=0;
 function release(owner){bytes-=live.get(owner)??0;live.delete(owner)}
 function reserve(owner,n){
  if(live.has(owner)||!Number.isSafeInteger(n)||n<1||bytes+n>profile.canvasBytes)return false;
  live.set(owner,n);bytes+=n;return true;
 }
 function replace(owner,pending){release(owner);const n=live.get(pending);if(n){live.set(owner,n);live.delete(pending)}}
 return {profile,reserve,release,replace,used:()=>bytes};
}
