// Bounded UTF-8 Byte Range Reader & Persistent Sparse Line Index (PR-03, PR-04).
// Pure ESM module (zero DOM required). Never reads an entire large file into memory.
import {CODE_EDITOR_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';

const decStrict=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const isUtf8Cont=b=>(b&0xC0)===0x80;

export function yieldToEventLoop(){
 return new Promise(resolve=>setTimeout(resolve,0));
}

function utf8ExpectedLen(leadByte){
 if(leadByte<0x80)return 1;
 if((leadByte&0xE0)===0xC0)return 2;
 if((leadByte&0xF0)===0xE0)return 3;
 if((leadByte&0xF8)===0xF0)return 4;
 return 0;
}

// Find valid UTF-8 character boundary at or after `idx` within `bytes`.
export function alignUtf8Start(bytes,idx=0){
 let i=Math.max(0,Math.min(bytes.length,idx));
 while(i<bytes.length&&isUtf8Cont(bytes[i]))i++;
 return i;
}

// Find valid UTF-8 character boundary at or before `idx` within `bytes`,
// guaranteeing no truncated multi-byte sequence remains at the end.
export function alignUtf8End(bytes,idx=bytes.length){
 const end=Math.max(0,Math.min(bytes.length,idx));
 if(end===0)return 0;
 let back=end-1;
 let cont=0;
 while(back>=0&&isUtf8Cont(bytes[back])&&cont<3){back--;cont++;}
 if(back<0)return 0;
 const expected=utf8ExpectedLen(bytes[back]);
 if(expected===0)return end;
 return back+expected<=end?end:back;
}

export function assertNoNulByte(bytes,location='modules/code-editor/large-range.mjs:assertNoNulByte'){
 for(let i=0;i<bytes.length;i++){
  if(bytes[i]===0){
   throw createLocatedError('TEXT_INVALID_UTF8',location,'Binary NUL byte detected in text file');
  }
 }
}

export function decodeStrictUtf8Slice(bytes,location='modules/code-editor/large-range.mjs:decodeStrictUtf8Slice'){
 assertNoNulByte(bytes,location);
 try{
  return decStrict.decode(bytes);
 }catch{
  throw createLocatedError('TEXT_INVALID_UTF8',location,'Invalid UTF-8 byte sequence detected');
 }
}

function countLineMetrics(text){
 let maxLine=0,cur=0;
 for(let i=0;i<text.length;i++){
  const ch=text.charCodeAt(i);
  if(ch===10){if(cur>maxLine)maxLine=cur;cur=0;}
  else if(ch!==13)cur++;
 }
 if(cur>maxLine)maxLine=cur;
 return maxLine;
}

// Count newlines inside raw bytes while tracking CRLF spanning chunk boundaries.
export function countNewlinesInBytes(bytes,prevEndedWithCr=false){
 let lines=0;
 let endedWithCr=prevEndedWithCr;
 for(let i=0;i<bytes.length;i++){
  const b=bytes[i];
  if(b===13){
   lines++;
   endedWithCr=true;
  }else if(b===10){
   if(!endedWithCr)lines++;
   endedWithCr=false;
  }else{
   endedWithCr=false;
  }
 }
 return {lines,endedWithCr};
}

export function createByteRangeReader({
 size,
 readRange,
 chunkBytes=CODE_EDITOR_POLICY.largeChunkBytes,
 lineAlignMaxBytes=CODE_EDITOR_POLICY.largeLineAlignMaxBytes,
}){
 if(!Number.isSafeInteger(size)||size<0)throw createLocatedError('CODE_EDITOR_INVALID_FILE','modules/code-editor/large-range.mjs:createByteRangeReader','Invalid file size');
 if(typeof readRange!=='function')throw new TypeError('RANGE_READER_REQUIRED');

 let probed=null;

 async function readExact(offset,length,{signal}={}){
  signal?.throwIfAborted?.();
  const lo=Math.max(0,Math.min(size,offset));
  const hi=Math.max(lo,Math.min(size,lo+Math.max(0,length)));
  if(hi===lo)return new Uint8Array(0);
  const raw=await readRange(lo,hi-lo,{signal});
  const bytes=raw instanceof Uint8Array?raw:new Uint8Array(raw);
  if(bytes.byteLength!==hi-lo){
   throw createLocatedError('RANGE_READ_SHORT','modules/code-editor/large-range.mjs:readExact',`Expected ${hi-lo} bytes at ${lo}, got ${bytes.byteLength}`);
  }
  return bytes;
 }

 async function probe({signal}={}){
  const headLen=Math.min(size,65536);
  const head=await readExact(0,headLen,{signal});
  assertNoNulByte(head,'modules/code-editor/large-range.mjs:probe');
  const hasBom=head.length>=3&&head[0]===0xEF&&head[1]===0xBB&&head[2]===0xBF;
  const bomBytes=hasBom?3:0;
  // Validate head slice without chopping a trailing multi-byte char at head boundary.
  const headCheckEnd=headLen<size?alignUtf8End(head,head.length):head.length;
  const headText=decodeStrictUtf8Slice(head.subarray(bomBytes,headCheckEnd),'modules/code-editor/large-range.mjs:probe');
  let crlf=0,lf=0;
  for(let i=0;i<headText.length;i++){
   if(headText.charCodeAt(i)===10){if(i>0&&headText.charCodeAt(i-1)===13)crlf++;else lf++;}
  }
  const eol=crlf>0&&crlf>=lf?'\r\n':'\n';
  let hasTrailingNewline=false;
  if(size>bomBytes){
   const tailLen=Math.min(size-bomBytes,64);
   const tail=await readExact(size-tailLen,tailLen,{signal});
   assertNoNulByte(tail,'modules/code-editor/large-range.mjs:probe');
   const last=tail[tail.length-1];
   hasTrailingNewline=last===10||last===13;
  }
  probed=Object.freeze({size,hasBom,bomBytes,eol,hasTrailingNewline});
  return probed;
 }

 // Read a bounded UTF-8-safe, line-aligned text window near [requestedOffset, requestedOffset + windowBytes).
 // Never splits multi-byte UTF-8 sequences or CRLF pairs across range boundaries.
 async function readAlignedWindow(requestedOffset,windowBytes=CODE_EDITOR_POLICY.largeWindowDefaultBytes,{signal,overrideSize=null,overrideRead=null,bomBytes=null}={}){
  const total=overrideSize??size;
  const bom=bomBytes??(probed?.bomBytes??0);
  const readFn=overrideRead
   ?async(o,l)=>{
    signal?.throwIfAborted?.();
    const lo=Math.max(0,Math.min(total,o));
    const hi=Math.max(lo,Math.min(total,lo+Math.max(0,l)));
    if(hi===lo)return new Uint8Array(0);
    return overrideRead(lo,hi-lo,{signal});
   }
   :(o,l)=>readExact(o,l,{signal});

  if(total<=bom){
   return Object.freeze({byteStart:bom,byteEnd:bom,text:'',rawByteLength:0,longLineClamped:false,maxLineLen:0,prevEndedWithCr:false});
  }
  const targetLen=Math.max(1,Math.min(windowBytes,total-bom));
  let start=Math.max(bom,Math.min(total-targetLen,requestedOffset));
  let end=Math.min(total,start+targetLen);
  let longLineClamped=false;

  // Expand start backward to the previous newline (bounded by lineAlignMaxBytes).
  let prevEndedWithCr=false;
  if(start>bom){
   const lookBack=Math.min(start-bom,lineAlignMaxBytes);
   const backBuf=await readFn(start-lookBack,lookBack);
   let found=-1;
   for(let i=backBuf.length-1;i>=0;i--){
    if(backBuf[i]===10){found=i;break;}
   }
   if(found>=0){
    start=start-lookBack+found+1;
   }else if(start-lookBack>bom){
    longLineClamped=true;
    // Align forward past any continuation bytes so start sits on a UTF-8 codepoint boundary.
    const guardBuf=await readFn(start,Math.min(4,total-start));
    start+=alignUtf8Start(guardBuf,0);
   }else{
    start=bom;
   }
  }

  // Expand end forward to the next newline (bounded by lineAlignMaxBytes),
  // avoiding splitting a CRLF pair across window end.
  if(end<total){
   const lookFwd=Math.min(total-end,lineAlignMaxBytes);
   const fwdBuf=await readFn(end,lookFwd);
   let found=-1;
   for(let i=0;i<fwdBuf.length;i++){
    if(fwdBuf[i]===10){found=i;break;}
    if(fwdBuf[i]===13){
     found=(i+1<fwdBuf.length&&fwdBuf[i+1]===10)?i+1:i;
     break;
    }
   }
   if(found>=0){
    end+=found+1;
   }else if(end+lookFwd<total){
    longLineClamped=true;
    const guardLen=Math.min(4,end-start);
    const guardBuf=await readFn(end-guardLen,guardLen);
    const safe=alignUtf8End(guardBuf,guardBuf.length);
    end=end-guardLen+safe;
    if(end>start){
     const tailCheck=await readFn(end-1,1);
     if(tailCheck[0]===13&&end<total){
      const nextB=await readFn(end,1);
      if(nextB[0]===10)end++;
     }
    }
   }else{
    end=total;
   }
  }

  if(end<=start){
   return Object.freeze({byteStart:start,byteEnd:start,text:'',rawByteLength:0,longLineClamped,maxLineLen:0,prevEndedWithCr});
  }
  // Check trailing byte immediately before start so callers know about preceding CR.
  if(start>bom){
   const before=await readFn(start-1,1);
   prevEndedWithCr=before[0]===13;
  }
  const raw=await readFn(start,end-start);
  const text=decodeStrictUtf8Slice(raw,'modules/code-editor/large-range.mjs:readAlignedWindow');
  const maxLineLen=countLineMetrics(text);
  return Object.freeze({
   byteStart:start,
   byteEnd:end,
   text,
   rawByteLength:raw.byteLength,
   longLineClamped,
   maxLineLen,
   prevEndedWithCr,
  });
 }

 return Object.freeze({
  size,
  chunkBytes,
  getProbe:()=>probed,
  probe,
  readExact,
  readAlignedWindow,
 });
}

export function createMemoryStore(){
 const map=new Map();
 return Object.freeze({
  async get(k){const v=map.get(k);return v instanceof Uint8Array?v.slice():v===undefined?undefined:structuredClone(v);},
  async put(k,v){map.set(k,v instanceof Uint8Array?v.slice():structuredClone(v));},
  async del(k){map.delete(k);},
  async keys(prefix=''){return [...map.keys()].filter(k=>k.startsWith(prefix));},
  async clear(prefix=''){for(const k of [...map.keys()])if(k.startsWith(prefix))map.delete(k);},
  close(){},
 });
}

export function createBrowserLargeStore(dbName='cluster-o2:code-editor-large-v1'){
 let dbPromise=null;
 const openDb=()=>{
  if(typeof indexedDB==='undefined')return Promise.reject(new Error('INDEXEDDB_UNAVAILABLE'));
  if(!dbPromise){
   dbPromise=new Promise((resolve,reject)=>{
    const req=indexedDB.open(dbName,1);
    req.onupgradeneeded=()=>{
     const db=req.result;
     if(!db.objectStoreNames.contains('kv'))db.createObjectStore('kv');
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error||new Error('INDEXEDDB_OPEN_FAILED'));
   });
  }
  return dbPromise;
 };
 const run=async(mode,fn)=>{
  const db=await openDb();
  return new Promise((resolve,reject)=>{
   const tx=db.transaction('kv',mode);
   const store=tx.objectStore('kv');
   const req=fn(store);
   tx.oncomplete=()=>resolve(req?.result);
   tx.onabort=()=>reject(tx.error?.name==='QuotaExceededError'?createLocatedError('CODE_EDITOR_INSUFFICIENT_STORAGE','modules/code-editor/large-range.mjs:store','IndexedDB quota exceeded'):(tx.error||new Error('INDEXEDDB_ABORTED')));
  });
 };
 return Object.freeze({
  get:k=>run('readonly',s=>s.get(k)),
  put:(k,v)=>run('readwrite',s=>s.put(v,k)),
  del:k=>run('readwrite',s=>s.delete(k)),
  async keys(prefix=''){
   const all=await run('readonly',s=>s.getAllKeys());
   return (all||[]).filter(k=>typeof k==='string'&&k.startsWith(prefix));
  },
  async clear(prefix=''){
   const db=await openDb();
   const all=await run('readonly',s=>s.getAllKeys());
   const matched=(all||[]).filter(k=>typeof k==='string'&&k.startsWith(prefix));
   if(!matched.length)return;
   await new Promise((resolve,reject)=>{
    const tx=db.transaction('kv','readwrite');
    const store=tx.objectStore('kv');
    for(const k of matched)store.delete(k);
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error||new Error('INDEXEDDB_ABORTED'));
   });
  },
  close(){if(dbPromise){void dbPromise.then(db=>db.close()).catch(()=>{});dbPromise=null;}},
 });
}

// Sparse checkpoint line index: byte offset <-> 1-based line number (PR-04).
// Persisted against (fileId, versionFingerprint, size); auto-invalidates on mismatch.
export function createSparseLineIndex({
 reader,
 fileId,
 versionFingerprint,
 strideBytes=CODE_EDITOR_POLICY.largeIndexStrideBytes,
 maxCheckpoints=CODE_EDITOR_POLICY.largeIndexMaxCheckpoints,
 store=null,
 yieldEveryChunks=4,
 bomBytes=0,
}){
 if(!reader||typeof reader.readExact!=='function')throw new TypeError('LINE_INDEX_READER_REQUIRED');
 const storeKey=`idx:${fileId||'anon'}`;
 const totalSize=reader.size;
 const effectiveStride=Math.max(
  Math.min(strideBytes,Math.max(1,totalSize||1)),
  Math.ceil(Math.max(1,totalSize)/Math.max(1,maxCheckpoints))
 );

 let checkpoints=[{byteOffset:bomBytes,lineNumber:1,endedWithCr:false}];
 let scannedBytes=Math.min(totalSize,bomBytes);
 let currentLine=1;
 let prevEndedWithCr=false;
 let nextCheckpointAt=scannedBytes+effectiveStride;
 let complete=scannedBytes>=totalSize;
 let invalidated=false;

 const snapshot=()=>Object.freeze({
  schema:1,
  fileId:fileId||'anon',
  versionFingerprint:versionFingerprint||'',
  size:totalSize,
  strideBytes:effectiveStride,
  bomBytes,
  scannedBytes,
  currentLine,
  prevEndedWithCr,
  complete,
  checkpoints:checkpoints.slice(),
 });

 async function loadPersisted(){
  if(!store)return false;
  try{
   const saved=await store.get(storeKey);
   if(!saved||saved.schema!==1||saved.fileId!==(fileId||'anon')||saved.versionFingerprint!==(versionFingerprint||'')||saved.size!==totalSize||!Array.isArray(saved.checkpoints)||!saved.checkpoints.length){
    if(saved){invalidated=true;await store.del(storeKey).catch(()=>{});}
    return false;
   }
   checkpoints=saved.checkpoints.map(c=>({byteOffset:c.byteOffset,lineNumber:c.lineNumber,endedWithCr:Boolean(c.endedWithCr)}));
   scannedBytes=saved.scannedBytes;
   currentLine=saved.currentLine;
   prevEndedWithCr=Boolean(saved.prevEndedWithCr);
   complete=Boolean(saved.complete);
   nextCheckpointAt=checkpoints.at(-1).byteOffset+effectiveStride;
   return true;
  }catch{
   return false;
  }
 }

 async function savePersisted(){
  if(!store)return;
  try{await store.put(storeKey,snapshot());}catch{/* Index persistence is best-effort; never corrupt data. */}
 }

 async function scanChunkStep(readLimitBytes,{signal,onProgress}={}){
  const chunk=reader.chunkBytes||CODE_EDITOR_POLICY.largeChunkBytes;
  let chunksDone=0;
  const targetEnd=Math.min(totalSize,Math.max(scannedBytes,readLimitBytes));
  while(scannedBytes<targetEnd){
   signal?.throwIfAborted?.();
   const len=Math.min(chunk,targetEnd-scannedBytes);
   const bytes=await reader.readExact(scannedBytes,len,{signal});
   let pos=0;
   while(pos<bytes.length){
    const remainToCp=nextCheckpointAt-scannedBytes;
    const take=Math.min(bytes.length-pos,Math.max(1,remainToCp));
    const slice=bytes.subarray(pos,pos+take);
    const counted=countNewlinesInBytes(slice,prevEndedWithCr);
    currentLine+=counted.lines;
    prevEndedWithCr=counted.endedWithCr;
    scannedBytes+=take;
    pos+=take;
    if(scannedBytes>=nextCheckpointAt&&checkpoints.length<maxCheckpoints){
     checkpoints.push({byteOffset:scannedBytes,lineNumber:currentLine,endedWithCr:prevEndedWithCr});
     nextCheckpointAt=scannedBytes+effectiveStride;
    }
   }
   chunksDone++;
   onProgress?.({scannedBytes,totalBytes:totalSize,lineCount:currentLine,checkpoints:checkpoints.length});
   if(chunksDone%yieldEveryChunks===0){
    await yieldToEventLoop();
   }
  }
  if(scannedBytes>=totalSize)complete=true;
  return {scannedBytes,complete,currentLine};
 }

 async function build({signal,onProgress}={}){
  if(complete)return snapshot();
  await scanChunkStep(totalSize,{signal,onProgress});
  await savePersisted();
  return snapshot();
 }

 function findCheckpointByLine(targetLine){
  let lo=0,hi=checkpoints.length-1,ans=0;
  while(lo<=hi){
   const mid=(lo+hi)>>1;
   // Strict `<` ensures we start strictly before `targetLine` begins (not mid-line).
   if(checkpoints[mid].lineNumber<targetLine){ans=mid;lo=mid+1;}
   else hi=mid-1;
  }
  return checkpoints[ans];
 }

 function findCheckpointByByte(byteOffset){
  let lo=0,hi=checkpoints.length-1,ans=0;
  while(lo<=hi){
   const mid=(lo+hi)>>1;
   if(checkpoints[mid].byteOffset<=byteOffset){ans=mid;lo=mid+1;}
   else hi=mid-1;
  }
  return checkpoints[ans];
 }

 async function locateLine(targetLine,{signal}={}){
  const desired=Math.max(1,Math.floor(Number(targetLine)||1));
  if(desired===1)return Object.freeze({lineNumber:1,byteOffset:bomBytes,clamped:false});
  // Extend scan incrementally until desired line is covered or EOF is reached.
  while(!complete&&currentLine<desired){
   signal?.throwIfAborted?.();
   await scanChunkStep(Math.min(totalSize,scannedBytes+effectiveStride*2),{signal});
  }
  const cp=findCheckpointByLine(desired);

  let offset=cp.byteOffset;
  let line=cp.lineNumber;
  let endedWithCr=cp.endedWithCr;
  const maxScan=Math.min(scannedBytes,offset+effectiveStride*2);
  while(offset<maxScan){
   signal?.throwIfAborted?.();
   const len=Math.min(reader.chunkBytes||CODE_EDITOR_POLICY.largeChunkBytes,maxScan-offset);
   const bytes=await reader.readExact(offset,len,{signal});
   for(let i=0;i<bytes.length;i++){
    const b=bytes[i];
    if(b===13){
     line++;endedWithCr=true;
     if(line===desired){
      const nextOffset=offset+i+1;
      // If CR is followed by LF, line starts after LF.
      if(i+1<bytes.length&&bytes[i+1]===10)return Object.freeze({lineNumber:desired,byteOffset:nextOffset+1,clamped:false});
      if(nextOffset<totalSize){
       const peek=await reader.readExact(nextOffset,1,{signal});
       return Object.freeze({lineNumber:desired,byteOffset:peek[0]===10?nextOffset+1:nextOffset,clamped:false});
      }
      return Object.freeze({lineNumber:desired,byteOffset:nextOffset,clamped:false});
     }
    }else if(b===10){
     if(!endedWithCr){
      line++;
      if(line===desired)return Object.freeze({lineNumber:desired,byteOffset:offset+i+1,clamped:false});
     }
     endedWithCr=false;
    }else{
     endedWithCr=false;
    }
   }
   offset+=bytes.length;
  }
  return Object.freeze({lineNumber:currentLine,byteOffset:Math.max(bomBytes,totalSize),clamped:desired>currentLine});
 }

 async function locateByteOffset(byteOffset,{signal}={}){
  const target=Math.max(bomBytes,Math.min(totalSize,Math.floor(Number(byteOffset)||0)));
  if(!complete&&scannedBytes<target){
   await scanChunkStep(target,{signal});
  }
  const cp=findCheckpointByByte(target);
  let offset=cp.byteOffset;
  let line=cp.lineNumber;
  let lineStartByte=cp.byteOffset;
  let endedWithCr=cp.endedWithCr;
  while(offset<target){
   signal?.throwIfAborted?.();
   const len=Math.min(reader.chunkBytes||CODE_EDITOR_POLICY.largeChunkBytes,target-offset);
   const bytes=await reader.readExact(offset,len,{signal});
   for(let i=0;i<bytes.length;i++){
    const b=bytes[i];
    if(b===13){
     line++;endedWithCr=true;lineStartByte=offset+i+1;
    }else if(b===10){
     if(!endedWithCr){line++;lineStartByte=offset+i+1;}
     else lineStartByte=offset+i+1;
     endedWithCr=false;
    }else{
     endedWithCr=false;
    }
   }
   offset+=bytes.length;
  }
  return Object.freeze({lineNumber:line,lineStartByte});
 }

 return Object.freeze({
  loadPersisted,
  savePersisted,
  build,
  locateLine,
  locateByteOffset,
  wasInvalidated:()=>invalidated,
  getStats:()=>Object.freeze({scannedBytes,totalBytes:totalSize,lineCount:currentLine,checkpoints:checkpoints.length,complete,strideBytes:effectiveStride}),
  getSnapshot:snapshot,
  clear:()=>store?.del(storeKey),
 });
}
