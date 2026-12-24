// Transactional Piece-Table Edit Journal, Storage Budget Preflight, & Streaming Commit (PR-05, PR-06, PR-07).
// Never mutates the original file directly; never loads a 1,000 MB document into JS RAM.
import {CODE_EDITOR_POLICY} from '../core/ai-main-core.mjs';
import {estimateStorageFree} from '../core/resource-policy-linker.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

const enc=new TextEncoder();

function countBytesNewlines(bytes){
 let n=0;
 for(let i=0;i<bytes.length;i++)if(bytes[i]===10)n++;
 return n;
}

function toBase64(bytes){
 let s='';
 for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(s);
}

function fromBase64(b64){
 const raw=atob(b64);
 const out=new Uint8Array(raw.length);
 for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
 return out;
}

function clonePiece(p){
 return p.source==='orig'
  ?{source:'orig',offset:p.offset,length:p.length}
  :{source:'insert',offset:p.offset,length:p.length,chunkId:p.chunkId??null,bytes:p.bytes??null,newlines:p.newlines??0};
}

export function createEditJournal({
 originalSize,
 fileId='anon',
 baseFingerprint='',
 chunkStore=null,
 spillBytes=CODE_EDITOR_POLICY.largeJournalSpillBytes,
 heapBudgetBytes=CODE_EDITOR_POLICY.largeJournalHeapBudgetBytes,
}){
 if(!Number.isSafeInteger(originalSize)||originalSize<0){
  throw createLocatedError('CODE_EDITOR_INVALID_FILE','modules/code-editor/edit-journal.mjs:createEditJournal','Invalid originalSize');
 }
 const journalPrefix=`jnl:${fileId}:`;
 let pieces=originalSize>0?[{source:'orig',offset:0,length:originalSize}]:[];
 let logicalSize=originalSize;
 let revision=0;
 let heapBytes=0;
 let totalInsertedBytes=0;
 let spilledBytes=0;
 let undoStack=[];
 let redoStack=[];
 let activeOpIds=new Set();
 let ownedChunkIds=new Set();
 let pendingState='CLEAN';
 let pendingOperationId=null;

 function isDirty(){
  if(pieces.length===0)return originalSize!==0;
  if(pieces.length===1){
   const p=pieces[0];
   return !(p.source==='orig'&&p.offset===0&&p.length===originalSize);
  }
  return true;
 }

 function recomputeHeapBytes(){
  let total=0;
  for(const p of pieces)if(p.source==='insert'&&p.bytes)total+=p.bytes.byteLength;
  heapBytes=total;
 }

 async function storeInsertBytes(rawBytes,opId){
  const bytes=rawBytes instanceof Uint8Array?rawBytes:enc.encode(String(rawBytes??''));
  if(!bytes.byteLength)return null;
  totalInsertedBytes+=bytes.byteLength;
  const shouldSpill=Boolean(chunkStore&&(bytes.byteLength>spillBytes||heapBytes+bytes.byteLength>heapBudgetBytes));
  if(shouldSpill){
   const chunkId=`${journalPrefix}${opId||crypto.randomUUID()}:${ownedChunkIds.size}`;
   await chunkStore.put(chunkId,bytes);
   ownedChunkIds.add(chunkId);
   spilledBytes+=bytes.byteLength;
   return {source:'insert',offset:0,length:bytes.byteLength,chunkId,bytes:null,newlines:countBytesNewlines(bytes)};
  }
  heapBytes+=bytes.byteLength;
  return {source:'insert',offset:0,length:bytes.byteLength,chunkId:null,bytes:bytes.slice(),newlines:countBytesNewlines(bytes)};
 }

 function splicePieces(currentPieces,start,deleteLength,insertPiece){
  const end=start+deleteLength;
  const out=[];
  let cursor=0;
  let inserted=false;

  for(const p of currentPieces){
   const pStart=cursor;
   const pEnd=cursor+p.length;
   cursor=pEnd;

   if(pEnd<=start){
    out.push(p);
    continue;
   }
   if(pStart>=end){
    if(!inserted){
     if(insertPiece)out.push(insertPiece);
     inserted=true;
    }
    out.push(p);
    continue;
   }
   // Left remainder before splice start
   if(pStart<start){
    const keepLen=start-pStart;
    out.push({...p,length:keepLen});
   }
   if(!inserted){
    if(insertPiece)out.push(insertPiece);
    inserted=true;
   }
   // Right remainder after splice end
   if(pEnd>end){
    const trimLeft=end-pStart;
    out.push({...p,offset:p.offset+trimLeft,length:pEnd-end});
   }
  }
  if(!inserted&&insertPiece)out.push(insertPiece);

  // Merge adjacent original pieces when contiguous.
  const merged=[];
  for(const p of out){
   if(p.length<=0)continue;
   const prev=merged.at(-1);
   if(prev&&prev.source==='orig'&&p.source==='orig'&&prev.offset+prev.length===p.offset){
    prev.length+=p.length;
   }else{
    merged.push(p);
   }
  }
  return merged;
 }

 async function applyEdit({offset,deleteLength=0,insertBytes=new Uint8Array(0),opId=null}={}){
  const rawInsert=insertBytes instanceof Uint8Array?insertBytes:enc.encode(String(insertBytes??''));
  if(!Number.isSafeInteger(offset)||offset<0||offset>logicalSize){
   throw createLocatedError('INVALID_RANGE','modules/code-editor/edit-journal.mjs:applyEdit',`Edit offset ${offset} out of range [0, ${logicalSize}]`);
  }
  if(!Number.isSafeInteger(deleteLength)||deleteLength<0||offset+deleteLength>logicalSize){
   throw createLocatedError('INVALID_RANGE','modules/code-editor/edit-journal.mjs:applyEdit',`Delete range [${offset}, ${offset+deleteLength}] exceeds logicalSize ${logicalSize}`);
  }
  const id=opId||'op_'+crypto.randomUUID().replaceAll('-','');
  if(activeOpIds.has(id)){
   return Object.freeze({opId:id,duplicate:true,revision,logicalSize,byteDelta:0});
  }
  if(deleteLength===0&&rawInsert.byteLength===0){
   return Object.freeze({opId:id,noop:true,revision,logicalSize,byteDelta:0});
  }
  const insertPiece=await storeInsertBytes(rawInsert,id);
  undoStack.push({pieces:pieces.map(clonePiece),logicalSize,revision,affectedOffset:offset});
  redoStack=[];
  pieces=splicePieces(pieces,offset,deleteLength,insertPiece);
  const byteDelta=rawInsert.byteLength-deleteLength;
  logicalSize+=byteDelta;
  revision++;
  activeOpIds.add(id);
  recomputeHeapBytes();
  pendingState='DIRTY';
  return Object.freeze({opId:id,revision,byteDelta,logicalSize,spilled:Boolean(insertPiece?.chunkId)});
 }

 function undo(){
  if(!undoStack.length)return null;
  const prev=undoStack.pop();
  redoStack.push({pieces:pieces.map(clonePiece),logicalSize,revision,affectedOffset:prev.affectedOffset});
  pieces=prev.pieces;
  logicalSize=prev.logicalSize;
  revision++;
  recomputeHeapBytes();
  pendingState=isDirty()?'DIRTY':'CLEAN';
  return Object.freeze({affectedOffset:prev.affectedOffset,logicalSize,revision,dirty:isDirty()});
 }

 function redo(){
  if(!redoStack.length)return null;
  const next=redoStack.pop();
  undoStack.push({pieces:pieces.map(clonePiece),logicalSize,revision,affectedOffset:next.affectedOffset});
  pieces=next.pieces;
  logicalSize=next.logicalSize;
  revision++;
  recomputeHeapBytes();
  pendingState=isDirty()?'DIRTY':'CLEAN';
  return Object.freeze({affectedOffset:next.affectedOffset,logicalSize,revision,dirty:isDirty()});
 }

 async function readPieceSlice(p,localOffset,len,{readOrigRange,signal}){
  signal?.throwIfAborted?.();
  if(p.source==='orig'){
   return readOrigRange(p.offset+localOffset,len,{signal});
  }
  if(p.bytes){
   return p.bytes.subarray(p.offset+localOffset,p.offset+localOffset+len);
  }
  if(p.chunkId&&chunkStore){
   const full=await chunkStore.get(p.chunkId);
   if(!full)throw createLocatedError('JOURNAL_CHUNK_MISSING','modules/code-editor/edit-journal.mjs:readPieceSlice',`Missing spilled chunk ${p.chunkId}`);
   return full.subarray(p.offset+localOffset,p.offset+localOffset+len);
  }
  throw createLocatedError('JOURNAL_CHUNK_MISSING','modules/code-editor/edit-journal.mjs:readPieceSlice','Insert piece has neither inline bytes nor chunkStore entry');
 }

 async function readLogicalRange(offset,length,{readOrigRange,signal}={}){
  signal?.throwIfAborted?.();
  const lo=Math.max(0,Math.min(logicalSize,offset));
  const hi=Math.max(lo,Math.min(logicalSize,lo+Math.max(0,length)));
  if(hi===lo)return new Uint8Array(0);
  const out=new Uint8Array(hi-lo);
  let outPos=0,cursor=0;
  for(const p of pieces){
   const pStart=cursor,pEnd=cursor+p.length;
   cursor=pEnd;
   if(pEnd<=lo)continue;
   if(pStart>=hi)break;
   const takeStart=Math.max(0,lo-pStart);
   const takeEnd=Math.min(p.length,hi-pStart);
   const slice=await readPieceSlice(p,takeStart,takeEnd-takeStart,{readOrigRange,signal});
   out.set(slice,outPos);
   outPos+=slice.byteLength;
  }
  return out;
 }

 async function* streamAllChunks({readOrigRange,chunkBytes=CODE_EDITOR_POLICY.largeCommitChunkBytes,signal}={}){
  for(const p of pieces){
   let pOff=0;
   while(pOff<p.length){
    signal?.throwIfAborted?.();
    const take=Math.min(chunkBytes,p.length-pOff);
    const slice=await readPieceSlice(p,pOff,take,{readOrigRange,signal});
    yield slice;
    pOff+=slice.byteLength;
   }
  }
 }

 function serializePiece(p){
  if(p.source==='orig')return {s:'o',o:p.offset,l:p.length};
  return p.chunkId
   ?{s:'i',o:p.offset,l:p.length,c:p.chunkId,n:p.newlines||0}
   :{s:'i',o:p.offset,l:p.length,b:toBase64(p.bytes),n:p.newlines||0};
 }

 function deserializePiece(p){
  if(p.s==='o')return {source:'orig',offset:p.o,length:p.l};
  return p.c
   ?{source:'insert',offset:p.o,length:p.l,chunkId:p.c,bytes:null,newlines:p.n||0}
   :{source:'insert',offset:p.o,length:p.l,chunkId:null,bytes:fromBase64(p.b),newlines:p.n||0};
 }

 function serialize(){
  return {
   schema:1,
   fileId,
   baseFingerprint,
   originalSize,
   logicalSize,
   revision,
   pendingState,
   pendingOperationId,
   pieces:pieces.map(serializePiece),
   ownedChunkIds:[...ownedChunkIds],
  };
 }

 function restore(snapshot){
  if(!snapshot||snapshot.schema!==1||snapshot.fileId!==fileId)return false;
  if(snapshot.baseFingerprint!==baseFingerprint||snapshot.originalSize!==originalSize){
   throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/edit-journal.mjs:restore','Saved journal does not match current file version');
  }
  pieces=snapshot.pieces.map(deserializePiece);
  logicalSize=snapshot.logicalSize;
  revision=snapshot.revision;
  pendingState=snapshot.pendingState||'DIRTY';
  pendingOperationId=snapshot.pendingOperationId||null;
  ownedChunkIds=new Set(snapshot.ownedChunkIds||[]);
  undoStack=[];
  redoStack=[];
  recomputeHeapBytes();
  return true;
 }

 function markState(state,opId=null){
  pendingState=state;
  pendingOperationId=opId;
 }

 async function clear(){
  if(chunkStore){
   for(const id of ownedChunkIds)await chunkStore.del(id).catch(()=>{});
  }
  ownedChunkIds.clear();
  pieces=originalSize>0?[{source:'orig',offset:0,length:originalSize}]:[];
  logicalSize=originalSize;
  heapBytes=0;
  totalInsertedBytes=0;
  spilledBytes=0;
  undoStack=[];
  redoStack=[];
  activeOpIds.clear();
  pendingState='CLEAN';
  pendingOperationId=null;
 }

 async function resetAfterCommit({newSize,newFingerprint}){
  if(chunkStore){
   for(const id of ownedChunkIds)await chunkStore.del(id).catch(()=>{});
  }
  ownedChunkIds.clear();
  originalSize=newSize;
  baseFingerprint=newFingerprint;
  pieces=newSize>0?[{source:'orig',offset:0,length:newSize}]:[];
  logicalSize=newSize;
  heapBytes=0;
  totalInsertedBytes=0;
  spilledBytes=0;
  undoStack=[];
  redoStack=[];
  activeOpIds.clear();
  pendingState='CLEAN';
  pendingOperationId=null;
 }

 function dispose(){
  pieces=[];
  undoStack=[];
  redoStack=[];
  activeOpIds.clear();
  heapBytes=0;
 }

 return Object.freeze({
  applyEdit,
  undo,
  redo,
  readLogicalRange,
  streamAllChunks,
  serialize,
  restore,
  markState,
  clear,
  resetAfterCommit,
  dispose,
  isDirty,
  canUndo:()=>undoStack.length>0,
  canRedo:()=>redoStack.length>0,
  getLogicalSize:()=>logicalSize,
  getOriginalSize:()=>originalSize,
  getRevision:()=>revision,
  getBaseFingerprint:()=>baseFingerprint,
  getPieceCount:()=>pieces.length,
  getHeapBytes:()=>heapBytes,
  getSpilledBytes:()=>spilledBytes,
  getJournalBytes:()=>totalInsertedBytes,
  getPendingState:()=>({state:pendingState,operationId:pendingOperationId}),
 });
}

export async function checkCommitStorageBudget({
 outputBytes,
 journalBytes=0,
 indexBytes=0,
 estimateFreeBytes=null,
 policy=CODE_EDITOR_POLICY,
}={}){
 const reserve=Math.max(policy.largeReserveMinBytes,Math.ceil(outputBytes*policy.largeReserveRatio));
 const requiredBytes=outputBytes+journalBytes+indexBytes+reserve;
 const available=typeof estimateFreeBytes==='function'
  ?await estimateFreeBytes()
  :await estimateStorageFree();
 if(typeof available==='number'&&Number.isFinite(available)&&available>=0){
  const ok=available>=requiredBytes;
  return Object.freeze({
   ok,
   availableBytes:available,
   requiredBytes,
   reserveBytes:reserve,
   shortfallBytes:ok?0:requiredBytes-available,
   storageQuotaUnknown:false,
   recoveryHint:ok?null:'Free device disk space or export edited ranges before retrying commit.',
  });
 }
 return Object.freeze({
  ok:true,
  availableBytes:null,
  requiredBytes,
  reserveBytes:reserve,
  shortfallBytes:0,
  storageQuotaUnknown:true,
  recoveryHint:null,
 });
}

// Streaming, verified commit for large files (PR-06, PR-07).
// Never constructs a full-file Uint8Array/string; preserves journal on failure/conflict/UNKNOWN_OUTCOME.
export async function commitLargeDocument({
 journal,
 readOrigRange,
 target,
 journalStore=null,
 journalStoreKey=null,
 verifyAccess=async()=>{},
 verifyVersion=async()=>{},
 verifyCollab=null,
 estimateFreeBytes=null,
 indexBytes=0,
 chunkBytes=CODE_EDITOR_POLICY.largeCommitChunkBytes,
 onProgress=()=>{},
 signal,
 verifyPostCommitSha256=true,
}){
 if(!journal||typeof readOrigRange!=='function'||!target||typeof target.openWriter!=='function'){
  throw new TypeError('LARGE_COMMIT_INVALID_ARGS');
 }
 const opId='ce_lcommit_'+crypto.randomUUID().replaceAll('-','');
 const expectedBytes=journal.getLogicalSize();

 // 1. Preflight permissions, version, collab fence, and storage budget before touching target.
 signal?.throwIfAborted?.();
 await verifyAccess('W');
 await verifyVersion();
 if(typeof verifyCollab==='function')await verifyCollab();
 const budget=await checkCommitStorageBudget({
  outputBytes:expectedBytes,
  journalBytes:journal.getSpilledBytes(),
  indexBytes,
  estimateFreeBytes,
 });
 if(!budget.ok){
  const err=createLocatedError('CODE_EDITOR_INSUFFICIENT_STORAGE','modules/code-editor/edit-journal.mjs:commitLargeDocument',`Need ${budget.requiredBytes} bytes, available ${budget.availableBytes} bytes`,budget.recoveryHint);
  err.budget=budget;
  throw err;
 }

 // 2. Persist COMMITTING marker if journalStore is provided.
 journal.markState('COMMITTING',opId);
 if(journalStore&&journalStoreKey){
  try{await journalStore.put(journalStoreKey,journal.serialize());}catch{/* Best effort marker */}
 }

 const writer=await target.openWriter({operationId:opId,expectedBytes,signal});
 const atomicity=writer.atomicity||target.atomicity||'NON_ATOMIC_COMMIT';
 let bytesWritten=0;
 let closed=false;
 const hasher=sha256.create();
 try{
  let chunkIndex=0;
  for await(const chunk of journal.streamAllChunks({readOrigRange,chunkBytes,signal})){
   signal?.throwIfAborted?.();
   if(chunkIndex%8===0)await verifyAccess('W');
   try{
    await writer.write(chunk);
   }catch(writeErr){
    const quota=writeErr?.name==='QuotaExceededError'||writeErr?.code==='ENOSPC'||writeErr?.code==='CODE_EDITOR_INSUFFICIENT_STORAGE';
    throw createLocatedError(
     quota?'CODE_EDITOR_INSUFFICIENT_STORAGE':'LARGE_COMMIT_WRITE_FAILED',
     'modules/code-editor/edit-journal.mjs:commitLargeDocument',
     writeErr?.message||'Stream write failed'
    );
   }
   hasher.update(chunk);
   bytesWritten+=chunk.byteLength;
   chunkIndex++;
   onProgress({phase:'WRITING',bytesWritten,totalBytes:expectedBytes,operationId:opId});
  }
  if(bytesWritten!==expectedBytes){
   throw createLocatedError('LARGE_COMMIT_SIZE_MISMATCH','modules/code-editor/edit-journal.mjs:commitLargeDocument',`Wrote ${bytesWritten} bytes, expected ${expectedBytes}`);
  }
  // 3. Re-check version & permission right before final commit boundary.
  signal?.throwIfAborted?.();
  await verifyAccess('W');
  await verifyVersion();

  // 4. Non-atomic close / atomic rename boundary.
  try{
   onProgress({phase:'FINALIZING',bytesWritten,totalBytes:expectedBytes,operationId:opId});
   await writer.close();
   closed=true;
  }catch(closeErr){
   const err=createLocatedError('UNKNOWN_OUTCOME','modules/code-editor/edit-journal.mjs:commitLargeDocument',`Commit finalize failed (${closeErr?.message||'unknown'}); journal preserved`);
   err.atomicity=atomicity;
   throw err;
  }

  const expectedSha256=hasher.hex();

  // 5. Post-commit integrity check (size + streaming SHA-256).
  if(verifyPostCommitSha256&&typeof target.computeStreamingSha256==='function'){
   onProgress({phase:'VERIFYING',bytesWritten,totalBytes:expectedBytes,operationId:opId});
   const verified=await target.computeStreamingSha256({signal,onProgress});
   if(verified.size!==expectedBytes||verified.sha256!==expectedSha256){
    const err=createLocatedError('UNKNOWN_OUTCOME','modules/code-editor/edit-journal.mjs:commitLargeDocument',`Post-commit verification mismatch (expected ${expectedBytes}/${expectedSha256.slice(0,12)}, got ${verified.size}/${String(verified.sha256).slice(0,12)})`);
    err.atomicity=atomicity;
    throw err;
   }
  }

  journal.markState('CLEAN',null);
  if(journalStore&&journalStoreKey){
   await journalStore.del(journalStoreKey).catch(()=>{});
  }
  return Object.freeze({
   committed:true,
   operationId:opId,
   bytesWritten,
   sha256:expectedSha256,
   atomicity,
   verified:Boolean(verifyPostCommitSha256&&typeof target.computeStreamingSha256==='function'),
   budget,
  });
 }catch(err){
  if(!closed&&typeof writer.abort==='function'){
   await writer.abort().catch(()=>{});
  }
  if(err?.code!=='UNKNOWN_OUTCOME'){
   journal.markState('DIRTY',null);
   if(journalStore&&journalStoreKey){
    await journalStore.put(journalStoreKey,journal.serialize()).catch(()=>{});
   }
  }
  throw err;
 }
}
