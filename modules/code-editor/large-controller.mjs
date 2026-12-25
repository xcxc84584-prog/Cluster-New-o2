// Bounded Working-Set Large Document Controller (PR-02, PR-09, PR-10, PR-14).
// Coordinates ByteRangeReader, SparseLineIndex, EditJournal, and CommitCoordinator
// so CodeMirror 6 holds ONLY a bounded window around the active region (<= 4 MiB).
import {CODE_EDITOR_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError,createLogTransmitter} from '../artifact/text-security.mjs';
import {extractOutlineFromSyntaxTree,resolveSyntaxDegradation,searchDocumentText} from './core.mjs';
import {alignUtf8End,alignUtf8Start,createByteRangeReader,createSparseLineIndex,decodeStrictUtf8Slice,yieldToEventLoop} from './large-range.mjs';
import {commitLargeDocument,createEditJournal} from './edit-journal.mjs';

const enc=new TextEncoder();

export function chooseAdaptiveWindowBytes({deviceMemoryGiB=globalThis.navigator?.deviceMemory,policy=CODE_EDITOR_POLICY}={}){
 let raw=policy.largeWindowDefaultBytes;
 if(typeof deviceMemoryGiB==='number'&&Number.isFinite(deviceMemoryGiB)){
  if(deviceMemoryGiB<=2)raw=1024*1024;
  else if(deviceMemoryGiB<=4)raw=2*1024*1024;
  else if(deviceMemoryGiB>=8)raw=4*1024*1024;
 }
 return Math.max(policy.largeWindowMinBytes,Math.min(policy.largeWindowMaxBytes,raw));
}

// Map a CodeMirror UTF-16 offset (which treats CRLF as 1 unit) to raw UTF-8 byte offset.
export function cmPosToRawByteOffset(rawText,cmPos){
 let cmUnits=0;
 let byteOff=0;
 for(let i=0;i<rawText.length&&cmUnits<cmPos;){
  const code=rawText.charCodeAt(i);
  if(code===13&&i+1<rawText.length&&rawText.charCodeAt(i+1)===10){
   byteOff+=2;
   cmUnits+=1;
   i+=2;
   continue;
  }
  const cp=rawText.codePointAt(i);
  const units=cp>0xFFFF?2:1;
  const bytes=cp<=0x7F?1:cp<=0x7FF?2:cp<=0xFFFF?3:4;
  byteOff+=bytes;
  cmUnits+=units;
  i+=units;
 }
 return byteOff;
}

// Map a raw UTF-8 byte offset inside rawText to a CodeMirror UTF-16 position (CRLF -> 1 unit).
export function rawByteOffsetToCmPos(rawText,targetBytes){
 let cmUnits=0;
 let byteOff=0;
 for(let i=0;i<rawText.length&&byteOff<targetBytes;){
  const code=rawText.charCodeAt(i);
  if(code===13&&i+1<rawText.length&&rawText.charCodeAt(i+1)===10){
   if(byteOff+2>targetBytes)break;
   byteOff+=2;
   cmUnits+=1;
   i+=2;
   continue;
  }
  const cp=rawText.codePointAt(i);
  const units=cp>0xFFFF?2:1;
  const bytes=cp<=0x7F?1:cp<=0x7FF?2:cp<=0xFFFF?3:4;
  if(byteOff+bytes>targetBytes)break;
  byteOff+=bytes;
  cmUnits+=units;
  i+=units;
 }
 return cmUnits;
}

function normalizeToFileEol(cmText,eol){
 const lf=String(cmText??'').replace(/\r\n/g,'\n');
 return eol==='\r\n'?lf.replace(/\n/g,'\r\n'):lf;
}

function countLinesInString(str){
 let n=0;
 for(let i=0;i<str.length;i++)if(str.charCodeAt(i)===10)n++;
 return n;
}

function findBytesIndexOf(haystack,needle,from=0){
 const nLen=needle.length;
 if(nLen===0)return from;
 outer:for(let i=from;i<=haystack.length-nLen;i++){
  if(haystack[i]!==needle[0])continue;
  for(let j=1;j<nLen;j++){
   if(haystack[i+j]!==needle[j])continue outer;
  }
  return i;
 }
 return -1;
}

export function createLargeDocumentController({
 io,
 file,
 languageId='plain',
 source='mount',
 actorId=null,
 audit=()=>true,
 policy=CODE_EDITOR_POLICY,
 windowBytes=chooseAdaptiveWindowBytes({policy}),
 indexStore=null,
 chunkStore=null,
 journalStore=null,
 estimateFreeBytes=null,
 verifyCollab=null,
 now=Date.now,
}){
 if(!io||typeof io.readRange!=='function')throw new TypeError('LARGE_CONTROLLER_IO_REQUIRED');
 const tx=createLogTransmitter({pluginId:'code-editor-large',sink:audit,now});
 const boundedWindow=Math.max(policy.largeWindowMinBytes,Math.min(policy.largeWindowMaxBytes,windowBytes));
 const fileId=file?._resourceId||`${source}:${file?.name||'file'}`;
 const journalStoreKey=`jmeta:${fileId}`;

 let disposed=false;
 let reader=null;
 let lineIndex=null;
 let journal=null;
 let meta=null;
 let readonly=true;
 let readonlyReason=null;
 let eol='\n';
 let hasBom=false;
 let bomBytes=0;
 let baseFingerprint='';
 let indexController=null;
 let indexTask=null;
 let activeSearchController=null;

 let windowStartByte=0;
 let windowEndByte=0;
 let windowStartLine=1;
 let rawWindowText='';
 let longLineClamped=false;
 let maxLineLen=0;
 let syntaxInfo=resolveSyntaxDegradation({sizeBytes:file?.size||0,languageId,policy});
 let saving=false;
 let conflictInfo=null;

 function log(eventType,status,extra={}){
  try{
   tx.emit({
    category:'EC',
    event_type:eventType,
    task_id:extra.operation_id||fileId,
    operation_id:extra.operation_id||null,
    actor_id:actorId,
    status,
    severity:status==='ERROR'?'ERROR':status==='CANCELLED'?'WARN':'INFO',
    duration_ms:extra.duration_ms??null,
    error_code:extra.error_code??null,
    error_location:extra.error_location??null,
    error_reason:extra.error_reason??null,
    message:extra.message||eventType,
    attributes:{source,total_bytes:meta?.size??file?.size??0,window_bytes:boundedWindow,...(extra.attributes||{})},
   });
  }catch{/* Never break editing on log failures */}
 }

 const readOrigRange=(offset,length,{signal}={})=>reader.readExact(offset,length,{signal});
 const readLogicalRange=(offset,length,{signal}={})=>journal.readLogicalRange(offset,length,{readOrigRange,signal});

 async function loadWindowAt(logicalByteOffset,{signal}={}){
  const total=journal.getLogicalSize();
  const win=await reader.readAlignedWindow(logicalByteOffset,boundedWindow,{
   signal,
   overrideSize:total,
   overrideRead:readLogicalRange,
   bomBytes,
  });
  windowStartByte=win.byteStart;
  windowEndByte=win.byteEnd;
  rawWindowText=win.text;
  longLineClamped=win.longLineClamped;
  maxLineLen=win.maxLineLen;
  // Estimate/locate exact global line number when starting at bomBytes or using sparse index (clean state).
  if(windowStartByte<=bomBytes){
   windowStartLine=1;
  }else if(!journal.isDirty()&&lineIndex){
   const loc=await lineIndex.locateByteOffset(windowStartByte,{signal});
   windowStartLine=loc.lineNumber;
  }
  syntaxInfo=resolveSyntaxDegradation({sizeBytes:total,languageId,maxLineLength:maxLineLen,policy});
  return {
   windowStartByte,
   windowEndByte,
   windowStartLine,
   windowText:rawWindowText.replace(/\r\n/g,'\n'),
   rawByteLength:win.rawByteLength,
   longLineClamped,
   maxLineLen,
   syntaxMode:syntaxInfo.mode,
   syntaxReason:syntaxInfo.reason,
  };
 }

 async function open({editable=false,signal,startIndexInBackground=true,onIndexProgress=()=>{}}={}){
  if(disposed)throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/large-controller.mjs:open','Controller disposed');
  const started=now();
  meta=typeof io.stat==='function'?await io.stat({signal}):{name:file.name,size:file.size,type:file.type||'',fingerprint:`${file.size}:${file.lastModified||0}`,editable};
  baseFingerprint=meta.fingerprint||`${meta.size}:${meta.lastModified||0}`;
  const canWrite=Boolean(editable&&(meta.editable!==false)&&typeof io.openLargeWriter==='function');
  readonly=!canWrite;
  readonlyReason=readonly?(meta.readOnlyReason||(typeof io.openLargeWriter!=='function'?'READ_ONLY_ADAPTER':'READ_ONLY')):null;

  reader=createByteRangeReader({
   size:meta.size,
   readRange:(o,l,opts)=>io.readRange(o,l,opts),
   chunkBytes:policy.largeChunkBytes,
   lineAlignMaxBytes:policy.largeLineAlignMaxBytes,
  });
  const probed=await reader.probe({signal});
  hasBom=probed.hasBom;
  bomBytes=probed.bomBytes;
  eol=probed.eol;

  lineIndex=createSparseLineIndex({
   reader,
   fileId,
   versionFingerprint:baseFingerprint,
   strideBytes:policy.largeIndexStrideBytes,
   maxCheckpoints:policy.largeIndexMaxCheckpoints,
   store:indexStore,
   bomBytes,
  });
  await lineIndex.loadPersisted();

  journal=createEditJournal({
   originalSize:meta.size,
   fileId,
   baseFingerprint,
   chunkStore,
   spillBytes:policy.largeJournalSpillBytes,
   heapBudgetBytes:policy.largeJournalHeapBudgetBytes,
  });

  let recoveredJournal=false;
  if(journalStore){
   try{
    const saved=await journalStore.get(journalStoreKey);
    if(saved){
     recoveredJournal=journal.restore(saved);
    }
   }catch(err){
    if(err?.code==='STREAM_VERSION_CONFLICT'){
     conflictInfo=Object.freeze({code:err.code,reason:err.reason,location:err.location});
    }
   }
  }

  const win=await loadWindowAt(bomBytes,{signal});
  if(startIndexInBackground&&!lineIndex.getStats().complete){
   indexController?.abort();
   const ctrl=new AbortController();
   indexController=ctrl;
   indexTask=lineIndex.build({signal:ctrl.signal,onProgress:onIndexProgress}).catch(()=>{});
  }
  log('LARGE_EDITOR_OPEN','SUCCESS',{duration_ms:Math.max(0,now()-started),attributes:{readonly,recoveredJournal,syntaxMode:win.syntaxMode}});
  return Object.freeze({
   ...win,
   totalBytes:journal.getLogicalSize(),
   originalBytes:meta.size,
   eol,
   hasBom,
   bomBytes,
   editable:!readonly,
   readonly,
   readonlyReason,
   recoveredJournal,
   conflictInfo,
  });
 }

 // Apply an incremental edit originating in CodeMirror coordinates inside the active window.
 async function applyWindowChange({cmFrom,cmTo,insertText='',opId=null}={}){
  if(disposed||!journal)throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/large-controller.mjs:applyWindowChange','Controller unavailable');
  if(readonly)throw createLocatedError('PERMISSION_DENIED','modules/code-editor/large-controller.mjs:applyWindowChange','Document is read-only');
  const startRawOff=cmPosToRawByteOffset(rawWindowText,cmFrom);
  const endRawOff=cmPosToRawByteOffset(rawWindowText,cmTo);
  const startStrIdx=rawTextIndexForCmPos(rawWindowText,cmFrom);
  const endStrIdx=rawTextIndexForCmPos(rawWindowText,cmTo);
  const insertedRaw=normalizeToFileEol(insertText,eol);
  const insertBytes=enc.encode(insertedRaw);
  const res=await journal.applyEdit({
   offset:windowStartByte+startRawOff,
   deleteLength:endRawOff-startRawOff,
   insertBytes,
   opId,
  });
  rawWindowText=rawWindowText.slice(0,startStrIdx)+insertedRaw+rawWindowText.slice(endStrIdx);
  windowEndByte+=res.byteDelta;
  if(journalStore){
   try{await journalStore.put(journalStoreKey,journal.serialize());}catch{/* Best effort journal persist */}
  }
  return Object.freeze({...res,windowStartByte,windowEndByte,windowStartLine});
 }

 // Helper mapping CM6 UTF-16 position (CRLF = 1) to raw JS string index (CRLF = 2).
 function rawTextIndexForCmPos(rawText,cmPos){
  let units=0,i=0;
  while(i<rawText.length&&units<cmPos){
   if(rawText.charCodeAt(i)===13&&i+1<rawText.length&&rawText.charCodeAt(i+1)===10){
    units+=1;i+=2;continue;
   }
   const cp=rawText.codePointAt(i);
   const step=cp>0xFFFF?2:1;
   units+=step;
   i+=step;
  }
  return i;
 }

 async function gotoLine(lineNumber,{signal}={}){
  if(disposed||!journal||!lineIndex)throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/large-controller.mjs:gotoLine','Controller unavailable');
  const target=Math.max(1,Math.floor(Number(lineNumber)||1));
  const localLines=countLinesInString(rawWindowText)+1;
  // If already inside active window, compute local offset immediately (zero IO!).
  if(target>=windowStartLine&&target<windowStartLine+localLines){
   const relLine=target-windowStartLine;
   let byteOff=0;
   let seen=0;
   for(let i=0;i<rawWindowText.length&&seen<relLine;i++){
    if(rawWindowText.charCodeAt(i)===10)seen++;
    if(seen===relLine){byteOff=enc.encode(rawWindowText.slice(0,i+1)).byteLength;break;}
   }
   return Object.freeze({
    windowChanged:false,
    windowStartByte,
    windowEndByte,
    windowStartLine,
    globalLine:target,
    localLine:relLine+1,
    localOffset:rawByteOffsetToCmPos(rawWindowText,byteOff),
   });
  }
  // When dirty, scan sequentially across logical bytes; when clean, use O(log N) sparse index!
  let byteOffset=bomBytes;
  let actualLine=target;
  if(!journal.isDirty()){
   const loc=await lineIndex.locateLine(target,{signal});
   byteOffset=loc.byteOffset;
   actualLine=loc.lineNumber;
  }else{
   let cursor=bomBytes,line=1,endedWithCr=false;
   const total=journal.getLogicalSize();
   while(cursor<total&&line<target){
    signal?.throwIfAborted?.();
    const len=Math.min(policy.largeChunkBytes,total-cursor);
    const bytes=await readLogicalRange(cursor,len,{signal});
    for(let i=0;i<bytes.length;i++){
     const b=bytes[i];
     if(b===13){line++;endedWithCr=true;if(line===target){byteOffset=cursor+i+1+(i+1<bytes.length&&bytes[i+1]===10?1:0);break;}}
     else if(b===10){if(!endedWithCr){line++;if(line===target){byteOffset=cursor+i+1;break;}}endedWithCr=false;}
     else endedWithCr=false;
    }
    cursor+=bytes.length;
    if(cursor%1048576===0)await yieldToEventLoop();
   }
   actualLine=line;
  }
  const centered=Math.max(bomBytes,byteOffset-Math.floor(boundedWindow*0.25));
  const win=await loadWindowAt(centered,{signal});
  // Compute accurate windowStartLine from located target byte offset when window starts slightly before byteOffset.
  if(!journal.isDirty()){
   const locWin=await lineIndex.locateByteOffset(win.windowStartByte,{signal});
   windowStartLine=locWin.lineNumber;
  }else{
   const prefixRaw=rawWindowText.slice(0,rawTextIndexForRawByte(rawWindowText,Math.max(0,byteOffset-win.windowStartByte)));
   windowStartLine=Math.max(1,actualLine-countLinesInString(prefixRaw));
  }
  const localBytes=Math.max(0,Math.min(win.rawByteLength,byteOffset-win.windowStartByte));
  const localOffset=rawByteOffsetToCmPos(rawWindowText,localBytes);
  const localLine=countLinesInString(rawWindowText.slice(0,rawTextIndexForCmPos(rawWindowText,localOffset)))+1;
  return Object.freeze({
   ...win,
   windowStartLine,
   windowChanged:true,
   globalLine:actualLine,
   localLine,
   localOffset,
  });
 }

 function rawTextIndexForRawByte(rawText,targetBytes){
  let byteOff=0,i=0;
  while(i<rawText.length&&byteOff<targetBytes){
   const cp=rawText.codePointAt(i);
   const step=cp>0xFFFF?2:1;
   const bytes=cp<=0x7F?1:cp<=0x7FF?2:cp<=0xFFFF?3:4;
   if(byteOff+bytes>targetBytes)break;
   byteOff+=bytes;i+=step;
  }
  return i;
 }

 async function jumpToByteOffset(byteOffset,{signal}={}){
  const total=journal.getLogicalSize();
  const target=Math.max(bomBytes,Math.min(total,byteOffset));
  const centered=Math.max(bomBytes,target-Math.floor(boundedWindow*0.25));
  const win=await loadWindowAt(centered,{signal});
  if(!journal.isDirty()&&lineIndex){
   const locWin=await lineIndex.locateByteOffset(win.windowStartByte,{signal});
   windowStartLine=locWin.lineNumber;
  }
  const localBytes=Math.max(0,Math.min(win.rawByteLength,target-win.windowStartByte));
  const localOffset=rawByteOffsetToCmPos(rawWindowText,localBytes);
  const localLine=countLinesInString(rawWindowText.slice(0,rawTextIndexForCmPos(rawWindowText,localOffset)))+1;
  return Object.freeze({
   ...win,
   windowStartLine,
   windowChanged:true,
   byteOffset:target,
   localOffset,
   globalLine:windowStartLine+localLine-1,
  });
 }

 // Streaming cross-chunk literal search over logical document bytes (PR-09).
 async function searchStream(query,{
  caseSensitive=false,
  startOffset=bomBytes,
  maxMatches=policy.largeSearchMaxMatches,
  batchSize=policy.largeSearchBatchSize,
  signal,
  onBatch=()=>{},
  onProgress=()=>{},
 }={}){
  activeSearchController?.abort();
  const ctrl=new AbortController();
  activeSearchController=ctrl;
  const combined=signal?AbortSignal.any([signal,ctrl.signal]):ctrl.signal;
  if(!query)return Object.freeze({matches:[],count:0,truncated:false,nextOffset:bomBytes,cancelled:false});

  const qStr=caseSensitive?String(query):String(query).toLowerCase();
  const needle=enc.encode(qStr);
  const overlap=Math.max(needle.length-1,64);
  const stepChunk=policy.largeChunkBytes;
  const total=journal.getLogicalSize();
  const matches=[];
  const pendingBatch=[];
  let truncated=false;
  let cancelled=false;
  let cursor=Math.max(bomBytes,startOffset);
  let chunksScanned=0;

  try{
   while(cursor<total&&matches.length<maxMatches){
    combined.throwIfAborted?.();
    const len=Math.min(stepChunk+overlap,total-cursor);
    const bytes=await readLogicalRange(cursor,len,{signal:combined});
    if(caseSensitive){
     let pos=0;
     while(pos<bytes.length&&matches.length<maxMatches){
      const hit=findBytesIndexOf(bytes,needle,pos);
      if(hit<0)break;
      const globalOffset=cursor+hit;
      if(hit<stepChunk||(cursor+stepChunk>=total)){
       const m=Object.freeze({byteOffset:globalOffset,byteLength:needle.length});
       matches.push(m);pendingBatch.push(m);
       if(pendingBatch.length>=batchSize)onBatch(pendingBatch.splice(0,pendingBatch.length));
      }
      pos=hit+Math.max(1,needle.length);
     }
    }else{
     const leadSkip=alignUtf8Start(bytes,0);
     const safeEnd=alignUtf8End(bytes,bytes.length);
     const chunkText=safeEnd>leadSkip?new TextDecoder('utf-8',{fatal:false,ignoreBOM:true}).decode(bytes.subarray(leadSkip,safeEnd)).toLowerCase():'';
     let pos=0,lastPos=0,cumBytes=0;
     while((pos=chunkText.indexOf(qStr,pos))!==-1&&matches.length<maxMatches){
      cumBytes+=enc.encode(chunkText.slice(lastPos,pos)).byteLength;
      lastPos=pos;
      const byteOffInChunk=leadSkip+cumBytes;
      if(byteOffInChunk<stepChunk||(cursor+stepChunk>=total)){
       const m=Object.freeze({byteOffset:cursor+byteOffInChunk,byteLength:needle.length});
       matches.push(m);pendingBatch.push(m);
       if(pendingBatch.length>=batchSize)onBatch(pendingBatch.splice(0,pendingBatch.length));
      }
      pos+=Math.max(1,qStr.length);
     }
    }
    cursor+=stepChunk;
    chunksScanned++;
    onProgress({scannedBytes:Math.min(total,cursor),totalBytes:total,matches:matches.length});
    if(chunksScanned%policy.largeSearchYieldChunks===0)await yieldToEventLoop();
   }
   if(matches.length>=maxMatches&&cursor<total)truncated=true;
  }catch(err){
   if(combined.aborted||err?.name==='AbortError')cancelled=true;
   else throw err;
  }finally{
   if(activeSearchController===ctrl)activeSearchController=null;
  }
  if(pendingBatch.length)onBatch(pendingBatch.splice(0,pendingBatch.length));
  return Object.freeze({matches,count:matches.length,truncated,nextOffset:Math.min(total,cursor),cancelled});
 }

 // Outline scoped strictly to current window with global line numbers (PR-09).
 function extractWindowOutline(tree){
  const text=rawWindowText.replace(/\r\n/g,'\n');
  const rawItems=extractOutlineFromSyntaxTree(tree,text,languageId,{
   maxItems:policy.maxOutlineItems,
   maxBytes:policy.maxOutlineBytes,
  });
  const shift=items=>items.map(it=>({
   ...it,
   line:windowStartLine+it.line-1,
   children:it.children?.length?shift(it.children):[],
  }));
  return Object.freeze({scope:'WINDOW',startLine:windowStartLine,items:shift(rawItems)});
 }

 function searchCurrentWindow(query,{caseSensitive=false}={}){
  return searchDocumentText(rawWindowText.replace(/\r\n/g,'\n'),query,{maxMatches:policy.maxSearchMatches,caseSensitive});
 }

 async function undo({signal}={}){
  if(!journal)return null;
  const res=journal.undo();
  if(!res)return null;
  const win=await loadWindowAt(Math.max(bomBytes,res.affectedOffset-Math.floor(boundedWindow*0.25)),{signal});
  return Object.freeze({...res,...win,windowStartLine});
 }

 async function redo({signal}={}){
  if(!journal)return null;
  const res=journal.redo();
  if(!res)return null;
  const win=await loadWindowAt(Math.max(bomBytes,res.affectedOffset-Math.floor(boundedWindow*0.25)),{signal});
  return Object.freeze({...res,...win,windowStartLine});
 }

 async function save({signal,onProgress=()=>{}}={}){
  if(disposed||!journal)throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/large-controller.mjs:save','Controller unavailable');
  if(readonly)throw createLocatedError('PERMISSION_DENIED','modules/code-editor/large-controller.mjs:save','Document is read-only');
  if(saving)throw createLocatedError('SAVE_IN_PROGRESS','modules/code-editor/large-controller.mjs:save','Commit already in flight');
  if(!journal.isDirty())return Object.freeze({noop:true,bytesWritten:journal.getLogicalSize()});
  saving=true;
  const started=now();
  try{
   const result=await commitLargeDocument({
    journal,
    readOrigRange,
    target:{
     atomicity:io.atomicity,
     openWriter:opts=>io.openLargeWriter(opts),
     computeStreamingSha256:typeof io.computeStreamingSha256==='function'?opts=>io.computeStreamingSha256(opts):undefined,
    },
    journalStore,
    journalStoreKey,
    verifyAccess:async op=>{
     if(typeof io.checkAccess==='function'){
      const a=await io.checkAccess();
      if(op==='W'&&a?.canWrite===false)throw createLocatedError('RWXD_DENIED','modules/code-editor/large-controller.mjs:save','Write permission revoked');
      if(op==='R'&&a?.canRead===false)throw createLocatedError('RWXD_DENIED','modules/code-editor/large-controller.mjs:save','Read permission revoked');
     }
    },
    verifyVersion:async()=>{
     if(typeof io.verifyCurrentVersion==='function'){
      await io.verifyCurrentVersion({expectedFingerprint:baseFingerprint,signal});
     }
    },
    verifyCollab,
    estimateFreeBytes,
    indexBytes:0,
    chunkBytes:policy.largeCommitChunkBytes,
    onProgress,
    signal,
   });
   // Refresh reader/index/journal against the newly committed authoritative file.
   const nextMeta=typeof io.stat==='function'?await io.stat({signal}):{...meta,size:result.bytesWritten,fingerprint:`${result.bytesWritten}:${result.sha256.slice(0,16)}`};
   meta=nextMeta;
   baseFingerprint=nextMeta.fingerprint||`${nextMeta.size}:${result.sha256.slice(0,16)}`;
   reader=createByteRangeReader({
    size:nextMeta.size,
    readRange:(o,l,opts)=>io.readRange(o,l,opts),
    chunkBytes:policy.largeChunkBytes,
    lineAlignMaxBytes:policy.largeLineAlignMaxBytes,
   });
   await reader.probe({signal});
   await journal.resetAfterCommit({newSize:nextMeta.size,newFingerprint:baseFingerprint});
   await lineIndex?.clear?.();
   lineIndex=createSparseLineIndex({
    reader,
    fileId,
    versionFingerprint:baseFingerprint,
    strideBytes:policy.largeIndexStrideBytes,
    maxCheckpoints:policy.largeIndexMaxCheckpoints,
    store:indexStore,
    bomBytes,
   });
   conflictInfo=null;
   log('LARGE_EDITOR_COMMIT','SUCCESS',{operation_id:result.operationId,duration_ms:Math.max(0,now()-started),attributes:{bytesWritten:result.bytesWritten,atomicity:result.atomicity}});
   return result;
  }catch(err){
   if(err?.code==='STREAM_VERSION_CONFLICT'||err?.code==='CONFLICT'){
    conflictInfo=Object.freeze({code:err.code,reason:err.reason,location:err.location});
   }
   log('LARGE_EDITOR_COMMIT',err?.code==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR',{duration_ms:Math.max(0,now()-started),error_code:err?.code||'ERROR',error_location:err?.location||null,error_reason:err?.reason||err?.message||null});
   throw err;
  }finally{
   saving=false;
  }
 }

 async function reload({signal}={}){
  indexController?.abort();
  activeSearchController?.abort();
  await journal?.clear();
  await journalStore?.del(journalStoreKey).catch(()=>{});
  conflictInfo=null;
  return open({editable:!readonly,signal});
 }

 function cancelSearch(){
  activeSearchController?.abort();
 }

 function cancelIndex(){
  indexController?.abort();
  return indexTask;
 }

 function dispose(){
  disposed=true;
  indexController?.abort();
  activeSearchController?.abort();
  journal?.dispose();
  reader=null;
  lineIndex=null;
  journal=null;
  rawWindowText='';
 }

 return Object.freeze({
  open,
  applyWindowChange,
  gotoLine,
  jumpToByteOffset,
  searchStream,
  searchCurrentWindow,
  extractWindowOutline,
  undo,
  redo,
  save,
  reload,
  cancelSearch,
  cancelIndex,
  dispose,
  getState:()=>Object.freeze({
   mode:'WINDOWED',
   totalBytes:journal?.getLogicalSize()??meta?.size??0,
   originalBytes:meta?.size??0,
   windowBytes:boundedWindow,
   windowStartByte,
   windowEndByte,
   windowStartLine,
   longLineClamped,
   maxLineLen,
   syntaxMode:syntaxInfo.mode,
   syntaxReason:syntaxInfo.reason,
   dirty:journal?.isDirty()??false,
   canUndo:journal?.canUndo()??false,
   canRedo:journal?.canRedo()??false,
   readonly,
   readonlyReason,
   saving,
   conflictInfo,
   indexStats:lineIndex?.getStats()??null,
   journalHeapBytes:journal?.getHeapBytes()??0,
   journalSpilledBytes:journal?.getSpilledBytes()??0,
   pieceCount:journal?.getPieceCount()??0,
  }),
 });
}
