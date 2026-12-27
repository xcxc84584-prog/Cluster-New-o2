// Code Editor Document Session & File IO Adapters (PRD-03, 18, 19, 21–27, 29).
// Separates editor state from authoritative storage, CAS, Stream, RWXDA, and Collab.
// Never talks to Neon directly and never overwrites conflicts silently.
import {CODE_EDITOR_POLICY,TRANSFER_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError,createLogTransmitter,evaluateRwxda} from '../artifact/text-security.mjs';
import {assertRuntimeReferencePayload,compactSettlements,createTextSettlement,verifyLeaseFence} from '../artifact/text-collab.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {digest,readMountedSnapshot,route,scan} from '../stream/core.mjs';
import {classifyCodeEditorFile,computeMinimalUtf8Patch,decodeEditorBytes,encodeEditorText} from './core.mjs';

const CONFLICT_CODES=new Set([
 'ARTIFACT_VERSION_CONFLICT',
 'ARTIFACT_REVISION_CONFLICT',
 'VERSION_CONFLICT',
 'STREAM_VERSION_CONFLICT',
 'CONFLICT',
]);

function asLocatedError(err,fallbackCode,location){
 if(err&&typeof err.code==='string'&&err.location)return err;
 const code=typeof err?.code==='string'?err.code:fallbackCode;
 const reason=typeof err?.message==='string'&&err.message?err.message:code;
 return createLocatedError(code,location,reason,err?.repair_hint??null);
}

export function createDocumentSession({io,audit=()=>true,actorId=null,source='chat',allowMarkdown=false,now=Date.now}={}){
 if(!io||typeof io.read!=='function')throw new TypeError('CODE_EDITOR_IO_REQUIRED');
 const tx=createLogTransmitter({pluginId:'code-editor',sink:audit,now});
 let state='CLOSED';
 let file=null;
 let sourceKind=io.sourceKind||'chat-artifact';
 let savedRevision=null;
 let savedVersion=null;
 let savedSha256=null;
 let savedText='';
 let eol='\n';
 let hasBom=false;
 let dirty=false;
 let pendingSave=false;
 let readonly=true;
 let readonlyReason=null;
 let conflictInfo=null;
 let epoch=0;
 let operationId=null;
 let controller=null;
 let classification=null;

 const snapshot=()=>Object.freeze({
  state,
  file,
  sourceKind,
  savedRevision,
  savedVersion,
  savedSha256,
  eol,
  hasBom,
  dirty,
  pendingSave,
  readonly,
  readonlyReason,
  conflictInfo,
  epoch,
  operationId,
  language:classification?.language??null,
  tier:classification?.tier??null,
 });

 function cancelInflight(){
  if(controller){controller.abort();controller=null;}
 }

 function logEvent(eventType,status,extra={}){
  try{
   tx.emit({
    category:'EC',
    event_type:eventType,
    task_id:extra.operation_id||operationId||'code-editor',
    operation_id:extra.operation_id||operationId,
    actor_id:actorId,
    status,
    severity:status==='ERROR'?'ERROR':status==='CANCELLED'?'WARN':'INFO',
    duration_ms:extra.duration_ms??null,
    error_code:extra.error_code??null,
    error_location:extra.error_location??null,
    error_reason:extra.error_reason??null,
    message:extra.message||eventType,
    attributes:{
     source,
     source_kind:sourceKind,
     tier:classification?.tier??null,
     extension:classification?.extension??null,
     ...(extra.attributes||{}),
    },
   });
  }catch{/* Never let logging break document safety. */}
 }

 async function open(targetFile,{editable=false,readOnlyReason=null,signal}={}){
  if(state==='DISPOSED')throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/session.mjs:open','Editor session disposed');
  cancelInflight();
  const runEpoch=++epoch;
  const opId='ce_open_'+crypto.randomUUID().replaceAll('-','');
  operationId=opId;
  const started=now();
  file=targetFile;
  conflictInfo=null;
  dirty=false;
  pendingSave=false;
  savedText='';
  classification=classifyCodeEditorFile(targetFile,{allowMarkdown});
  if(classification.route==='REJECT'){
   state='ERROR';
   const err=createLocatedError(classification.errorCode||'CODE_EDITOR_INVALID_FILE','modules/code-editor/session.mjs:open',classification.reason);
   logEvent('CODE_EDITOR_OPEN','ERROR',{operation_id:opId,duration_ms:Math.max(0,now()-started),error_code:err.code,error_location:err.location,error_reason:err.reason});
   throw err;
  }
  if(classification.route==='TEXT_VIEWER_PAGED'){
   state='CLOSED';
   return {route:'TEXT_VIEWER_PAGED',classification,session:snapshot()};
  }
  if(classification.route!=='CODE_EDITOR'){
   state='ERROR';
   const err=createLocatedError(classification.errorCode||'ARTIFACT_UNSUPPORTED_EXTENSION','modules/code-editor/session.mjs:open',classification.reason);
   throw err;
  }

  state='LOADING';
  const localController=new AbortController();
  controller=localController;
  const combined=signal?AbortSignal.any([signal,localController.signal]):localController.signal;
  logEvent('CODE_EDITOR_OPEN','STARTED',{operation_id:opId,message:'Opening code document'});
  try{
   const readResult=await io.read(targetFile,{signal:combined});
   if(runEpoch!==epoch||state==='DISPOSED')throw createLocatedError('CANCELLED','modules/code-editor/session.mjs:open','Open superseded by newer request');
   combined.throwIfAborted?.();
   const rawBytes=readResult instanceof Uint8Array?readResult:(readResult?.bytes??readResult?.text??'');
   const decoded=decodeEditorBytes(rawBytes,{maxBytes:CODE_EDITOR_POLICY.maxEditableBytes});
   file=readResult?.file??targetFile;
   savedText=decoded.text;
   eol=decoded.eol;
   hasBom=decoded.hasBom;
   savedSha256=readResult?.sha256??decoded.sha256;
   savedVersion=readResult?.version??file.artifactVersion??null;
   savedRevision=readResult?.revision??file.artifactRevision??null;
   const ioEditable=readResult?.editable!==undefined?Boolean(readResult.editable):true;
   readonly=!(editable&&ioEditable&&typeof io.save==='function');
   readonlyReason=readonly?(readResult?.readOnlyReason??readOnlyReason??(typeof io.save!=='function'?'READ_ONLY_ADAPTER':'READ_ONLY')):null;
   dirty=false;
   state='READY';
   logEvent('CODE_EDITOR_OPEN','SUCCESS',{
    operation_id:opId,
    duration_ms:Math.max(0,now()-started),
    message:'Code document opened',
    attributes:{size_bytes:decoded.byteLength,readonly,version:savedVersion,revision:savedRevision},
   });
   return {route:'CODE_EDITOR',text:savedText,classification,session:snapshot()};
  }catch(err){
   if(runEpoch!==epoch)throw asLocatedError(err,'CANCELLED','modules/code-editor/session.mjs:open');
   const aborted=combined.aborted||err?.name==='AbortError'||err?.code==='CANCELLED';
   const located=asLocatedError(err,aborted?'CANCELLED':'CODE_EDITOR_READ_FAILED','modules/code-editor/session.mjs:open');
   state=aborted?'CLOSED':'ERROR';
   logEvent('CODE_EDITOR_OPEN',aborted?'CANCELLED':'ERROR',{
    operation_id:opId,
    duration_ms:Math.max(0,now()-started),
    error_code:located.code,
    error_location:located.location,
    error_reason:located.reason,
   });
   throw located;
  }finally{
   if(controller===localController)controller=null;
  }
 }

 function markDirty(isDirty){
  if(state==='DISPOSED'||state==='CLOSED')return false;
  dirty=Boolean(isDirty);
  return dirty;
 }

 async function save(getCurrentText,{signal}={}){
  if(state==='DISPOSED')throw createLocatedError('CODE_EDITOR_DISPOSED','modules/code-editor/session.mjs:save','Editor session disposed');
  if(readonly)throw createLocatedError('PERMISSION_DENIED','modules/code-editor/session.mjs:save','Document is read-only');
  if(pendingSave)throw createLocatedError('SAVE_IN_PROGRESS','modules/code-editor/session.mjs:save','A save operation is already in flight');
  if(state!=='READY'&&state!=='CONFLICT')throw createLocatedError('CODE_EDITOR_NOT_READY','modules/code-editor/session.mjs:save',`Cannot save in state ${state}`);
  if(!dirty)return {noop:true,session:snapshot()};

  const runEpoch=epoch;
  const opId='ce_save_'+crypto.randomUUID().replaceAll('-','');
  operationId=opId;
  const started=now();
  const currentDocText=typeof getCurrentText==='function'?getCurrentText():String(getCurrentText??'');
  const encoded=encodeEditorText(currentDocText,{eol,hasBom,maxBytes:CODE_EDITOR_POLICY.maxEditableBytes});
  if(encoded.sha256===savedSha256){
   dirty=false;
   conflictInfo=null;
   state='READY';
   return {noop:true,session:snapshot()};
  }

  pendingSave=true;
  state='SAVING';
  const localController=new AbortController();
  controller=localController;
  const combined=signal?AbortSignal.any([signal,localController.signal]):localController.signal;
  logEvent('CODE_EDITOR_SAVE','STARTED',{operation_id:opId,message:'Saving code document'});
  try{
   const result=await io.save({
    file,
    text:encoded.text,
    normalizedText:currentDocText,
    bytes:encoded.bytes,
    sha256:encoded.sha256,
    savedText,
    eol,
    hasBom,
    expectedVersion:savedVersion,
    expectedRevision:savedRevision,
    operationId:opId,
    signal:combined,
   });
   if(runEpoch!==epoch||state==='DISPOSED')throw createLocatedError('CANCELLED','modules/code-editor/session.mjs:save','Save superseded by session change');
   if(!result||!result.file)throw createLocatedError('CODE_EDITOR_SAVE_RESULT_REQUIRED','modules/code-editor/session.mjs:save','Save adapter did not return an updated descriptor');
   file=result.file;
   savedText=currentDocText;
   savedSha256=result.sha256??encoded.sha256;
   savedVersion=result.version??result.file.artifactVersion??savedVersion;
   savedRevision=result.revision??result.file.artifactRevision??savedRevision;
   dirty=false;
   conflictInfo=null;
   state='READY';
   logEvent('CODE_EDITOR_SAVE','SUCCESS',{
    operation_id:opId,
    duration_ms:Math.max(0,now()-started),
    message:'Code document saved',
    attributes:{size_bytes:encoded.byteLength,version:savedVersion,revision:savedRevision,mode:result.mode??null},
   });
   return {saved:true,result,session:snapshot()};
  }catch(err){
   const aborted=combined.aborted||err?.name==='AbortError'||err?.code==='CANCELLED';
   const located=asLocatedError(err,aborted?'CANCELLED':'CODE_EDITOR_SAVE_FAILED','modules/code-editor/session.mjs:save');
   if(runEpoch===epoch&&state!=='DISPOSED'){
    // Always preserve user's draft and dirty flag on failure or conflict.
    dirty=true;
    if(CONFLICT_CODES.has(located.code)){
     state='CONFLICT';
     conflictInfo=Object.freeze({code:located.code,location:located.location,reason:located.reason,repair_hint:located.repair_hint||'Reload the latest version or copy your draft before retrying.'});
    }else{
     state='READY';
    }
   }
   logEvent('CODE_EDITOR_SAVE',aborted?'CANCELLED':located.code==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR',{
    operation_id:opId,
    duration_ms:Math.max(0,now()-started),
    error_code:located.code,
    error_location:located.location,
    error_reason:located.reason,
   });
   throw located;
  }finally{
   pendingSave=false;
   if(controller===localController)controller=null;
  }
 }

 async function reload({signal}={}){
  if(state==='DISPOSED'||!file)throw createLocatedError('CODE_EDITOR_NOT_READY','modules/code-editor/session.mjs:reload','No active document to reload');
  cancelInflight();
  const runEpoch=++epoch;
  const opId='ce_reload_'+crypto.randomUUID().replaceAll('-','');
  operationId=opId;
  const started=now();
  const localController=new AbortController();
  controller=localController;
  const combined=signal?AbortSignal.any([signal,localController.signal]):localController.signal;
  try{
   const fresh=await (typeof io.reload==='function'?io.reload(file,{signal:combined}):io.read(file,{signal:combined}));
   if(runEpoch!==epoch||state==='DISPOSED')throw createLocatedError('CANCELLED','modules/code-editor/session.mjs:reload','Reload superseded');
   const rawBytes=fresh instanceof Uint8Array?fresh:(fresh?.bytes??fresh?.text??'');
   const decoded=decodeEditorBytes(rawBytes,{maxBytes:CODE_EDITOR_POLICY.maxEditableBytes});
   file=fresh?.file??file;
   savedText=decoded.text;
   eol=decoded.eol;
   hasBom=decoded.hasBom;
   savedSha256=fresh?.sha256??decoded.sha256;
   savedVersion=fresh?.version??file.artifactVersion??savedVersion;
   savedRevision=fresh?.revision??file.artifactRevision??savedRevision;
   conflictInfo=null;
   dirty=false;
   state='READY';
   logEvent('CODE_EDITOR_RELOAD','SUCCESS',{operation_id:opId,duration_ms:Math.max(0,now()-started),attributes:{version:savedVersion,size_bytes:decoded.byteLength}});
   return {text:savedText,session:snapshot()};
  }catch(err){
   const located=asLocatedError(err,'CODE_EDITOR_RELOAD_FAILED','modules/code-editor/session.mjs:reload');
   logEvent('CODE_EDITOR_RELOAD','ERROR',{operation_id:opId,duration_ms:Math.max(0,now()-started),error_code:located.code,error_location:located.location,error_reason:located.reason});
   throw located;
  }finally{
   if(controller===localController)controller=null;
  }
 }

 async function download({signal}={}){
  if(!file||typeof io.download!=='function')throw createLocatedError('CODE_EDITOR_DOWNLOAD_UNAVAILABLE','modules/code-editor/session.mjs:download','Download callback unavailable');
  const opId='ce_dl_'+crypto.randomUUID().replaceAll('-','');
  const started=now();
  try{
   await io.download(file,{signal});
   logEvent('CODE_EDITOR_DOWNLOAD','SUCCESS',{operation_id:opId,duration_ms:Math.max(0,now()-started)});
  }catch(err){
   const located=asLocatedError(err,'CODE_EDITOR_DOWNLOAD_FAILED','modules/code-editor/session.mjs:download');
   logEvent('CODE_EDITOR_DOWNLOAD','ERROR',{operation_id:opId,duration_ms:Math.max(0,now()-started),error_code:located.code,error_location:located.location,error_reason:located.reason});
   throw located;
  }
 }

 async function reverifyAccess({signal}={}){
  if(typeof io.checkAccess!=='function'||!file||state==='CLOSED'||state==='DISPOSED')return snapshot();
  try{
   const access=await io.checkAccess(file,{signal});
   if(access?.canRead===false){
    readonly=true;
    readonlyReason=access.reason||'PERMISSION_REVOKED';
    state='ERROR';
   }else if(access?.canWrite===false&&!readonly){
    readonly=true;
    readonlyReason=access.reason||'PERMISSION_REVOKED';
   }
  }catch{
   readonly=true;
   readonlyReason='PERMISSION_REVOKED';
  }
  return snapshot();
 }

 function close(){
  if(state==='DISPOSED')return;
  const hadFile=Boolean(file);
  const opId=operationId;
  cancelInflight();
  epoch++;
  file=null;
  savedText='';
  savedSha256=null;
  savedVersion=null;
  savedRevision=null;
  dirty=false;
  pendingSave=false;
  conflictInfo=null;
  state='CLOSED';
  if(hadFile)logEvent('CODE_EDITOR_CLOSE','SUCCESS',{operation_id:opId,message:'Code document closed'});
 }

 function dispose(){
  close();
  state='DISPOSED';
 }

 return Object.freeze({open,save,reload,download,reverifyAccess,markDirty,close,dispose,getState:snapshot});
}

// Adapter 1: Chat / Artifact Text CLI (`write`/`patch` -> `validate` -> `commit` -> `export`).
// Reuses existing Artifact CLI, CAS guards, and optional Collab lease/settlement primitives.
export function createArtifactTextIoAdapter({
 runCommand,
 readFileBytes,
 downloadFile,
 reloadFile,
 getPendingId,
 setPendingId,
 clearPendingId,
 collab=null,
}){
 if(typeof runCommand!=='function'||typeof readFileBytes!=='function'){
  throw new TypeError('ARTIFACT_TEXT_IO_INVALID');
 }
 return Object.freeze({
  sourceKind:'chat-artifact',
  async read(file,{signal}={}){
   const loaded=await readFileBytes(file,{signal});
   const bytes=loaded instanceof Uint8Array?loaded:loaded.bytes;
   return {
    file:loaded?.file??file,
    bytes,
    version:file.artifactVersion??loaded?.version??0,
    revision:file.artifactRevision??loaded?.revision??null,
    editable:loaded?.editable,
   };
  },
  async reload(file,{signal}={}){
   if(typeof reloadFile==='function')return reloadFile(file,{signal});
   return this.read(file,{signal});
  },
  async download(file,{signal}={}){
   if(typeof downloadFile!=='function')throw createLocatedError('CODE_EDITOR_DOWNLOAD_UNAVAILABLE','modules/code-editor/session.mjs:download','Download handler missing');
   return downloadFile(file,{signal});
  },
  async save({file,text,bytes,sha256,savedText,eol,hasBom,expectedVersion,signal,operationId}){
   // Optional Collab lease/fence/settlement check (PRD-26: reuses text-collab.mjs).
   if(collab){
    verifyLeaseFence({lease:collab.lease,currentFence:collab.currentFence,now:collab.now?.()??Date.now()});
    if(file.artifactId){
     const patchForCollab=computeMinimalUtf8Patch(savedText??'',text.replace(/\r\n/g,'\n'));
     if(patchForCollab){
      const stl=createTextSettlement({
       artifactId:file.artifactId,
       baseRevision:collab.baseRevision??0,
       agentId:collab.lease.agentId,
       fence:collab.lease.fence,
       offset:patchForCollab.offset,
       deleteLength:patchForCollab.deleteLength,
       insertRef:patchForCollab.insertBytes.byteLength>0?(collab.insertRef||'ref_inline'):null,
       insertLength:patchForCollab.insertBytes.byteLength,
       operationId,
      });
      const tx=compactSettlements([stl],{
       artifactId:file.artifactId,
       currentRevision:collab.baseRevision??0,
       currentFence:collab.currentFence,
      });
      if(tx.status==='CONFLICT'){
       const first=tx.conflicts[0];
       throw createLocatedError(first?.code||'COLLAB_RANGE_CONFLICT','modules/code-editor/session.mjs:artifactSave',first?.reason||'Settlement conflict');
      }
      if(collab.runtimeState)assertRuntimeReferencePayload(collab.runtimeState);
     }
    }
   }

   let id=file.artifactId||getPendingId?.(file)||null;
   if(!id){
    const created=await runCommand('artifact text create --name '+JSON.stringify(file.name),undefined,{signal});
    if(created?.status!=='SUCCESS'||!created.artifact_id){
     throw createLocatedError(created?.error?.code||'ARTIFACT_SAVE_FAILED',created?.error?.location||'modules/code-editor/session.mjs:artifactSave','Failed to create text artifact',created?.error?.repair_hint??null);
    }
    id=created.artifact_id;
    setPendingId?.(file,id);
   }

   const version=Number.isSafeInteger(expectedVersion)?expectedVersion:(file.artifactVersion??0);
   let wrote=null;
   let writeMode='WRITE';
   // Use incremental CoW patch for existing chunked artifacts (> 64 KiB) when smaller than half full write.
   const canPatch=Boolean(file.artifactId&&typeof savedText==='string'&&bytes.byteLength>CODE_EDITOR_POLICY.directEditableMaxBytes);
   const oldSerialized=canPatch?encodeEditorText(savedText,{eol,hasBom,maxBytes:CODE_EDITOR_POLICY.maxEditableBytes}).text:null;
   const patch=oldSerialized!==null?computeMinimalUtf8Patch(oldSerialized,text):null;
   const usePatch=Boolean(patch&&patch.insertBytes.byteLength<bytes.byteLength*0.5);

   try{
    if(usePatch){
     writeMode='PATCH';
     wrote=await runCommand(
      `artifact text patch --id ${id} --if-version ${version} --offset ${patch.offset} --delete-length ${patch.deleteLength} --content-ref content_inline`,
      patch.insertText,
      {signal}
     );
    }else{
     wrote=await runCommand(
      `artifact text write --id ${id} --if-version ${version} --content-ref content_inline`,
      text,
      {signal}
     );
    }
    if(wrote?.status!=='SUCCESS'){
     throw createLocatedError(wrote?.error?.code||'ARTIFACT_SAVE_FAILED',wrote?.error?.location||'modules/code-editor/session.mjs:artifactSave','Text artifact write failed',wrote?.error?.repair_hint??null);
    }
   }catch(err){
    if(err?.code!=='ARTIFACT_VERSION_CONFLICT')throw err;
    // Resume only if an earlier commit of this exact edit succeeded while card publish failed.
    const inspected=await runCommand(`artifact text inspect --id ${id}`,undefined,{signal});
    const current=inspected?.artifact;
    if(!current||current.version!==version+1||current.committed_sha256!==sha256||!['READY','EXPORTED','FAILED'].includes(current.state)){
     throw asLocatedError(err,'ARTIFACT_VERSION_CONFLICT','modules/code-editor/session.mjs:artifactSave');
    }
    wrote=null;
   }

   if(wrote){
    const revGuard=Number.isSafeInteger(wrote.artifact?.draft_revision)?` --if-revision ${wrote.artifact.draft_revision}`:'';
    const validated=await runCommand(`artifact text validate --id ${id}${revGuard}`,undefined,{signal});
    if(validated?.status!=='SUCCESS'){
     throw createLocatedError(validated?.error?.code||'ARTIFACT_VALIDATE_FAILED',validated?.error?.location||'modules/code-editor/session.mjs:artifactSave','Validation failed; draft retained',validated?.error?.repair_hint??null);
    }
    const committed=await runCommand(`artifact text commit --id ${id}${revGuard}`,undefined,{signal});
    if(committed?.status!=='SUCCESS'){
     throw createLocatedError(committed?.error?.code||'ARTIFACT_COMMIT_FAILED',committed?.error?.location||'modules/code-editor/session.mjs:artifactSave','Commit failed; draft retained',committed?.error?.repair_hint??null);
    }
   }
   const exported=await runCommand(`artifact text export --id ${id} --target chat`,undefined,{signal});
   if(exported?.status!=='SUCCESS'){
    throw createLocatedError(exported?.error?.code||'ARTIFACT_EXPORT_FAILED',exported?.error?.location||'modules/code-editor/session.mjs:artifactSave','Export to chat failed; committed version preserved',exported?.error?.repair_hint??null);
   }
   clearPendingId?.(file);
   const updatedFile=exported.updatedFile??{...file,artifactId:id,artifactVersion:exported.version??version+1,artifactHash:exported.sha256??sha256,size:exported.size??bytes.byteLength};
   return {
    file:updatedFile,
    version:updatedFile.artifactVersion??exported.version??version+1,
    revision:exported.revision??null,
    sha256:exported.sha256??sha256,
    mode:writeMode,
   };
  },
 });
}

// Adapter 2: Mounted local file IO (PRD-21..24).
// Always re-resolves handle identity via mounts.capability + relativePath + isSameEntry.
// Mount capability 'granted' NEVER substitutes for RWXDA authorization.
export function createMountedFileIoAdapter({
 mountRootId,
 relativePath=[],
 resourceId=null,
 mounts,
 permissions,
 approve=async()=>false,
 streamTransfer=null,
 directLimitBytes=TRANSFER_POLICY.threshold,
 downloadFile=null,
 verifyAuthority=async()=>{},
}){
 if(!mounts||typeof mounts.capability!=='function'||!permissions||typeof permissions.get!=='function'||!mountRootId){
  throw new TypeError('MOUNT_IO_INVALID');
 }
 const pathParts=Array.isArray(relativePath)?relativePath:String(relativePath||'').split('/').filter(Boolean);
 const fullResourceId=resourceId??pathParts.reduce((acc,part)=>childId(acc,part),mountRootId);
 let boundRoot=null;
 let boundRevision=null;
 let boundHandle=null;
 let lastSha256=null;
 let lastStamp=null;
 const stampOf=f=>`${f.size}:${f.lastModified}`;

 async function checkRwxda(operation){
  await verifyAuthority();
  const policy=await permissions.get(fullResourceId);
  const bit=({R:'10000',W:'01000',X:'00100',D:'00010'})[operation];
  const mode=policy?.[operation]??'-';
  const rules=mode==='A'?[bit.slice(0,4)+'1']:mode==='Q'?[bit]:[];
  const evalResult=evaluateRwxda({rules,operation});
  if(!evalResult.allowed){
   throw createLocatedError('RWXD_DENIED','modules/code-editor/session.mjs:checkRwxda',`Operation ${operation} denied for mounted resource`);
  }
  if(evalResult.decision==='QUERY'){
   const approved=await approve({kind:'resource',operation,resource:fullResourceId});
   if(!approved)throw createLocatedError('RWXD_DENIED','modules/code-editor/session.mjs:checkRwxda',`Operation ${operation} not approved`);
  }
  return policy;
 }

 async function resolveEntry(){
  const cap=await mounts.capability(mountRootId);
  if(boundRevision!==null&&(cap.revision!==boundRevision||cap.handle!==boundRoot)){
   throw createLocatedError('MOUNT_CHANGED','modules/code-editor/session.mjs:resolveEntry','Mount handle changed or was remounted');
  }
  let current=cap.handle;
  for(let i=0;i<pathParts.length;i++){
   const part=pathParts[i];
   current=i<pathParts.length-1
    ?await current.getDirectoryHandle(part)
    :await current.getFileHandle(part);
  }
  if(current.kind!=='file'){
   throw createLocatedError('INVALID_PATH','modules/code-editor/session.mjs:resolveEntry','Mounted path does not resolve to a file');
  }
  return {cap,handle:current};
 }

 async function verifyAccess(operation,{requireNative=true}={}){
  const policy=await checkRwxda(operation);
  const {cap,handle}=await resolveEntry();
  if(requireNative){
   const mode=operation==='W'?'readwrite':'read';
   if(typeof cap.handle.queryPermission!=='function'||await cap.handle.queryPermission({mode})!=='granted'){
    throw createLocatedError('BROWSER_PERMISSION_REQUIRED','modules/code-editor/session.mjs:verifyAccess',`Browser ${mode} permission required`);
   }
  }
  return {cap,handle,policy};
 }

 async function resolveHandleOnly(){
  const {handle}=await resolveEntry();
  return handle;
 }

 return Object.freeze({
  sourceKind:'mount',
  resourceId:fullResourceId,
  async openPreview({signal}={}){
   signal?.throwIfAborted();
   const {cap,handle,policy}=await verifyAccess('R');
   boundRoot=cap.handle;
   boundRevision=cap.revision;
   const verify=async requestSignal=>{
    signal?.throwIfAborted();
    requestSignal?.throwIfAborted();
    await verifyAuthority();
    const {R}=await permissions.get(fullResourceId);
    if(R!==policy.R)throw Error('RWXD_DENIED');
    const current=await resolveEntry();
    if(!await handle.isSameEntry(current.handle))throw Error('MOUNT_CHANGED');
    if(await cap.handle.queryPermission({mode:'read'})!=='granted')throw Error('BROWSER_PERMISSION_REQUIRED');
    signal?.throwIfAborted();
    requestSignal?.throwIfAborted();
   };
   const snapshot=await readMountedSnapshot({handle,resolve:resolveHandleOnly,verify});
   const metadata={name:snapshot.name,type:snapshot.type,size:snapshot.size};
   const checkVersion=async requestSignal=>{
    await verify(requestSignal);
    const live=await handle.getFile();
    if(live.name!==snapshot.name||stampOf(live)!==stampOf(snapshot))throw Error('VERSION_CONFLICT');
    requestSignal?.throwIfAborted();
   };
   return Object.freeze({
    file:Object.freeze(metadata),
    async read(begin,end,requestSignal){
     if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end<begin||end>snapshot.size)throw Error('VIEWER_RANGE_INVALID');
     await checkVersion(requestSignal);
     const bytes=new Uint8Array(await snapshot.slice(begin,end).arrayBuffer());
     await checkVersion(requestSignal);
     return bytes;
    },
    async download(){
     await checkVersion();
     return snapshot;
    },
   });
  },
  async checkAccess({requireNativeWrite=false}={}){
   try{
    await verifyAuthority();
    const readP=await permissions.get(fullResourceId);
    const canRead=readP?.R==='A'||readP?.R==='Q';
    const wantsWrite=readP?.W==='A'||readP?.W==='Q';
    const cap=await mounts.capability(mountRootId);
    const nativeRead=typeof cap.handle.queryPermission==='function'&&await cap.handle.queryPermission({mode:'read'})==='granted';
    if(!canRead||!nativeRead)return {canRead:false,canWrite:false,reason:'PERMISSION_REVOKED'};
    const canWrite=wantsWrite&&(!requireNativeWrite||await cap.handle.queryPermission({mode:'readwrite'})==='granted');
    return {canRead:true,canWrite,reason:canWrite?null:'RWXD_READ_ONLY'};
   }catch{
    return {canRead:false,canWrite:false,reason:'MOUNT_LOST'};
   }
  },
  async read(_file,{signal}={}){
   signal?.throwIfAborted?.();
   const {cap,handle,policy}=await verifyAccess('R');
   boundRoot=cap.handle;
   boundRevision=cap.revision;
   boundHandle=handle;
   const snapshot=await readMountedSnapshot({
    handle,
    resolve:resolveHandleOnly,
    verify:async()=>{signal?.throwIfAborted?.();await checkRwxda('R');},
   });
   const size=snapshot.size;
   if(size>CODE_EDITOR_POLICY.maxEditableBytes){
    return {file:{name:snapshot.name,size,type:snapshot.type||''},bytes:new Uint8Array(0),editable:false,readOnlyReason:'LARGE_PAGED_READONLY'};
   }
   const bytes=new Uint8Array(await snapshot.arrayBuffer());
   lastSha256=digest(bytes);
   lastStamp=stampOf(snapshot);
   return {
    file:{name:snapshot.name,size,type:snapshot.type||'',artifactVersion:null,_resourceId:fullResourceId},
    bytes,
    sha256:lastSha256,
    editable:policy?.W==='A'||policy?.W==='Q',
    readOnlyReason:(policy?.W==='A'||policy?.W==='Q')?null:'RWXD_READ_ONLY',
   };
  },
  async download(file,{signal}={}){
   await verifyAccess('R');
   if(typeof downloadFile==='function')return downloadFile(file,{signal});
   const snap=await boundHandle.getFile();
   return snap;
  },
  async save({file,bytes,sha256,signal,operationId}){
   signal?.throwIfAborted?.();
   const {cap,handle,policy}=await verifyAccess('W');
   const verifyWrite=async()=>{
    signal?.throwIfAborted();
    await verifyAuthority();
    const current=await permissions.get(fullResourceId);
    if(current?.W!==policy.W)throw createLocatedError('RWXD_DENIED','modules/code-editor/session.mjs:mountSave','Mounted write permission changed');
    const entry=await resolveEntry();
    if(entry.cap.revision!==cap.revision||entry.cap.handle!==cap.handle||!await handle.isSameEntry(entry.handle))
     throw createLocatedError('MOUNT_CHANGED','modules/code-editor/session.mjs:mountSave','Mount changed before save');
    if(await cap.handle.queryPermission({mode:'readwrite'})!=='granted')
     throw createLocatedError('BROWSER_PERMISSION_REQUIRED','modules/code-editor/session.mjs:mountSave','Browser write permission revoked');
    signal?.throwIfAborted();
   };
   if(boundHandle&&typeof handle.isSameEntry==='function'&&!await handle.isSameEntry(boundHandle)){
    throw createLocatedError('CONFLICT','modules/code-editor/session.mjs:mountSave','Mounted file identity changed before write');
   }
   const current=await handle.getFile();
   const currentSha=await scan(current,{verify:verifyWrite});
   if(lastSha256!==null&&currentSha!==lastSha256){
    throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:mountSave','Mounted file was modified externally','Reload the latest file or copy your draft before retrying.');
   }
   const before=stampOf(current);
   const mode=route({size:bytes.byteLength,limit:directLimitBytes});
   if(mode==='STREAM'){
    if(typeof streamTransfer!=='function'){
     throw createLocatedError('STREAM_NOT_CONFIGURED','modules/code-editor/session.mjs:mountSave','Stream transfer adapter required for large write');
    }
    const res=await streamTransfer({handle,bytes,sha256,baseVersion:currentSha,operationId,signal,verify:verifyWrite});
    lastSha256=sha256;
    boundHandle=handle;
    boundRoot=cap.handle;
    boundRevision=cap.revision;
    return {file:{...file,size:bytes.byteLength},sha256,mode:'STREAM',version:res?.revision??null};
   }
   if(typeof handle.createWritable!=='function'){
    throw createLocatedError('NOT_SUPPORTED','modules/code-editor/session.mjs:mountSave','Browser does not support createWritable');
   }
   const writer=await handle.createWritable({keepExistingData:false,mode:'exclusive'});
   let closed=false;
   try{
    await writer.write(bytes);
    await readMountedSnapshot({
     handle,
     resolve:resolveHandleOnly,
     verify:verifyWrite,
     compare:async snap=>{
      if(stampOf(snap)!==before||await scan(snap,{verify:verifyWrite})!==currentSha)
       throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:mountSave','Mounted file changed during write');
     },
    });
    // Non-atomic boundary between write() and close() in File System Access API.
    try{await writer.close();closed=true;}
    catch{throw createLocatedError('UNKNOWN_OUTCOME','modules/code-editor/session.mjs:mountSave','Mounted file close failed; external file state is uncertain');}
   }finally{
    if(!closed)await writer.abort?.().catch(()=>{});
   }
   const after=await handle.getFile();
   const afterSha=await scan(after,{verify:async()=>{}});
   if(afterSha!==sha256){
    throw createLocatedError('UNKNOWN_OUTCOME','modules/code-editor/session.mjs:mountSave','Post-write checksum mismatch on mounted file');
   }
   lastSha256=sha256;
   lastStamp=stampOf(after);
   return {file:{...file,size:after.size},sha256,mode:'DIRECT'};
  },
  // V1.1 large-file primitives (20-1,000 MB bounded window + streaming commit).
  async stat({signal}={}){
   signal?.throwIfAborted?.();
   const {cap,handle,policy}=await verifyAccess('R');
   boundRoot=cap.handle;
   boundRevision=cap.revision;
   boundHandle=handle;
   const snap=await readMountedSnapshot({
    handle,
    resolve:resolveHandleOnly,
    verify:async()=>{signal?.throwIfAborted?.();await checkRwxda('R');},
   });
   lastStamp=stampOf(snap);
   const head=new Uint8Array(await snap.slice(0,Math.min(snap.size,4096)).arrayBuffer());
   const tailOff=Math.max(0,snap.size-Math.min(snap.size,4096));
   const tail=tailOff>0?new Uint8Array(await snap.slice(tailOff,snap.size).arrayBuffer()):new Uint8Array(0);
   const fingerprint=`${snap.size}:${snap.lastModified}:${digest(head).slice(0,12)}:${digest(tail).slice(0,12)}`;
   return {
    name:snap.name,
    size:snap.size,
    lastModified:snap.lastModified,
    type:snap.type||'',
    fingerprint,
    editable:policy?.W==='A'||policy?.W==='Q',
    readOnlyReason:(policy?.W==='A'||policy?.W==='Q')?null:'RWXD_READ_ONLY',
    atomicity:'NON_ATOMIC_COMMIT',
   };
  },
  async readRange(offset,length,{signal}={}){
   signal?.throwIfAborted?.();
   const {handle}=await verifyAccess('R');
   if(boundHandle&&typeof handle.isSameEntry==='function'&&!await handle.isSameEntry(boundHandle)){
    throw createLocatedError('CONFLICT','modules/code-editor/session.mjs:mountReadRange','Mounted file identity changed');
   }
   const f=await handle.getFile();
   const lo=Math.max(0,Math.min(f.size,offset));
   const hi=Math.max(lo,Math.min(f.size,lo+Math.max(0,length)));
   return new Uint8Array(await f.slice(lo,hi).arrayBuffer());
  },
  async verifyCurrentVersion({expectedFingerprint,signal}={}){
   signal?.throwIfAborted?.();
   const {handle}=await verifyAccess('R');
   if(boundHandle&&typeof handle.isSameEntry==='function'&&!await handle.isSameEntry(boundHandle)){
    throw createLocatedError('CONFLICT','modules/code-editor/session.mjs:mountVerifyVersion','Mounted file identity changed');
   }
   const snap=await handle.getFile();
   if(lastStamp!==null&&stampOf(snap)!==lastStamp){
    throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:mountVerifyVersion','Mounted file was modified externally','Reload the latest file or copy your draft before retrying.');
   }
   if(expectedFingerprint){
    const head=new Uint8Array(await snap.slice(0,Math.min(snap.size,4096)).arrayBuffer());
    const tailOff=Math.max(0,snap.size-Math.min(snap.size,4096));
    const tail=tailOff>0?new Uint8Array(await snap.slice(tailOff,snap.size).arrayBuffer()):new Uint8Array(0);
    const currentFp=`${snap.size}:${snap.lastModified}:${digest(head).slice(0,12)}:${digest(tail).slice(0,12)}`;
    if(currentFp!==expectedFingerprint){
     throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:mountVerifyVersion','Mounted file content fingerprint changed externally','Reload the latest file or copy your draft before retrying.');
    }
   }
   return true;
  },
  async computeStreamingSha256({signal,onProgress}={}){
   const {handle}=await verifyAccess('R');
   const snap=await handle.getFile();
   const sha256=await scan(snap,{
    verify:async()=>{signal?.throwIfAborted?.();await checkRwxda('R');},
    progress:(phase,done,total)=>onProgress?.({phase,bytesWritten:done,totalBytes:total}),
   });
   lastStamp=stampOf(snap);
   lastSha256=sha256;
   return {size:snap.size,sha256};
  },
  async openLargeWriter({signal}={}){
   signal?.throwIfAborted?.();
   const {handle}=await verifyAccess('W');
   if(boundHandle&&typeof handle.isSameEntry==='function'&&!await handle.isSameEntry(boundHandle)){
    throw createLocatedError('CONFLICT','modules/code-editor/session.mjs:mountOpenLargeWriter','Mounted file identity changed');
   }
   if(typeof handle.createWritable!=='function'){
    throw createLocatedError('NOT_SUPPORTED','modules/code-editor/session.mjs:mountOpenLargeWriter','Browser does not support createWritable');
   }
   const writer=await handle.createWritable({keepExistingData:false,mode:'exclusive'});
   return {
    atomicity:'NON_ATOMIC_COMMIT',
    write:chunk=>writer.write(chunk),
    close:async()=>{await writer.close();boundHandle=handle;},
    abort:()=>writer.abort?.(),
   };
  },
 });
}

// Adapter 4: OPFS Workspace adapter with atomic temp-file move when supported (PR-06, PR-08).
export function createOpfsFileIoAdapter({
 dirHandle,
 filename,
 permissions=null,
 resourceId=null,
 approve=async()=>false,
 downloadFile=null,
}){
 if(!dirHandle||typeof dirHandle.getFileHandle!=='function'||!filename){
  throw new TypeError('OPFS_IO_INVALID');
 }
 let lastStamp=null;
 let lastFingerprint=null;
 const stampOf=f=>`${f.size}:${f.lastModified}`;
 const makeFingerprint=async snap=>{
  const head=new Uint8Array(await snap.slice(0,Math.min(snap.size,4096)).arrayBuffer());
  const tailOff=Math.max(0,snap.size-Math.min(snap.size,4096));
  const tail=tailOff>0?new Uint8Array(await snap.slice(tailOff,snap.size).arrayBuffer()):new Uint8Array(0);
  return `${snap.size}:${snap.lastModified}:${digest(head).slice(0,12)}:${digest(tail).slice(0,12)}`;
 };
 async function checkOp(op){
  if(!permissions||!resourceId)return {R:'A',W:'A',X:'-',D:'-'};
  const policy=await permissions.get(resourceId);
  const bit=({R:'10000',W:'01000',X:'00100',D:'00010'})[op];
  const mode=policy?.[op]??'-';
  const rules=mode==='A'?[bit.slice(0,4)+'1']:mode==='Q'?[bit]:[];
  const evalResult=evaluateRwxda({rules,operation:op});
  if(!evalResult.allowed)throw createLocatedError('RWXD_DENIED','modules/code-editor/session.mjs:opfsCheck',`Operation ${op} denied for OPFS resource`);
  if(evalResult.decision==='QUERY'){
   const ok=await approve({kind:'resource',operation:op,resource:resourceId});
   if(!ok)throw createLocatedError('RWXD_DENIED','modules/code-editor/session.mjs:opfsCheck',`Operation ${op} not approved`);
  }
  return policy;
 }
 async function getHandle(){
  return dirHandle.getFileHandle(filename,{create:false});
 }
 return Object.freeze({
  sourceKind:'opfs',
  resourceId,
  atomicity:'ATOMIC_RENAME_IF_SUPPORTED',
  async checkAccess(){
   try{
    if(!permissions||!resourceId)return {canRead:true,canWrite:true,reason:null};
    const p=await permissions.get(resourceId);
    const canRead=p?.R==='A'||p?.R==='Q';
    const canWrite=p?.W==='A'||p?.W==='Q';
    return {canRead,canWrite,reason:!canRead?'PERMISSION_REVOKED':canWrite?null:'RWXD_READ_ONLY'};
   }catch{
    return {canRead:false,canWrite:false,reason:'PERMISSION_REVOKED'};
   }
  },
  async stat({signal}={}){
   signal?.throwIfAborted?.();
   const policy=await checkOp('R');
   const fh=await getHandle();
   const snap=await fh.getFile();
   lastStamp=stampOf(snap);
   lastFingerprint=await makeFingerprint(snap);
   return {
    name:snap.name,
    size:snap.size,
    lastModified:snap.lastModified,
    type:snap.type||'',
    fingerprint:lastFingerprint,
    editable:policy?.W==='A'||policy?.W==='Q',
    readOnlyReason:(policy?.W==='A'||policy?.W==='Q')?null:'RWXD_READ_ONLY',
   };
  },
  async read(_file,{signal}={}){
   signal?.throwIfAborted?.();
   const policy=await checkOp('R');
   const fh=await getHandle();
   const snap=await fh.getFile();
   if(snap.size>CODE_EDITOR_POLICY.maxEditableBytes){
    return {file:{name:snap.name,size:snap.size,type:snap.type||''},bytes:new Uint8Array(0),editable:false,readOnlyReason:'USE_WINDOWED_MODE'};
   }
   const bytes=new Uint8Array(await snap.arrayBuffer());
   lastStamp=stampOf(snap);
   lastFingerprint=await makeFingerprint(snap);
   return {
    file:{name:snap.name,size:snap.size,type:snap.type||'',_resourceId:resourceId},
    bytes,
    sha256:digest(bytes),
    editable:policy?.W==='A'||policy?.W==='Q',
    readOnlyReason:(policy?.W==='A'||policy?.W==='Q')?null:'RWXD_READ_ONLY',
   };
  },
  async readRange(offset,length,{signal}={}){
   signal?.throwIfAborted?.();
   await checkOp('R');
   const fh=await getHandle();
   const snap=await fh.getFile();
   const lo=Math.max(0,Math.min(snap.size,offset));
   const hi=Math.max(lo,Math.min(snap.size,lo+Math.max(0,length)));
   return new Uint8Array(await snap.slice(lo,hi).arrayBuffer());
  },
  async verifyCurrentVersion({expectedFingerprint,signal}={}){
   signal?.throwIfAborted?.();
   await checkOp('R');
   const fh=await getHandle();
   const snap=await fh.getFile();
   if(lastStamp!==null&&stampOf(snap)!==lastStamp){
    throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:opfsVerify','OPFS file was modified externally','Reload the latest file or copy your draft before retrying.');
   }
   const fp=await makeFingerprint(snap);
   if(expectedFingerprint&&fp!==expectedFingerprint){
    throw createLocatedError('STREAM_VERSION_CONFLICT','modules/code-editor/session.mjs:opfsVerify','OPFS file fingerprint changed externally');
   }
   return true;
  },
  async computeStreamingSha256({signal,onProgress}={}){
   const fh=await getHandle();
   const snap=await fh.getFile();
   const sha256=await scan(snap,{
    verify:async()=>{signal?.throwIfAborted?.();await checkOp('R');},
    progress:(phase,done,total)=>onProgress?.({phase,bytesWritten:done,totalBytes:total}),
   });
   lastStamp=stampOf(snap);
   lastFingerprint=await makeFingerprint(snap);
   return {size:snap.size,sha256};
  },
  async save({file,bytes,sha256,signal}){
   signal?.throwIfAborted?.();
   await checkOp('W');
   const writer=await this.openLargeWriter({operationId:'small_'+Date.now(),expectedBytes:bytes.byteLength,signal});
   let closed=false;
   try{
    await writer.write(bytes);
    await writer.close();
    closed=true;
   }finally{if(!closed)await writer.abort?.().catch(()=>{});}
   const verified=await this.computeStreamingSha256({signal});
   if(verified.sha256!==sha256)throw createLocatedError('UNKNOWN_OUTCOME','modules/code-editor/session.mjs:opfsSave','OPFS post-write checksum mismatch');
   return {file:{...file,size:verified.size},sha256,mode:writer.atomicity};
  },
  async openLargeWriter({operationId,signal}={}){
   signal?.throwIfAborted?.();
   await checkOp('W');
   const probeHandle=await getHandle();
   const canAtomicMove=typeof probeHandle.move==='function';
   if(canAtomicMove){
    const tmpName=`.cluster-tmp-${String(operationId||crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g,'')}`;
    const tmpHandle=await dirHandle.getFileHandle(tmpName,{create:true});
    const writer=await tmpHandle.createWritable({keepExistingData:false});
    return {
     atomicity:'ATOMIC_RENAME',
     write:chunk=>writer.write(chunk),
     close:async()=>{
      await writer.close();
      await tmpHandle.move(dirHandle,filename);
     },
     abort:async()=>{
      await writer.abort?.().catch(()=>{});
      await dirHandle.removeEntry(tmpName).catch(()=>{});
     },
    };
   }
   const writer=await probeHandle.createWritable({keepExistingData:false});
   return {
    atomicity:'NON_ATOMIC_COMMIT',
    write:chunk=>writer.write(chunk),
    close:async()=>{await writer.close();},
    abort:()=>writer.abort?.(),
   };
  },
  async download(file,{signal}={}){
   await checkOp('R');
   if(typeof downloadFile==='function')return downloadFile(file,{signal});
   const fh=await getHandle();
   return fh.getFile();
  },
 });
}

// Streaming import helper so read-only / limited sources can move to OPFS without full-file buffering.
export async function importToOpfsWorkspace({
 dirHandle,
 filename,
 size,
 readRange,
 chunkBytes=CODE_EDITOR_POLICY.largeCommitChunkBytes,
 signal,
 onProgress=()=>{},
}){
 if(!dirHandle||typeof dirHandle.getFileHandle!=='function'||typeof readRange!=='function'){
  throw new TypeError('OPFS_IMPORT_INVALID');
 }
 const safeName=String(filename||'imported.txt').replace(/[\\/\0]/g,'_');
 const fh=await dirHandle.getFileHandle(safeName,{create:true});
 const writer=await fh.createWritable({keepExistingData:false});
 let written=0;
 let closed=false;
 try{
  while(written<size){
   signal?.throwIfAborted?.();
   const len=Math.min(chunkBytes,size-written);
   const slice=await readRange(written,len,{signal});
   const bytes=slice instanceof Uint8Array?slice:new Uint8Array(slice);
   await writer.write(bytes);
   written+=bytes.byteLength;
   onProgress({phase:'IMPORTING',bytesWritten:written,totalBytes:size});
  }
  await writer.close();
  closed=true;
  return {filename:safeName,size:written,handle:fh};
 }finally{
  if(!closed)await writer.abort?.().catch(()=>{});
 }
}

// Adapter 3: Bounded LRU paged reader for Tier-3 large read-only files (PRD-25).
// Explicitly non-editable: prevents partial ranges from being committed as full files.
export function createBoundedPagedReader({readRange,size,pageBytes=CODE_EDITOR_POLICY.pagedRangeBytes,maxPages=CODE_EDITOR_POLICY.pagedCachePages}){
 if(typeof readRange!=='function'||!Number.isSafeInteger(size)||size<0){
  throw new TypeError('PAGED_READER_INVALID');
 }
 const cache=new Map();
 let hits=0,misses=0;
 const pageCount=Math.max(1,Math.ceil(size/pageBytes));
 return Object.freeze({
  editable:false,
  pageBytes,
  pageCount,
  maxResidentBytes:pageBytes*maxPages,
  async readPage(pageIndex){
   if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=pageCount){
    throw createLocatedError('ARTIFACT_INVALID_RANGE','modules/code-editor/session.mjs:readPage','Page index out of range');
   }
   if(cache.has(pageIndex)){
    hits++;
    const val=cache.get(pageIndex);
    cache.delete(pageIndex);
    cache.set(pageIndex,val);
    return val;
   }
   misses++;
   const begin=pageIndex*pageBytes,end=Math.min(size,begin+pageBytes);
   const data=await readRange(begin,end);
   cache.set(pageIndex,data);
   while(cache.size>maxPages)cache.delete(cache.keys().next().value);
   return data;
  },
  stats:()=>Object.freeze({hits,misses,cachedPages:cache.size,residentBytes:cache.size*pageBytes}),
  clear:()=>cache.clear(),
 });
}
