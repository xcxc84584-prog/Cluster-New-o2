// Clipboard access is tied to an explicit copy/paste gesture. A generic
// browser cannot write arbitrary OS files: use a short-lived local reference.
const MARKER='cluster-attachment:';
export const CLIPBOARD_TOKEN_TTL=10*60*1000;
export function clipboardPaste(data){
 const items=Array.from(data?.items||[]),files=Array.from(data?.files||[]);
 // DataTransfer.files is authoritative when present (avoids duplicate items).
 if(!files.length)for(const item of items)if(item.kind==='file'){const f=item.getAsFile();if(f)files.push(f)}
 return {files,text:data?.getData?.('text/plain')||''};
}
export function createComposerClipboard({clipboard=()=>globalThis.navigator?.clipboard,makeToken=()=>crypto.randomUUID(),now=()=>Date.now(),makeFile=(blob,name,type)=>new File([blob],name,{type}),itemClass=()=>globalThis.ClipboardItem,maxBytes=16*1024*1024}={}){
 let entry=null,generation=0;
 function clear(){generation++;entry=null;}
 function supportsCopy(){return typeof clipboard()?.writeText==='function'||typeof clipboard()?.write==='function'}
 async function copy(file,readBlob){
  if(!Number.isSafeInteger(file.size)||file.size<0||file.size>maxBytes)throw Error('CLIPBOARD_LIMIT');
  clear();const gen=generation,clip=clipboard(),Item=itemClass();
  const native=file.type==='image/png'&&typeof clip?.write==='function'&&typeof Item==='function'&&(!Item.supports||Item.supports('image/png'));
  if(!native&&typeof clip?.writeText!=='function')throw Error('CLIPBOARD_UNAVAILABLE');
  const blob=Promise.resolve().then(readBlob).then(b=>{if(generation!==gen||b.size!==file.size)throw Error('CLIPBOARD_CHANGED');return b});
  // Handle rejection even when browser rejects before consuming the promise.
  void blob.catch(()=>{});
  if(native){await Promise.all([clip.write([new Item({'image/png':blob})]),blob]);return 'native';}
  const token=MARKER+makeToken();
  try{
   const [,data]=await Promise.all([clip.writeText(token),blob]);
   if(generation!==gen)throw Error('CLIPBOARD_CHANGED');
   entry={token,expires:now()+CLIPBOARD_TOKEN_TTL,file:makeFile(data,file.name,file.type||'application/octet-stream')};
   return 'local';
  }catch(e){if(gen===generation)clear();throw e;}
 }
 function resolve(text){
  if(!entry||now()>=entry.expires){entry=null;return null}
  return text===entry.token?entry.file:null;
 }
 return Object.freeze({copy,resolve,clear,supportsCopy});
}
