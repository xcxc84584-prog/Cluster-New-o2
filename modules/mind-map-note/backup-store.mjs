// Directory-backed portable repository. Each note is an independent verified
// file; discovery is a bounded native directory cursor, never an all-file read.
import {openMountStorage} from '../permission-registry/mount-storage.mjs';
import {createMountRegistry} from '../permission-registry/mounts.mjs';
import {openPermissionStorage} from '../permission-registry/storage.mjs';
import {createPermissionRegistry} from '../permission-registry/index.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
import {fault,validId,decodeRepositoryBlob,backupRead,digestBlob,repositoryChunks,commitEntry} from './backup-format.mjs';
import {collectNote,importNote,noteStamp} from './backup-data.mjs';
import {readNoteZip,buildNoteZip} from './backup-zip.mjs';
import {hasProjectKey,listSlice,readProject,readIndexState,backupInventory} from './loading.mjs';
import {createGraphStore} from './graph.mjs';

const filename=id=>{if(!validId(id))throw fault('BACKUP_INVALID');return 'cluster-note-'+id+'.cluster-notes'};
const fileId=name=>/^cluster-note-([A-Za-z0-9_-]{1,128})\.cluster-notes$/.exec(name)?.[1]||null;
const zipName=name=>/^cluster-note-[A-Za-z0-9_-]{1,128}(?: \(\d{1,6}\))?\.zip$/i.test(name);
export async function openBackupStore({actor,db,getChats,alive=()=>true,onImport=()=>{},onChange=()=>{},audit=()=>{}}){
 const settingsKey='cluster-o2:note-backup-mount:'+actor;
 const memory=await openMountStorage();let policyStore;
 try{policyStore=await openPermissionStorage()}catch(e){memory.close();throw e}
 const mounts=createMountRegistry({store:memory,actorId:actor}),permissions=createPermissionRegistry({store:policyStore,actorId:actor});
 let closed=false,active=null,scan=null,probe=null;const heads=new Map();
 let channel;try{
  channel=new BroadcastChannel('cluster-o2:note-backup:'+actor);
  channel.onmessage=({data})=>{
   if(data?.type!=='replace'||!Number.isFinite(data.at)||typeof data.id!=='string')return;
   if(active&&(active.at<data.at||active.at===data.at&&active.id<data.id))active.controller.abort();
   probe?.controller.abort();
  };
 }catch{}

 const emit=(event,status,code)=>{try{audit(event,status,code)}catch{}};
 const guard=()=>{if(closed||!alive())throw fault('SESSION_CLOSED')};
 const association=()=>{try{return localStorage.getItem(settingsKey)||null}catch{return null}};
 const baselineKey=(mount,id)=>'cluster-o2:note-backup-baseline:'+JSON.stringify([actor,mount,id]);
 function baseline(mount,id){try{return JSON.parse(localStorage.getItem(baselineKey(mount,id))||'null')}catch{return null}}
 function mark(mount,id,value){guard();localStorage.setItem(baselineKey(mount,id),JSON.stringify(value))}
 function reset(clear=true){const iterator=scan?.iterator;scan=null;if(clear)heads.clear();if(iterator)void iterator.return?.().catch(()=>{})}
 async function info(check=guard){check();const id=association(),candidate=id?await backupRead(mounts.describe(id),check,P.probeMs):null,row=candidate?.kind==='directory'?candidate:null;check();return {enabled:!!row,id:row?.id||null,name:row?.name||'',blocked:scan?.mount===row?.id?(scan?.blocked||0):0,more:!!row&&(!scan||scan.mount!==row.id||!scan.done)}}
 async function bind(handle){return serial(async(check)=>{
  guard();if(!handle||handle.kind!=='directory')throw fault('BACKUP_FOLDER_REQUIRED');
  // Selection is an explicit read/write grant for this repository root only.
  // Preserve existing X/D and child overrides; native permission remains mandatory.
  if(await backupRead(handle.queryPermission({mode:'readwrite'}),check,P.probeMs)!=='granted')throw fault('BACKUP_NATIVE_DENIED');
  check();const row=await mounts.mount(handle);check();
  const previous=await permissions.get(row.id);check();
  await permissions.set(row.id,{...previous,R:'A',W:'A'});check();localStorage.setItem(settingsKey,row.id);reset();emit('MINDMAP_BACKUP_MOUNT','SUCCESS');onChange();return row;
 },{replace:true})}
 async function access(id,op,interactive,prior=null,name=null,check=guard){
  check();if(association()!==id)throw fault('MOUNT_CHANGED');
  for(const resource of name?[id,childId(id,name)]:[id]){
   const p=await backupRead(permissions.get(resource),check,P.probeMs);if(p[op]==='-')throw fault('BACKUP_RWXD_DENIED');
   if(p[op]==='Q'&&!interactive)throw fault('BACKUP_QUERY_REQUIRED');
  }
  const capability=await backupRead(mounts.capability(id),check,P.probeMs);
  if(capability.kind!=='directory'||prior&&prior.revision!==capability.revision)throw fault('MOUNT_CHANGED');
  const native={mode:op==='W'?'readwrite':'read'};
  let state=await backupRead(capability.handle.queryPermission(native),check,P.probeMs);
  if(state!=='granted'&&interactive&&!prior)state=await backupRead(capability.handle.requestPermission(native),check,P.probeMs);
  check();if(state!=='granted')throw fault('BACKUP_NATIVE_DENIED');return capability;
 }
 async function validateImportCommit(mount,cap,name,interactive,check){
  check();if(association()!==mount.id)throw fault('MOUNT_CHANGED');
  for(const resource of [mount.id,childId(mount.id,name)]){
   const p=await backupRead(permissions.get(resource),check,P.probeMs);
   if(p.R==='-')throw fault('BACKUP_RWXD_DENIED');
   if(p.R==='Q'&&!interactive)throw fault('BACKUP_QUERY_REQUIRED');
  }
  const latest=await backupRead(mounts.capability(mount.id),check,P.probeMs);
  if(latest.kind!=='directory'||latest.revision!==cap.revision||association()!==mount.id)throw fault('MOUNT_CHANGED');check();
 }
 async function readRaw(handle,check=guard){
  const file=await backupRead(handle.getFile(),check),byteHash=await digestBlob(file,check);check();return {byteHash,size:file.size,modified:file.lastModified};
 }
 async function readFile(handle,id,check=guard){
  if(!handle)throw fault('BACKUP_CONFLICT');
  const file=await backupRead(handle.getFile(),check),decoded=await decodeRepositoryBlob(file,check);
  if(decoded.repo.notes.length>1||decoded.repo.notes.some(n=>n.id!==id))throw fault('BACKUP_INVALID');
  return {size:file.size,modified:file.lastModified,...decoded};
 }
 async function findFile(cap,id,check=guard){try{return await backupRead(cap.handle.getFileHandle(filename(id)),check)}catch(e){if(e.name==='NotFoundError')return null;throw e}}
 function remember(mount,id,file,hash){heads.set(id,{mount,size:file.size,modified:file.modified,hash});if(heads.size>P.notes)heads.delete(heads.keys().next().value)}
 // One writer/reader per actor, across windows. Latest explicit backup
 // supersedes the previous request; a queued request can be cancelled too.
 // Never steal a lock or release it while a native write is still in flight.
 async function serial(fn,{signal,replace=false}={}){
  guard();if(active&&!replace)throw fault('BACKUP_BUSY');
  if(replace){active?.controller.abort();probe?.controller.abort()}
  const controller=new AbortController(),task={controller,at:performance.timeOrigin+performance.now(),id:crypto.randomUUID()};active=task;
  if(replace)try{channel?.postMessage({type:'replace',at:task.at,id:task.id})}catch{}
  const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  const check=()=>{guard();controller.signal.throwIfAborted()};check.signal=controller.signal;
  try{return await navigator.locks.request('cluster-o2:note-backup:'+actor,{signal:controller.signal},async()=>{check();return fn(check,controller.signal)})}
  finally{signal?.removeEventListener('abort',cancel);if(active===task)active=null}
 }
 // One page only, with a scan limit even when directory has thousands of
 // unrelated files or already-local note keys. Never read conflicting bodies.
 async function sync(interactive=false,{next=false,signal,onProgress=()=>{}}={}){
  return serial(async(check,taskSignal)=>{
   const mount=await info(check);check();if(!mount.enabled){reset();onChange();return {imported:0,kept:0,failed:0,more:false}}
   const cap=await access(mount.id,'R',interactive,null,null,check);
   if(!scan||scan.mount!==mount.id||scan.revision!==cap.revision){reset();scan={mount:mount.id,revision:cap.revision,iterator:cap.handle.entries()[Symbol.asyncIterator](),done:false,started:false,blocked:0}}
   if(scan.done||scan.started&&!next)return {imported:0,kept:0,failed:0,more:!scan.done};
   scan.started=true;let imported=0,kept=0,failed=0,lastError=null,examined=0,candidates=0;const committed=[];const report=()=>onProgress({processed:imported+kept+failed,remaining:scan.done?0:null});report();
   try{while(examined<P.syncScan&&candidates<P.syncPage){
    check();await access(mount.id,'R',interactive,cap,null,check);
    const row=await backupRead(scan.iterator.next(),check);if(row.done){scan.done=true;break}
    examined++;const [name,handle]=row.value,id=fileId(name),zip=zipName(name);
    if((!id&&!zip)||handle.kind!=='file')continue;
    candidates++;
    if(id&&await hasProjectKey(db,actor,id)){kept++;report();continue}
    try{
     await access(mount.id,'R',interactive,cap,name,check);
     if(zip){
      // The existing directory importer also understands portable ZIP
      // wrappers. The verified content hash makes auto-import idempotent
      // across tabs/reloads (including after explicit note deletion).
      const archive=await readNoteZip(await backupRead(handle.getFile(),check),check),copy='zip-'+archive.head.hash;
      if(await hasProjectKey(db,actor,copy)){kept++;continue}
      await access(mount.id,'R',interactive,cap,name,check);
      const chats=await backupRead(getChats(),check),result=await importNote(db,actor,copy,archive.head.records,chats,check,{sourceId:archive.id,remap:true,withCommit:fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,{signal:taskSignal},fn),beforeCommit:async()=>{await access(mount.id,'R',interactive,cap,name,check)},validateCommit:()=>validateImportCommit(mount,cap,name,interactive,check),withCleanup:fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,fn)});
      if(result.existing){kept++;continue}
      imported++;committed.push([copy,result.revision]);continue;
     }
     const file=await readFile(handle,id,check),head=file.heads.get(id);if(!head)throw fault('BACKUP_INVALID');
     await access(mount.id,'R',interactive,cap,name,check);
     const chats=await backupRead(getChats(),check),result=await importNote(db,actor,id,head.records,chats,check,{withCommit:fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,{signal:taskSignal},fn),beforeCommit:async()=>{await access(mount.id,'R',interactive,cap,name,check)},validateCommit:()=>validateImportCommit(mount,cap,name,interactive,check),withCleanup:fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,fn)});
     if(result.existing){kept++;continue}
     mark(mount.id,id,{hash:head.hash,stamp:result.stamp});remember(mount.id,id,file,head.hash);imported++;committed.push([id,result.revision]);
    }catch(e){if(e.name==='AbortError'||['SESSION_CLOSED','MOUNT_CHANGED','BACKUP_PROBE_TIMEOUT'].includes(e.code))throw e;failed++;scan.blocked++;lastError=e.code||'BACKUP_INVALID'}finally{report()}
   }}catch(e){if(e.name==='AbortError'||e.code==='BACKUP_PROBE_TIMEOUT')reset(false);throw e}finally{for(const [id,revision] of committed)onImport(id,revision)}
   check();report();if(imported||failed||interactive)emit('MINDMAP_BACKUP_IMPORT',failed?'ERROR':'SUCCESS',lastError);onChange();return {imported,kept,failed,lastError,more:!scan.done};
  },{signal});
 }
 async function status(note){
  try{const mount=await info();if(!mount.enabled)return {enabled:false,dirty:true};
   const p=await backupRead(permissions.get(childId(mount.id,filename(note))),guard,P.probeMs),cap=await backupRead(mounts.capability(mount.id),guard,P.probeMs);
   if(p.R==='-'||await backupRead(cap.handle.queryPermission({mode:'read'}),guard,P.probeMs)!=='granted')return {enabled:true,dirty:true};
   const base=baseline(mount.id,note),head=heads.get(note);if(!base||head?.mount!==mount.id||head.hash!==base.hash)return {enabled:true,dirty:true};
   const stamp=await noteStamp(db,actor,note,await getChats());return {enabled:true,dirty:stamp!==base.stamp};
  }catch{return {enabled:false,dirty:true}}
 }
 async function submitOne(mount,note,mode,{bulk=false,prior=null,onProgress=()=>{},check=guard}={}){
   if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   const name=filename(note),cap=await access(mount.id,'W',true,prior,name,check);await access(mount.id,'R',true,cap,name,check);
   let handle=await findFile(cap,note,check),original;
   const base=baseline(mount.id,note),chats=await backupRead(getChats(),check),snapshot=await collectNote(db,actor,note,chats,check,onProgress,async()=>{
    // Inventory first: show 0/N even during a lengthy baseline verification.
    // The verified baseline and subsequent CAS checks still precede any write.
    await access(mount.id,'R',true,cap,name,check);
    original=handle?await readFile(handle,note,check):await decodeRepositoryBlob(new Blob(),check);
   });
   const existing=original.heads.get(note);
   // A new local note needs a full baseline even in a whole-repository delta.
   // Missing or externally changed previously synchronized files are conflicts.
   if(bulk&&mode!=='full'&&!existing&&base)throw fault('BACKUP_CONFLICT');
   // Full backup also skips a verified identical materialized snapshot.
   if((bulk||mode==='full')&&existing?.hash===snapshot.hash){
    await access(mount.id,'R',true,cap,name,check);await access(mount.id,'W',true,cap,name,check);
    const latest=await findFile(cap,note,check);if(!latest||!await handle.isSameEntry(latest)||(await readRaw(latest,check)).byteHash!==original.byteHash||snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('BACKUP_CONFLICT');
    check();mark(mount.id,note,{hash:snapshot.hash,stamp:snapshot.stamp});remember(mount.id,note,original,snapshot.hash);
    if(!bulk)onChange();
    return {hash:snapshot.hash,unchanged:true};
   }
   const effective=bulk&&!existing?'full':mode;
   const result=await commitEntry(original.repo,note,snapshot.records,effective,base?.hash,check);
   await access(mount.id,'R',true,cap,name,check);await access(mount.id,'W',true,cap,name,check);
   const current=await findFile(cap,note,check);
   if(handle?(!current||!await handle.isSameEntry(current)||(await readRaw(current,check)).byteHash!==original.byteHash):current)throw fault('BACKUP_CONFLICT');
   check();handle=handle||await cap.handle.getFileHandle(name,{create:true});
   check();const writer=await handle.createWritable({mode:'exclusive'}),written=sha256.create();
   try{
    await access(mount.id,'R',true,cap,name,check);await access(mount.id,'W',true,cap,name,check);
    const latest=await findFile(cap,note,check);
    if(!latest||!await handle.isSameEntry(latest)||(await readRaw(latest,check)).byteHash!==original.byteHash)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
    for await(const bytes of repositoryChunks(result.repo,{guard:check})){await writer.write(bytes);written.update(bytes)}
    // A large write takes longer: recheck the original bytes and local source
    // after staging, before allowing the native atomic replacement.
    await access(mount.id,'R',true,cap,name,check);await access(mount.id,'W',true,cap,name,check);
    const beforeClose=await findFile(cap,note,check);
    if(!beforeClose||!await handle.isSameEntry(beforeClose)||(await readRaw(beforeClose,check)).byteHash!==original.byteHash)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');check();await writer.close();
   }catch(e){try{await writer.abort()}catch{}throw e}
   await access(mount.id,'R',true,cap,name);const confirmed=await readRaw(await findFile(cap,note));
   if(confirmed.byteHash!==written.hex())throw fault('BACKUP_INTEGRITY');
   mark(mount.id,note,{hash:result.hash,stamp:snapshot.stamp});remember(mount.id,note,confirmed,result.hash);
   emit('MINDMAP_BACKUP_'+mode.toUpperCase(),'SUCCESS');if(!bulk)onChange();return {hash:result.hash};
 }
 async function submit(note,mode,onProgress=()=>{},{signal}={}){
  try{return await serial(async(check)=>submitOne(await info(),note,mode,{onProgress,check}),{signal,replace:true})}
  catch(e){emit('MINDMAP_BACKUP_COMMIT',e.name==='AbortError'?'CANCELLED':'ERROR',e.name==='AbortError'?'BACKUP_CANCELLED':e.code||'BACKUP_ERROR');throw e}
 }
 // Explicit repository backup visits live local notes in bounded metadata pages;
 // only one note's full payload is held at a time. Folder-only files are never
 // deleted: some may not yet have been imported by the on-demand scanner.
 async function submitAll(mode,onProgress=()=>{},{signal}={}){
  if(!['full','differential','incremental'].includes(mode))throw fault('BACKUP_INVALID');
  return serial(async(check)=>{
   const mount=await info();if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   const cap=await access(mount.id,'W',true,null,null,check);await access(mount.id,'R',true,cap,null,check);
   const {revision:initial,total}=await backupInventory(db,actor);let processed=0;
   const result={written:0,unchanged:0,conflicts:0,failed:0,folderOnly:0,details:[],interrupted:false};
   const issue=(row,e)=>{const code=e.code||'BACKUP_ERROR';if(['BACKUP_CONFLICT','VERSION_CONFLICT'].includes(code))result.conflicts++;else result.failed++;
    if(result.details.length<P.syncScan)result.details.push({name:row.name,code});
    emit('MINDMAP_BACKUP_COMMIT','ERROR',code);
   };
   let anchor=null,more=true;
   const report=()=>onProgress({...result,processed,remaining:total-processed});report();
   try{
    while(more){
     check();await access(mount.id,'W',true,cap,null,check);
     const page=await listSlice(db,actor,{anchor});more=page.more;anchor=page.anchor;
     for(const row of page.rows){
      check();if((await readIndexState(db,actor)).revision!==initial)throw fault('VERSION_CONFLICT');
      try{const item=await submitOne(mount,row.id,mode,{bulk:true,prior:cap,check});if(item.unchanged)result.unchanged++;else result.written++}
      catch(e){if(e.name==='AbortError'||['SESSION_CLOSED','MOUNT_CHANGED'].includes(e.code))throw e;issue(row,e)}
      processed++;report();
     }
    }
    // Inspect only names, not binary contents, to report remote-only backups.
    const entries=cap.handle.entries()[Symbol.asyncIterator]();try{while(true){
     const item=await backupRead(entries.next(),check);if(item.done)break;const [name,handle]=item.value;check();await access(mount.id,'R',true,cap,null,check);
     const id=fileId(name);if(id&&handle.kind==='file'&&!await readProject(db,actor,id))result.folderOnly++;
    }}finally{void entries.return?.().catch(()=>{})}
    if(processed!==total||(await readIndexState(db,actor)).revision!==initial)throw fault('VERSION_CONFLICT');
   }catch(e){if(e.name==='AbortError')throw e;result.interrupted=true;issue({name:mount.name},e)}
   emit('MINDMAP_BACKUP_ALL_'+mode.toUpperCase(),result.failed||result.conflicts?'ERROR':'SUCCESS');
   onChange();return result;
  },{signal,replace:true});
 }
 // Only the requested note's mounted file is read, with both mount and
 // child read permissions and native capability checks. Reconstruct and
 // verify the whole baseline/delta chain; preview retains no file payload.
 async function restoreSource(note,expected=null){
  const mount=await info();if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
  const name=filename(note),cap=await access(mount.id,'R',true,null,name);
  if(expected&&(expected.mount!==mount.id||expected.mountRevision!==cap.revision))throw fault('MOUNT_CHANGED');
  const handle=await findFile(cap,note);if(!handle)throw fault('BACKUP_NOT_FOUND');
  const file=await readFile(handle,note),head=file.heads.get(note);if(!head)throw fault('BACKUP_NOT_FOUND');
  await access(mount.id,'R',true,cap,name);
  if(expected&&(head.hash!==expected.hash||file.modified!==expected.modified||file.size!==expected.size))throw fault('BACKUP_CONFLICT');
  return {mount,cap,handle,file,head,name};
 }
 const counts=records=>Object.keys(records).reduce((out,key)=>{
  if(key.startsWith('node:'))out.nodes++;else if(key.startsWith('edge:'))out.edges++;
  else if(key.startsWith('chat:')){out.chats++;out.messages+=Array.isArray(records[key]?.messages)?records[key].messages.length:0}
  else if(key.startsWith('file:'))out.files++;
  return out;
 },{nodes:0,edges:0,chats:0,messages:0,files:0});
 async function previewRestore(note){
  return serial(async()=>{
   const {mount,cap,file,head}=await restoreSource(note),chats=await getChats(),stamp=await noteStamp(db,actor,note,chats),base=baseline(mount.id,note);
   const old=await createGraphStore(db,actor,note).info();if(old.revision!==JSON.parse(stamp)[1])throw fault('VERSION_CONFLICT');
   return Object.freeze({note,mount:mount.id,mountRevision:cap.revision,hash:head.hash,modified:file.modified,size:file.size,
    format:file.repo.version,chain:file.repo.notes[0].deltas.length+1,name:head.records.meta?.name,counts:counts(head.records),displaced:old.count,stamp,
    dirty:!base||stamp!==base.stamp||head.hash!==base.hash});
  });
 }
 async function restore(note,preview,mode){
  try{return await serial(async()=>{
   if(preview?.note!==note||!['overwrite','new'].includes(mode))throw fault('BACKUP_INVALID');
   const source=await restoreSource(note,preview),chats=await getChats();
   const result=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,async()=>{
    guard();const current=await noteStamp(db,actor,note,chats);if(current!==preview.stamp)throw fault('VERSION_CONFLICT');
    const [project,graph]=JSON.parse(current),target=mode==='new'?crypto.randomUUID():note;
    const restored=await importNote(db,actor,target,source.head.records,chats,guard,{sourceId:note,remap:true,
     replace:mode==='overwrite'?{project,graph,stamp:current}:null,beforeCommit:async()=>{
      const latest=await restoreSource(note,preview);if(!await source.handle.isSameEntry(latest.handle)||source.file.byteHash!==latest.file.byteHash)throw fault('BACKUP_CONFLICT');
     }});
    if(restored.existing)throw fault('BACKUP_CONFLICT');return {target,...restored};
   });
   // Publication is already committed. Local baseline metadata is only an
   // optimization; failure to remember it must not misreport a rollback.
   if(mode==='overwrite')try{mark(source.mount.id,note,{hash:source.head.hash,stamp:result.stamp});remember(source.mount.id,note,source.file,source.head.hash)}catch{}
   try{onImport(result.target,result.revision)}catch{}
   if(mode==='overwrite')try{const c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actor,note]));c.postMessage({restored:true});c.close()}catch{}
   emit('MINDMAP_BACKUP_RESTORE','SUCCESS');try{onChange()}catch{}return result;
  })}catch(e){emit('MINDMAP_BACKUP_RESTORE','ERROR',e.code||'BACKUP_ERROR');throw e}
 }
 async function downloadZip(note,{signal,onProgress=()=>{}}={}){
  try{return await serial(async(check)=>{
   check();
   const chats=await getChats(),snapshot=await collectNote(db,actor,note,chats,check,onProgress);
   const blob=await buildNoteZip(note,snapshot,check);check();
   if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
   check();emit('MINDMAP_BACKUP_ZIP','SUCCESS');return {blob,name:'cluster-note-'+note+'.zip'};
  },{signal,replace:true})}catch(e){emit('MINDMAP_BACKUP_ZIP',e.name==='AbortError'?'CANCELLED':'ERROR',e.name==='AbortError'?'BACKUP_CANCELLED':e.code||'BACKUP_ERROR');throw e}
 }
 // Probe only when idle; one cancellable verification at a time, outside
 // the graph mutation lock. A new explicit backup must not wait for it.
 async function check(note){
  if(active)return status(note);
  if(probe?.note===note)return probe.promise;
  probe?.controller.abort();const controller=new AbortController();
  const request={note,controller};probe=request;
  const verify=()=>{guard();controller.signal.throwIfAborted()};verify.signal=controller.signal;
  request.promise=(async()=>{
   try{const mount=await info();if(mount.enabled&&(await permissions.get(childId(mount.id,filename(note)))).R==='A'&&!active){
    const cap=await access(mount.id,'R',false,null,filename(note)),handle=await findFile(cap,note);verify();
    if(!handle)heads.delete(note);else{const file=await backupRead(handle.getFile(),verify),head=heads.get(note);
     if(!head||head.mount!==mount.id||head.size!==file.size||head.modified!==file.lastModified){
      const data=await readFile(handle,note,verify);verify();remember(mount.id,note,data,data.heads.get(note)?.hash);
     }}
   }}catch(e){if(e.name!=='AbortError')heads.delete(note)}
   finally{if(probe===request)probe=null}
   return status(note);
  })();return request.promise;
 }
 return Object.freeze({info,bind,sync,status,submit,submitAll,previewRestore,restore,downloadZip,check,dispose(){closed=true;active?.controller.abort();probe?.controller.abort();channel?.close();reset();mounts.dispose();permissions.dispose();memory.close();policyStore.close()}});
}
