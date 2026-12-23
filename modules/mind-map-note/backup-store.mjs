// Existing browser mount/permission registry is the only filesystem authority.
// One explicitly selected portable file; no new cloud service or permission token.
import {openMountStorage} from '../permission-registry/mount-storage.mjs';
import {createMountRegistry} from '../permission-registry/mounts.mjs';
import {openPermissionStorage} from '../permission-registry/storage.mjs';
import {createPermissionRegistry} from '../permission-registry/index.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
import {fault,decodeRepository,encodeRepository,commitEntry} from './backup-format.mjs';
import {collectNote,importNote,noteStamp} from './backup-data.mjs';
import {hasProjectKey} from './loading.mjs';
export async function openBackupStore({actor,db,getChats,alive=()=>true,onImport=()=>{},onChange=()=>{},audit=()=>{}}){
 const settingsKey='cluster-o2:note-backup-mount:'+actor;
 const memory=await openMountStorage();let policyStore;
 try{policyStore=await openPermissionStorage()}catch(e){memory.close();throw e}
 const mounts=createMountRegistry({store:memory,actorId:actor}),permissions=createPermissionRegistry({store:policyStore,actorId:actor});
 let closed=false,openHeads=null,busy=false;
 const emit=(event,status,code)=>{try{audit(event,status,code)}catch{}};
 const guard=()=>{if(closed||!alive())throw fault('SESSION_CLOSED')};
 const association=()=>{try{return localStorage.getItem(settingsKey)||null}catch{return null}};
 const baselineKey=(mount,id)=>'cluster-o2:note-backup-baseline:'+JSON.stringify([actor,mount,id]);
 function baseline(mount,id){try{return JSON.parse(localStorage.getItem(baselineKey(mount,id))||'null')}catch{return null}}
 function mark(mount,id,value){guard();localStorage.setItem(baselineKey(mount,id),JSON.stringify(value))}
 async function info(){guard();const id=association(),row=(await mounts.list()).find(x=>x.id===id&&x.kind==='file');guard();return {enabled:!!row,id:row?.id||null,name:row?.name||''}}
 async function bind(handle){
  guard();if(!handle||handle.kind!=='file')throw fault('BACKUP_FILE_REQUIRED');
  const row=await mounts.mount(handle);guard();localStorage.setItem(settingsKey,row.id);openHeads=null;emit('MINDMAP_BACKUP_MOUNT','SUCCESS');onChange();return row;
 }
 function unbind(){guard();localStorage.removeItem(settingsKey);openHeads=null;emit('MINDMAP_BACKUP_UNLINK','SUCCESS');onChange()}
 async function access(id,op,interactive,prior=null){
  guard();if(association()!==id)throw fault('MOUNT_CHANGED');
  const p=await permissions.get(id);if(p[op]==='-')throw fault('BACKUP_RWXD_DENIED');
  if(p[op]==='Q'&&!interactive)throw fault('BACKUP_QUERY_REQUIRED');
  const capability=await mounts.capability(id);
  if(capability.kind!=='file'||prior&&prior.revision!==capability.revision)throw fault('MOUNT_CHANGED');
  const native={mode:op==='W'?'readwrite':'read'};
  let state=await capability.handle.queryPermission(native);
  if(state!=='granted'&&interactive&& !prior)state=await capability.handle.requestPermission(native);
  guard();if(state!=='granted')throw fault('BACKUP_NATIVE_DENIED');return capability;
 }
 async function readRaw(capability){
  const file=await capability.handle.getFile();
  if(file.size>P.fileBytes)throw fault('BACKUP_LIMIT');
  const raw=await file.text();guard();return {raw,size:file.size,modified:file.lastModified};
 }
 async function readFile(capability){const file=await readRaw(capability);return {...file,...await decodeRepository(file.raw)}}

 async function serial(fn){
  if(busy)throw fault('BACKUP_BUSY');busy=true;
  try{return await navigator.locks.request('cluster-o2:note-backup:'+actor,async()=>{guard();return await fn()})}
  finally{busy=false}
 }
 async function sync(interactive=false){
  return serial(async()=>{
   const mount=await info();if(!mount.enabled){openHeads=null;onChange();return {imported:0,kept:0,failed:0}}
   const capability=await access(mount.id,'R',interactive),{repo,heads,size,modified}=await readFile(capability);
   const chats=await getChats();let imported=0,kept=0,failed=0,lastError=null;
   for(const entry of repo.notes){
    guard();await access(mount.id,'R',interactive,capability);
    const head=heads.get(entry.id);
    // Existing key (including recycle tombstone) never imports over local data.
    if(await hasProjectKey(db,actor,entry.id)){kept++;continue}
    try{
     const result=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>importNote(db,actor,entry.id,head.records,chats,guard));
     if(result.existing){kept++;continue}
     mark(mount.id,entry.id,{hash:head.hash,stamp:result.stamp});imported++;onImport(entry.id,result.revision);
    }catch(e){if(e.code==='SESSION_CLOSED')throw e;failed++;lastError=e.code||'BACKUP_INVALID'}
   }
   guard();openHeads={mount:mount.id,size,modified,hashes:new Map([...heads].map(([id,h])=>[id,h.hash]))};if(imported||failed||interactive)emit('MINDMAP_BACKUP_IMPORT',failed?'ERROR':'SUCCESS',lastError);onChange();return {imported,kept,failed,lastError}
  });
 }
 async function status(note){
  try{
   const mount=await info();if(!mount.enabled)return {enabled:false,dirty:true};
   const p=await permissions.get(mount.id),cap=await mounts.capability(mount.id);if(p.R==='-'||await cap.handle.queryPermission({mode:'read'})!=='granted')return {enabled:true,dirty:true};
   const base=baseline(mount.id,note);if(!base||!openHeads||openHeads.mount!==mount.id||openHeads.hashes.get(note)!==base.hash)return {enabled:true,dirty:true};
   const stamp=await noteStamp(db,actor,note,await getChats());return {enabled:true,dirty:stamp!==base.stamp};
  }catch{return {enabled:false,dirty:true}}
 }
 async function submit(note,mode){
  try{return await serial(async()=>{
   const mount=await info();if(!mount.enabled)throw fault('BACKUP_NOT_MOUNTED');
   // Each explicit submit is user authorization to R/W under Q, never DENY.
   const cap=await access(mount.id,'W',true);await access(mount.id,'R',true,cap);
   const original=await readFile(cap),base=baseline(mount.id,note);
   const chats=await getChats(),snapshot=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>collectNote(db,actor,note,chats));
   const result=await commitEntry(original.repo,note,snapshot.records,mode,base?.hash);
   const output=encodeRepository(result.repo);
   await access(mount.id,'R',true,cap);await access(mount.id,'W',true,cap);
   // Protect unrelated notes against a concurrently replaced repository,
   // even for complete backup. Native exclusive writer where supported.
   if((await readRaw(cap)).raw!==original.raw)throw fault('BACKUP_CONFLICT');
   const writer=await cap.handle.createWritable({mode:'exclusive'});
   try{
    await access(mount.id,'R',true,cap);await access(mount.id,'W',true,cap);
    if((await readRaw(cap)).raw!==original.raw)throw fault('BACKUP_CONFLICT');
    if(snapshot.stamp!==await noteStamp(db,actor,note,chats))throw fault('VERSION_CONFLICT');
    await writer.write(output);await access(mount.id,'W',true,cap);guard();await writer.close();
   }catch(e){try{await writer.abort()}catch{}throw e}
   await access(mount.id,'R',true,cap);const confirmed=await readFile(cap);if(confirmed.heads.get(note)?.hash!==result.hash)throw fault('BACKUP_INTEGRITY');
   mark(mount.id,note,{hash:result.hash,stamp:snapshot.stamp});
   openHeads={mount:mount.id,size:confirmed.size,modified:confirmed.modified,hashes:new Map([...confirmed.heads].map(([id,h])=>[id,h.hash]))};emit('MINDMAP_BACKUP_'+mode.toUpperCase(),'SUCCESS');onChange();
   return {hash:result.hash};
  })}catch(e){emit('MINDMAP_BACKUP_COMMIT','ERROR',e.code||'BACKUP_ERROR');throw e}
 }
 async function check(note){
  // Auto-query only when the existing mount registry explicitly says AUTO.
  // QUERY requires a user click; the dirty indicator stays conservative.
  try{const mount=await info();if(mount.enabled&&(await permissions.get(mount.id)).R==='A'&&!busy){
   const cap=await access(mount.id,'R',false),file=await cap.handle.getFile();
   if(!openHeads||openHeads.mount!==mount.id||openHeads.size!==file.size||openHeads.modified!==file.lastModified){const {heads,size,modified}=await readFile(cap);openHeads={mount:mount.id,size,modified,hashes:new Map([...heads].map(([id,h])=>[id,h.hash]))}};
  }}catch{openHeads=null}
  return status(note);
 }
 return Object.freeze({info,bind,unbind,sync,status,submit,check,dispose(){closed=true;mounts.dispose();permissions.dispose();memory.close();policyStore.close()}});
}
