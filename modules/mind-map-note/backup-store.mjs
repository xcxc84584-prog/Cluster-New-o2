// Directory-backed portable repository. Each note is an independent verified
// file; discovery is a bounded native directory cursor, never an all-file read.
import {openMountStorage} from '../permission-registry/mount-storage.mjs';
import {createMountRegistry} from '../permission-registry/mounts.mjs';
import {openPermissionStorage} from '../permission-registry/storage.mjs';
import {createPermissionRegistry} from '../permission-registry/index.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
import {fault,validId,decodeRepositoryBlob,digestBlob,repositoryChunks,commitEntry} from './backup-format.mjs';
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
 let closed=false,busy=false,scan=null;const heads=new Map();
 const emit=(event,status,code)=>{try{audit(event,status,code)}catch{}};
 const guard=()=>{if(closed||!alive())throw fault('SESSION_CLOSED')};
 const association=()=>{try{return localStorage.getItem(settingsKey)||null}catch{return null}};
 const baselineKey=(mount,id)=>'cluster-o2:note-backup-baseline:'+JSON.stringify([actor,mount,id]);
 function baseline(mount,id){try{return JSON.parse(localStorage.getItem(baselineKey(mount,id))||'null')}catch{return null}}
 function mark(mount,id,value){guard();localStorage.setItem(baselineKey(mount,id),JSON.stringify(value))}
 function reset(){const iterator=scan?.iterator;scan=null;heads.clear();if(iterator)void iterator.return?.().catch(()=>{})}
 async function info(){guard();const id=association(),row=(await mounts.list()).find(x=>x.id===id&&x.kind==='directory');guard();return {enabled:!!row,id:row?.id||null,name:row?.name||'',blocked:scan?.mount===row?.id?(scan?.blocked||0):0,more:!!row&&(!scan||scan.mount!==row.id||!scan.done)}}
 async function bind(handle){
  guard();if(!handle||handle.kind!=='directory')throw fault('BACKUP_FOLDER_REQUIRED');
  if(busy)throw fault('BACKUP_BUSY');
  // Selection is an explicit read/write grant for this repository root only.
  // Preserve existing X/D and child overrides; native permission remains mandatory.
  if(await handle.queryPermission({mode:'readwrite'})!=='granted')throw fault('BACKUP_NATIVE_DENIED');
  const row=await mounts.mount(handle);guard();
  const previous=await permissions.get(row.id);guard();
  await permissions.set(row.id,{...previous,R:'A',W:'A'});guard();localStorage.setItem(settingsKey,row.id);reset();emit('MINDMAP_BACKUP_MOUNT','SUCCESS');onChange();return row;
 }
 async function access(id,op,interactive,prior=null,name=null){
  guard();if(association()!==id)throw fault('MOUNT_CHANGED');
  for(const resource of name?[id,childId(id,name)]:[id]){
   const p=await permissions.get(resource);if(p[op]==='-')throw fault('BACKUP_RWXD_DENIED');
   if(p[op]==='Q'&&!interactive)throw fault('BACKUP_QUERY_REQUIRED');
  }
  const capability=await mounts.capability(id);
  if(capability.kind!=='directory'||prior&&prior.revision!==capability.revision)throw fault('MOUNT_CHANGED');
  const native={mode:op==='W'?'readwrite':'read'};
  let state=await capability.handle.queryPermission(native);
  if(state!=='granted'&&interactive&&!prior)state=await capability.handle.requestPermission(native);
  guard();if(state!=='granted')throw fault('BACKUP_NATIVE_DENIED');return capability;
 }
 async function readRaw(handle){
  const file=await handle.getFile(),byteHash=await digestBlob(file,guard);guard();return {byteHash,size:file.size,modified:file.lastModified};
 }
 async function readFile(handle,id){
  if(!handle)throw fault('BACKUP_CONFLICT');
  const file=await handle.getFile(),decoded=await decodeRepositoryBlob(file,guard);
  if(decoded.repo.notes.length>1||decoded.repo.notes.some(n=>n.id!==id))throw fault('BACKUP_INVALID');
  return {size:file.size,modified:file.lastModified,...decoded};
 }
 async function findFile(cap,id){try{return await cap.handle.getFileHandle(filename(id))}catch(e){if(e.name==='NotFoundError')return null;throw e}}
 function remember(mount,id,file,hash){heads.set(id,{mount,size:file.size,modified:file.modified,hash});if(heads.size>P.notes)heads.delete(heads.keys().next().value)}
 async function serial(fn,{signal}={}){
  if(busy)throw fault('BACKUP_BUSY');busy=true;
  try{return await navigator.locks.request('cluster-o2:note-backup:'+actor,signal?{signal}:{},async()=>{guard();return await fn()})}
  finally{busy=false}
 }
 // One page only, with a scan limit even when directory has thousands of
 // unrelated files or already-local note keys. Never read conflicting bodies.
 async function sync(interactive=false,{next=false}={}){
  return serial(async()=>{
   const mount=await info();if(!mount.enabled){reset();onChange();return {imported:0,kept:0,failed:0,more:false}}
   const cap=await access(mount.id,'R',interactive);
   if(!scan||scan.mount!==mount.id||scan.revision!==cap.revision){reset();scan={mount:mount.id,revision:cap.revision,iterator:cap.handle.entries()[Symbol.asyncIterator](),done:false,started:false,blocked:0}}
   if(scan.done||scan.started&&!next)return {imported:0,kept:0,failed:0,more:!scan.done};
   scan.started=true;let imported=0,kept=0,failed=0,lastError=null,examined=0,candidates=0;const committed=[];
   try{while(examined<P.syncScan&&candidates<P.syncPage){
    guard();await access(mount.id,'R',interactive,cap);
    const row=await scan.iterator.next();if(row.done){scan.done=true;break}
    examined++;const [name,handle]=row.value,id=fileId(name),zip=zipName(name);
    if((!id&&!zip)||handle.kind!=='file')continue;
    candidates++;
    if(id&&await hasProjectKey(db,actor,id)){kept++;continue}
    try{
     await access(mount.id,'R',interactive,cap,name);
     if(zip){
      // The existing directory importer also understands portable ZIP
      // wrappers. The verified content hash makes auto-import idempotent
      // across tabs/reloads (including after explicit note deletion).
      const archive=await readNoteZip(await handle.getFile(),guard),copy='zip-'+archive.head.hash;
      if(await hasProjectKey(db,actor,copy)){kept++;continue}
      await access(mount.id,'R',interactive,cap,name);
      const chats=await getChats(),result=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>importNote(db,actor,copy,archive.head.records,chats,guard,{sourceId:archive.id,remap:true,beforeCommit:async()=>{await access(mount.id,'R',interactive,cap,name)}}));
      if(result.existing){kept++;continue}
      imported++;committed.push([copy,result.revision]);continue;
     }
     const file=await readFile(handle,id),head=file.heads.get(id);if(!head)throw fault('BACKUP_INVALID');
     await access(mount.id,'R',interactive,cap,name);
     const chats=await getChats(),result=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>importNote(db,actor,id,head.records,chats,guard));
     if(result.existing){kept++;continue}
     mark(mount.id,id,{hash:head.hash,stamp:result.stamp});remember(mount.id,id,file,head.hash);imported++;committed.push([id,result.revision]);
    }catch(e){if(['SESSION_CLOSED','MOUNT_CHANGED'].includes(e.code))throw e;failed++;scan.blocked++;lastError=e.code||'BACKUP_INVALID'}
   }}finally{for(const [id,revision] of committed)onImport(id,revision)}
   guard();if(imported||failed||interactive)emit('MINDMAP_BACKUP_IMPORT',failed?'ERROR':'SUCCESS',lastError);onChange();return {imported,kept,failed,lastError,more:!scan.done};
  });
 }
 async function status(note){
  try{const mount=await info();if(!mount.enabled)return {enabled:false,dirty:true};
   const p=await permissions.get(childId(mount.id,filename(note))),cap=await mounts.capability(mount.id);
   if(p.R==='-'||await cap.handle.queryPermission({mode:'read'})!=='granted')return {enabled:true,dirty:true};
   const base=baseline(mount.id,note),head=heads.get(note);if(!base||head?.mount!==mount.id||head.hash!==base.hash)return {enabled:true,dirty:true};
   const stamp=await noteStamp(db,actor,note,await getChats());return {enabled:true,dirty:stamp!==base.stamp};
  }catch{return {enabled:false,dirty:true}}
 }
 async function submitOne(mount,note,mode,{bulk=false,prior=null,onProgress=()=>{}}={}){
   if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   const name=filename(note),cap=await access(mount.id,'W',true,prior,name);await access(mount.id,'R',true,cap,name);
   let handle=await findFile(cap,note),original;
   const base=baseline(mount.id,note),chats=await getChats(),snapshot=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>collectNote(db,actor,note,chats,guard,onProgress,async()=>{
    // Inventory first: show 0/N even during a lengthy baseline verification.
    // The verified baseline and subsequent CAS checks still precede any write.
    await access(mount.id,'R',true,cap,name);
    original=handle?await readFile(handle,note):await decodeRepositoryBlob(new Blob());
   }));
   const existing=original.heads.get(note);
   // A new local note needs a full baseline even in a whole-repository delta.
   // Missing or externally changed previously synchronized files are conflicts.
   if(bulk&&mode!=='full'&&!existing&&base)throw fault('BACKUP_CONFLICT');
   // Full backup also skips a verified identical materialized snapshot.
   if((bulk||mode==='full')&&existing?.hash===snapshot.hash){
    await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
    const latest=await findFile(cap,note);if(!latest||!await handle.isSameEntry(latest)||(await readRaw(latest)).byteHash!==original.byteHash||snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('BACKUP_CONFLICT');
    mark(mount.id,note,{hash:snapshot.hash,stamp:snapshot.stamp});remember(mount.id,note,original,snapshot.hash);
    if(!bulk)onChange();
    return {hash:snapshot.hash,unchanged:true};
   }
   const effective=bulk&&!existing?'full':mode;
   const result=await commitEntry(original.repo,note,snapshot.records,effective,base?.hash,guard);
   await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
   const current=await findFile(cap,note);
   if(handle?(!current||!await handle.isSameEntry(current)||(await readRaw(current)).byteHash!==original.byteHash):current)throw fault('BACKUP_CONFLICT');
   handle=handle||await cap.handle.getFileHandle(name,{create:true});
   const writer=await handle.createWritable({mode:'exclusive'}),written=sha256.create();
   try{
    await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
    const latest=await findFile(cap,note);
    if(!latest||!await handle.isSameEntry(latest)||(await readRaw(latest)).byteHash!==original.byteHash)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
    for await(const bytes of repositoryChunks(result.repo,{guard})){await writer.write(bytes);written.update(bytes)}
    // A large write takes longer: recheck the original bytes and local source
    // after staging, before allowing the native atomic replacement.
    await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
    const beforeClose=await findFile(cap,note);
    if(!beforeClose||!await handle.isSameEntry(beforeClose)||(await readRaw(beforeClose)).byteHash!==original.byteHash)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');guard();await writer.close();
   }catch(e){try{await writer.abort()}catch{}throw e}
   await access(mount.id,'R',true,cap,name);const confirmed=await readRaw(await findFile(cap,note));
   if(confirmed.byteHash!==written.hex())throw fault('BACKUP_INTEGRITY');
   mark(mount.id,note,{hash:result.hash,stamp:snapshot.stamp});remember(mount.id,note,confirmed,result.hash);
   emit('MINDMAP_BACKUP_'+mode.toUpperCase(),'SUCCESS');if(!bulk)onChange();return {hash:result.hash};
 }
 async function submit(note,mode,onProgress=()=>{}){
  try{return await serial(async()=>submitOne(await info(),note,mode,{onProgress}))}
  catch(e){emit('MINDMAP_BACKUP_COMMIT','ERROR',e.code||'BACKUP_ERROR');throw e}
 }
 // Explicit repository backup visits live local notes in bounded metadata pages;
 // only one note's full payload is held at a time. Folder-only files are never
 // deleted: some may not yet have been imported by the on-demand scanner.
 async function submitAll(mode,onProgress=()=>{}){
  if(!['full','differential','incremental'].includes(mode))throw fault('BACKUP_INVALID');
  return serial(async()=>{
   const mount=await info();if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   const cap=await access(mount.id,'W',true);await access(mount.id,'R',true,cap);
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
     guard();await access(mount.id,'W',true,cap);
     const page=await listSlice(db,actor,{anchor});more=page.more;anchor=page.anchor;
     for(const row of page.rows){
      guard();if((await readIndexState(db,actor)).revision!==initial)throw fault('VERSION_CONFLICT');
      try{const item=await submitOne(mount,row.id,mode,{bulk:true,prior:cap});if(item.unchanged)result.unchanged++;else result.written++}
      catch(e){if(['SESSION_CLOSED','MOUNT_CHANGED'].includes(e.code))throw e;issue(row,e)}
      processed++;report();
     }
    }
    // Inspect only names, not binary contents, to report remote-only backups.
    for await(const [name,handle] of cap.handle.entries()){
     guard();await access(mount.id,'R',true,cap);
     const id=fileId(name);if(id&&handle.kind==='file'&&!await readProject(db,actor,id))result.folderOnly++;
    }
    if(processed!==total||(await readIndexState(db,actor)).revision!==initial)throw fault('VERSION_CONFLICT');
   }catch(e){result.interrupted=true;issue({name:mount.name},e)}
   emit('MINDMAP_BACKUP_ALL_'+mode.toUpperCase(),result.failed||result.conflicts?'ERROR':'SUCCESS');
   onChange();return result;
  });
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
  try{return await serial(async()=>{
   const check=()=>{guard();signal?.throwIfAborted()};check();
   const chats=await getChats(),snapshot=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,signal?{signal}:{},()=>collectNote(db,actor,note,chats,check,onProgress));
   const blob=await buildNoteZip(note,snapshot,check);check();
   if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
   check();emit('MINDMAP_BACKUP_ZIP','SUCCESS');return {blob,name:'cluster-note-'+note+'.zip'};
  },{signal})}catch(e){emit('MINDMAP_BACKUP_ZIP',e.name==='AbortError'?'CANCELLED':'ERROR',e.name==='AbortError'?'BACKUP_CANCELLED':e.code||'BACKUP_ERROR');throw e}
 }
 async function check(note){
  try{const mount=await info();if(mount.enabled&&(await permissions.get(childId(mount.id,filename(note)))).R==='A'&&!busy){
   const cap=await access(mount.id,'R',false,null,filename(note)),handle=await findFile(cap,note);
   if(!handle)heads.delete(note);else{const file=await handle.getFile(),head=heads.get(note);
    if(!head||head.mount!==mount.id||head.size!==file.size||head.modified!==file.lastModified){const data=await readFile(handle,note);remember(mount.id,note,data,data.heads.get(note)?.hash)}}}
  }catch{heads.delete(note)}
  return status(note);
 }
 return Object.freeze({info,bind,sync,status,submit,submitAll,previewRestore,restore,downloadZip,check,dispose(){closed=true;reset();mounts.dispose();permissions.dispose();memory.close();policyStore.close()}});
}
