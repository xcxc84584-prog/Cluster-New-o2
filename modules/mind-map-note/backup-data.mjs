// Owner-authorized portable snapshots. Re-encrypt imported binaries with the
// destination device key. Do not export AI credentials, session, billing,
// runnable checkpoints, permissions or deleted/recycled content.
import {NOTE_BACKUP_POLICY as P,STORAGE_POLICY as S,MINDMAP_POLICY as G} from '../core/ai-main-core.mjs';
import {normalizeConfig} from '../core/ai-profile.mjs';
import {createGraphStore,ownedFiles,prepareOwnedAttachment,roomReferences} from './graph.mjs';
import {readProject,hasProjectKey,importBackupProject} from './loading.mjs';
import {fault,validId,hash,backupYield} from './backup-format.mjs';
const check=(ok,code='BACKUP_INVALID')=>{if(!ok)throw fault(code)};
const uuid=id=>typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const str=(v,max)=>typeof v==='string'&&v.length<=max;
const validName=n=>str(n,120)&&!!n.trim();
const mime=v=>str(v,100)&&(v===''||/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(v));
const validFileName=n=>str(n,255)&&!!n&&!/[\x00-\x1f\x7f/\\]/.test(n);
const finiteTime=t=>Number.isFinite(t)&&t>=0&&t<=8640000000000000;
const base64=parts=>parts.map(bytes=>{if(typeof bytes.toBase64==='function')return bytes.toBase64();let value='';for(let i=0;i<bytes.length;i+=8192)value+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(value)}).join('');
// Validate without allocating decoded copies of every chat attachment. Decode
// only when restoring independent binary attachments, using the native path
// where supported and a bounded fallback elsewhere.
function validateBase64(data,size){
 const padding=(3-size%3)%3;
 check(typeof data==='string'&&data.length===4*Math.ceil(size/3)&&/^[A-Za-z0-9+/]*={0,2}$/.test(data));
 check((data.endsWith('==')?2:data.endsWith('=')?1:0)===padding);
 if(padding)check(btoa(atob(data.slice(-4)))===data.slice(-4));
}
function bytesFrom(data,size){
 validateBase64(data,size);
 if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(data);
 const bytes=new Uint8Array(size);
 for(let i=0,offset=0;i<data.length;i+=P.chunkBytes){const raw=atob(data.slice(i,i+P.chunkBytes));for(let j=0;j<raw.length;j++)bytes[offset++]=raw.charCodeAt(j)}
 return bytes;
}
const dim=n=>Number.isFinite(n)&&Math.abs(n)<=G.maxCoordinate;
function fileMeta(f){check(validFileName(f?.name)&&mime(f.type)&&Number.isSafeInteger(f.size)&&f.size>=0&&f.size<=S.attachmentUploadBytes,'BACKUP_ATTACHMENT_LIMIT');return {name:f.name,type:f.type,size:f.size}}
function chatFile(f){const meta=fileMeta(f);check(typeof f.data==='string'&&/^data:[^,;]*;base64,/.test(f.data));const data=f.data.slice(f.data.indexOf(',')+1);validateBase64(data,meta.size);return {...meta,data:'data:'+meta.type+';base64,'+data}}
function message(m,convert=chatFile){check(m&&['assistant','user'].includes(m.role)&&typeof m.text==='string'&&typeof m.time==='string'&&Number.isFinite(Date.parse(m.time))&&Array.isArray(m.files)&&m.files.length<=S.attachmentGroupFiles);
 return {role:m.role,format:'md',text:m.text,time:m.time,favorite:m.favorite===true,files:m.files.map(convert),...(validId(m.runId)?{runId:m.runId}:{}),...(validId(m.modelTaskId)?{modelTaskId:m.modelTaskId}:{}),...(m.quotaStopped===true?{quotaStopped:true}:{})}}
function displayRun(r,id){
 if(!r||!validId(r.id))return null;
 const rows=(Array.isArray(r.rows)?r.rows:[]).slice(0,P.records).filter(x=>x&&str(x.id,256)&&['READ','WRITE','UPDATE','DELETE','SEARCH','USE'].includes(x.op)).map(x=>({
  id:x.id,op:x.op,target:String(x.target??'').slice(0,2048),state:['done','error','stopped'].includes(x.state)?x.state:'stopped',
  ...(Number.isFinite(x.durationMs)&&x.durationMs>=0?{durationMs:x.durationMs}:{}),...(typeof x.error==='string'?{error:x.error.slice(0,256)}:{}),
  ...(x.resultSummary?{resultSummary:Object.fromEntries(['bytes','entries'].filter(k=>Number.isFinite(x.resultSummary[k])&&x.resultSummary[k]>=0).map(k=>[k,x.resultSummary[k]]))}:{})
 }));
 return {id:r.id,chat:id,state:r.state===1?1:2,tokens:Number.isFinite(r.tokens)&&r.tokens>=0?r.tokens:null,rows};
}
function portableRoom(r,id,convert=chatFile){
 check(r&&str(r.customName??'',300)&&typeof (r.draft??'')==='string'&&typeof r.time==='string'&&Number.isFinite(Date.parse(r.time))&&Array.isArray(r.messages)&&r.messages.length<=P.messages&&Array.isArray(r.pending)&&r.pending.length<=S.attachmentGroupFiles&&Array.isArray(r.favoriteFiles)&&r.favoriteFiles.length<=P.records);
 return {customName:r.customName||'',time:r.time,draft:r.draft||'',messages:r.messages.map(m=>message(m,convert)),pending:r.pending.map(convert),favoriteFiles:r.favoriteFiles.map(convert),run:displayRun(r.run,id),archivedRuns:(Array.isArray(r.archivedRuns)?r.archivedRuns:[]).slice(0,P.records).map(x=>displayRun(x,id)).filter(Boolean)};
}
async function graphRows(g,guard=()=>{}){const nodes=[];let after=null;do{guard();const page=await g.list({after});nodes.push(...page.nodes);check(nodes.length<=P.nodes,'BACKUP_LIMIT');after=page.next}while(after);return nodes}
async function roomScope(store,node){
 const status=await store.mapRoomStatus(node.chatId);
 if(status)check(status.scope.note===node.note&&status.scope.node===node.id,'CHAT_SCOPE_MISMATCH');
 else if(await store.summary(node.chatId))throw fault('CHAT_SCOPE_MISMATCH');
 return status;
}
export async function noteStamp(db,actor,note,store){
 const project=await readProject(db,actor,note);check(project,'NOTE_NOT_FOUND');
 const graph=createGraphStore(db,actor,note),info=await graph.info(),nodes=await graphRows(graph),rooms=[];
 for(const node of nodes)if(node.type==='chat'){const status=await roomScope(store,node);rooms.push([node.id,status?.revision??null])}
 check((await graph.info()).revision===info.revision,'VERSION_CONFLICT');
 return JSON.stringify([project.revision||0,info.revision,rooms]);
}
export async function collectNote(db,actor,note,store,guard=()=>{},onProgress=()=>{},beforeRead=()=>{}){
 guard();
 const project=await readProject(db,actor,note);check(project,'NOTE_NOT_FOUND');
 const graph=createGraphStore(db,actor,note),info=await graph.info(),nodes=await graphRows(graph,guard);
 const records=Object.create(null);let count=0;const add=(key,value)=>{check(count++<P.records,'BACKUP_LIMIT');records[key]=value};
 add('meta',{id:note,name:project.name,createdAt:project.createdAt||0});
 const rooms=[],plans=new Map(),tick=backupYield(guard);let total=0,processed=0;
 // Inventory only scoped metadata, once. The same room pages are used for the
 // actual export so the counter reflects this snapshot rather than an estimate.
 for(const n of nodes){
  await tick();
  if(n.type==='chat'){
   check(uuid(n.chatId),'BACKUP_INVALID');const status=await roomScope(store,n);
   rooms.push([n.id,status?.revision??null]);
   if(status){const plan=await store.prepareMapRoomBackup(n.chatId,{note,node:n.id},guard);check(plan.revision===status.revision,'VERSION_CONFLICT');plans.set(n.id,plan);total+=plan.fileCount}
  }else{
   check(n.type==='attachment'&&n.ownedFile,'BACKUP_UNSUPPORTED_NODE');
   const members=ownedFiles(n);check(members.length>0&&members.length<=S.attachmentGroupFiles,'BACKUP_INVALID');total+=members.length;
  }
 }
 const report=()=>onProgress({processed,remaining:total-processed});
 const completed=()=>{guard();check(processed<total,'VERSION_CONFLICT');processed++;report()};
 report();
 // The mounted baseline can be large. Report the source inventory before
 // verifying that file; no attachment bytes have been processed yet.
 await beforeRead();guard();
 for(const n of nodes){
  await tick();const common={id:n.id,type:n.type,name:n.name,x:n.x,y:n.y};
  if(n.type==='chat'){
   const plan=plans.get(n.id);
   let data={customName:n.name,time:new Date(project.createdAt||0).toISOString(),draft:'',messages:[],pending:[],favoriteFiles:[],run:null,archivedRuns:[]};
   if(plan){
    const r=await plan.read(f=>{const value=chatFile(f);completed();return value});
    // Files have already been validated individually by the mapper above.
    data=portableRoom(r,n.chatId,f=>f);
    plans.delete(n.id);check((await roomScope(store,n))?.revision===plan.revision,'VERSION_CONFLICT');
   }
   add('node:'+n.id,{...common,chatId:n.chatId});add('chat:'+n.id,data);
  }else{
   check(n.type==='attachment'&&n.ownedFile,'BACKUP_UNSUPPORTED_NODE');
   const members=ownedFiles(n);check(members.length>0&&members.length<=S.attachmentGroupFiles,'BACKUP_INVALID');
   const files=[];
   for(const f of members){await tick();const meta=fileMeta(f);
    const {parts}=await graph.ownedChunks(n.id,store.mindMapFileCodec(note,n.id,f.version,f.id),0,null,f.id);
    const m={...meta,id:f.id,version:f.version};files.push(m);add('file:'+n.id+':'+(f.id??'single'),base64(parts));completed();
   }
   add('node:'+n.id,{...common,files});
  }
  let after=null;do{guard();const p=await graph.relations({id:n.id,after});for(const e of p.edges)add('edge:'+e.from+':'+e.to,{from:e.from,to:e.to});after=p.next}while(after);
 }
 check(processed===total,'VERSION_CONFLICT');
 const stamp=JSON.stringify([project.revision||0,info.revision,rooms]);
 check(stamp===await noteStamp(db,actor,note,store),'VERSION_CONFLICT');
 guard();const digest=await hash(records,guard);guard();return {records,stamp,hash:digest};
}
// Validate every key, node, relationship, file length and room scope before
// registering any project. No backup input can set another actor's identity.
export async function importNote(db,actor,note,records,store,guard=()=>{},{sourceId=note,remap=false,replace=null,beforeCommit=async()=>{},validateCommit=async()=>{},withCommit=fn=>fn(),withCleanup=fn=>fn()}={}){
 guard();
 check(validId(note)&&validId(sourceId)&&records.meta?.id===sourceId&&validName(records.meta.name)&&finiteTime(records.meta.createdAt));
 if(!replace&&await hasProjectKey(db,actor,note))return {existing:true};
 if(replace)check(remap&&replace.stamp===await noteStamp(db,actor,note,store),'VERSION_CONFLICT');
 const row={id:note,key:actor+'|'+note,accountId:actor,name:records.meta.name,createdAt:records.meta.createdAt,revision:replace?replace.project+1:0};
 const nodes=[],edges=[],chunks=[],rooms=[],keys=new Set(['meta']),ids=new Set(),roomIds=new Set(),mapped=new Map();
 for(const key of Object.keys(records).filter(k=>k.startsWith('node:')).sort()){
  guard();
  const n=records[key];check(n&&validId(n.id)&&key==='node:'+n.id&&validName(n.name)&&dim(n.x)&&dim(n.y)&&nodes.length<P.nodes);keys.add(key);ids.add(n.id);
  const node={actor,note,id:remap?crypto.randomUUID():n.id,type:n.type,name:n.name,x:n.x,y:n.y,cx:Math.floor(n.x/G.tile),cy:Math.floor(n.y/G.tile)};mapped.set(n.id,node.id);
  if(n.type==='chat'){
   check(uuid(n.chatId)&&!roomIds.has(n.chatId));roomIds.add(n.chatId);node.chatId=remap?crypto.randomUUID():n.chatId;
   const k='chat:'+n.id;keys.add(k);rooms.push({node,room:portableRoom(records[k],node.chatId)});
  }else{
   check(n.type==='attachment'&&Array.isArray(n.files)&&n.files.length>0&&n.files.length<=S.attachmentGroupFiles);
   let total=0;const members=new Set(),meta=[];
   for(const f of n.files){
    const m=fileMeta(f);total+=m.size;check(total<=S.attachmentPendingBytes&&Number.isSafeInteger(f.version)&&f.version>0&&((n.files.length===1&&f.id===null)||(n.files.length>1&&validId(f.id)))&&!members.has(f.id));members.add(f.id);
    const k='file:'+n.id+':'+(f.id??'single');keys.add(k);const bytes=bytesFrom(records[k],m.size);
    const upload=await prepareOwnedAttachment(new File([bytes],m.name,{type:m.type}),store.mindMapFileCodec(note,node.id,f.version,f.id));
    const prefix=f.id===null?[actor,note,node.id]:[actor,note,node.id,f.id];
    upload.chunks.forEach((record,i)=>chunks.push([[...prefix,i],record]));meta.push({...m,id:f.id,version:f.version});
   }
   node.ownedFile=true;
   if(meta.length===1){const {id,version,...file}=meta[0];node.file=file;node.fileVersion=version}else node.files=meta;
  }
  nodes.push(node);
 }
 const degree=new Map(),tick=backupYield(guard);
 for(const key of Object.keys(records).filter(k=>k.startsWith('edge:'))){await tick();const e=records[key];check(e&&ids.has(e.from)&&ids.has(e.to)&&e.from!==e.to&&key==='edge:'+e.from+':'+e.to);keys.add(key);
  for(const id of [e.from,e.to]){const d=(degree.get(id)||0)+1;check(d<=G.degree);degree.set(id,d)}
  edges.push({actor,note,from:mapped.get(e.from),to:mapped.get(e.to)});
 }
 check(Object.keys(records).every(k=>keys.has(k)),'BACKUP_INVALID');
 // The project is not visible until all room snapshots have been saved.
 // Use the existing exclusive per-room lease and never overwrite a room.
 guard();
 const created=[],leases=[],stagedLeases=[];
 let published=false;
 try{
  if(replace){
   // No live writer or protected task may be displaced. Hold exclusive room
   // leases until publication, and compare the complete preview stamp again.
   const current=createGraphStore(db,actor,note);
   for(const old of await graphRows(current))if(old.type==='chat'){
    const status=await roomScope(store,old);if(!status)continue;
    check(!status.protectedTask,'CHAT_TASK_PROTECTED');
    let claim;try{claim=await store.claim(old.chatId,{allowMapCreate:{note,node:old.id}})}catch(e){if(e.code==='CHAT_ALREADY_CLAIMED')throw fault('CHAT_ROOM_BUSY');throw e}
    if(!claim)throw fault('CHAT_ROOM_BUSY');
    leases.push(old.chatId);
    check(!(await roomScope(store,old))?.protectedTask,'CHAT_TASK_PROTECTED');
   }
   check(replace.stamp===await noteStamp(db,actor,note,store),'VERSION_CONFLICT');
  }
  for(const {node,room} of rooms){
   guard();const scope={note,node:node.id};
   if(await store.mapRoomStatus(node.chatId))throw fault('BACKUP_ROOM_CONFLICT');
   const claim=await store.claim(node.chatId,{create:true,allowMapCreate:scope,waitMs:1500});
   if(!claim||claim.room){if(claim)store.release(node.chatId);throw fault('BACKUP_ROOM_CONFLICT')}
   stagedLeases.push(node.chatId);
   await store.save({id:node.chatId,_mindMap:scope,...room,bound:normalizeConfig({model:'none'}),usage:[]},{keepActive:true,credential:null});created.push({id:node.chatId,scope,revision:(await store.mapRoomStatus(node.chatId)).revision});
  }
  // All room creation and binary preparation is independent of the map
  // mutation lock. Recheck native/RWXD access immediately before publication.
  await beforeCommit();guard();
  const revision=await withCommit(async()=>{
   guard();await validateCommit();guard();if(replace)check(replace.stamp===await noteStamp(db,actor,note,store),'VERSION_CONFLICT');
   const revision=await importBackupProject(db,row,nodes,edges,chunks,{replace,guard});check(Number.isSafeInteger(revision),'VERSION_CONFLICT');published=true;return revision;
  });
  let stamp=null;try{stamp=await noteStamp(db,actor,note,store)}catch{}
  return {revision,stamp};
 }catch(e){
  // Roll back only rooms created by this attempt, and only while no project
  // exists. Existing rooms, later edits and active tasks are never purged.
  for(const id of stagedLeases.splice(0))store.release(id);
  if(!published)for(const r of created)try{await withCleanup(()=>store.purgeMapRoom(r.id,r.scope,r.revision,async()=>{
   check(await roomReferences(db,actor,r.id)===0,'BACKUP_ROOM_CONFLICT');
  }))}catch{}
  throw e;
 }finally{for(const id of [...stagedLeases,...leases])store.release(id)}
}
