// Decode and resize only. No storage, credential or command access.
import {resizeThumbnail} from './loading.mjs';
import {CHAT_LOADING_POLICY as policy} from '../core/ai-main-core.mjs';
self.onmessage=async({data})=>{
 try{
  if(typeof OffscreenCanvas!=='function'||typeof createImageBitmap!=='function'){
   self.postMessage({fallback:true});return;
  }
  const {file,side}=data;
  if(![policy.thumbnailSide,policy.inlineSide,policy.previewSide].includes(side))throw Error('THUMBNAIL_SIZE');
  self.postMessage({blob:await resizeThumbnail(file,side)});
 }catch{self.postMessage({error:'THUMBNAIL_DECODE_FAILED'});}
};
