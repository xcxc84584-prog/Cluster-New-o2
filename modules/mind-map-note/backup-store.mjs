// Directory-backed portable repository. Each note is an independent verified
// file; discovery is a bounded native directory cursor, never an all-file read.
import {openMountStorage} from '../permission-registry/mount-storage.mjs';
import {createMountRegistry} from '../permission-registry/mounts.mjs';
import {openPermissionStorage} from '../permission-registry/storage.mjs';
import {createPermissionRegistry} from '../permission-registry/index.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
import {fault,validId,decodeRepository,encodeRepository,commitEntry} from './backup-format.mjs';
import {collectNote,importNote,noteStamp} from './backup-data.mjs';
import {hasProjectKey} from './loading.mjs';

const filename=id=>{if(!validId(id))throw fault('BACKUP_INVALID');return 'cluster-note-'+id+'.cluster-notes'};
const fileId=name=>/^cluster-note-([A-Za-z0-9_-]{1,128})\.cluster-notes$/.exec(name)?.[1]||null;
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
  const row=await mounts.mount(handle);guard();localStorage.setItem(settingsKey,row.id);reset();emit('MINDMAP_BACKUP_MOUNT','SUCCESS');onChange();return row;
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
  const file=await handle.getFile();if(file.size>P.fileBytes)throw fault('BACKUP_LIMIT');
  const raw=await file.text();guard();return {raw,size:file.size,modified:file.lastModified};
 }
 async function readFile(handle,id){
  if(!handle)throw fault('BACKUP_CONFLICT');
  const file=await readRaw(handle),decoded=await decodeRepository(file.raw);
  if(decoded.repo.notes.length>1||decoded.repo.notes.some(n=>n.id!==id))throw fault('BACKUP_INVALID');
  return {...file,...decoded};
 }
 async function findFile(cap,id){try{return await cap.handle.getFileHandle(filename(id))}catch(e){if(e.name==='NotFoundError')return null;throw e}}
 function remember(mount,id,file,hash){heads.set(id,{mount,size:file.size,modified:file.modified,hash});if(heads.size>P.notes)heads.delete(heads.keys().next().value)}
 async function serial(fn){
  if(busy)throw fault('BACKUP_BUSY');busy=true;
  try{return await navigator.locks.request('cluster-o2:note-backup:'+actor,async()=>{guard();return await fn()})}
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
    examined++;const [name,handle]=row.value,id=fileId(name);
    if(!id||handle.kind!=='file')continue;
    candidates++;
    if(await hasProjectKey(db,actor,id)){kept++;continue}
    try{
     await access(mount.id,'R',interactive,cap,name);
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
 async function submit(note,mode){
  try{return await serial(async()=>{
   const mount=await info();if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   const name=filename(note),cap=await access(mount.id,'W',true,null,name);await access(mount.id,'R',true,cap,name);
   let handle=await findFile(cap,note);const original=handle?await readFile(handle,note):{raw:'',...await decodeRepository('')};
   const base=baseline(mount.id,note),chats=await getChats(),snapshot=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>collectNote(db,actor,note,chats));
   const result=await commitEntry(original.repo,note,snapshot.records,mode,base?.hash),output=encodeRepository(result.repo);
   await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
   const current=await findFile(cap,note);
   if(handle?(!current||!await handle.isSameEntry(current)||(await readRaw(current)).raw!==original.raw):current)throw fault('BACKUP_CONFLICT');
   handle=handle||await cap.handle.getFileHandle(name,{create:true});
   const writer=await handle.createWritable({mode:'exclusive'});
   try{
    await access(mount.id,'R',true,cap,name);await access(mount.id,'W',true,cap,name);
    const latest=await findFile(cap,note);
    if(!latest||!await handle.isSameEntry(latest)||(await readRaw(latest)).raw!==original.raw)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
    await writer.write(output);await access(mount.id,'W',true,cap,name);guard();await writer.close();
   }catch(e){try{await writer.abort()}catch{}throw e}
   await access(mount.id,'R',true,cap,name);const confirmed=await readFile(await findFile(cap,note),note);
   if(confirmed.heads.get(note)?.hash!==result.hash)throw fault('BACKUP_INTEGRITY');
   mark(mount.id,note,{hash:result.hash,stamp:snapshot.stamp});remember(mount.id,note,confirmed,result.hash);
   emit('MINDMAP_BACKUP_'+mode.toUpperCase(),'SUCCESS');onChange();return {hash:result.hash};
  })}catch(e){emit('MINDMAP_BACKUP_COMMIT','ERROR',e.code||'BACKUP_ERROR');throw e}
 }
 async function check(note){
  try{const mount=await info();if(mount.enabled&&(await permissions.get(childId(mount.id,filename(note)))).R==='A'&&!busy){
   const cap=await access(mount.id,'R',false,null,filename(note)),handle=await findFile(cap,note);
   if(!handle)heads.delete(note);else{const file=await handle.getFile(),head=heads.get(note);
    if(!head||head.mount!==mount.id||head.size!==file.size||head.modified!==file.lastModified){const data=await readFile(handle,note);remember(mount.id,note,data,data.heads.get(note)?.hash)}}}
  }catch{heads.delete(note)}
  return status(note);
 }
 return Object.freeze({info,bind,sync,status,submit,check,dispose(){closed=true;reset();mounts.dispose();permissions.dispose();memory.close();policyStore.close()}});
}
