// Graph metadata shares the Note DB upgrade and account scope. Owned file
// chunks live in a separate encrypted store, not in viewport records. Edges are directed but not
// restricted to a single parent or tree.
import {MINDMAP_POLICY as P,STORAGE_POLICY} from '../core/ai-main-core.mjs';
export const GRAPH_POLICY=P;
const N='map-nodes',E='map-edges',S='map-revisions',T='map-trash-nodes',A='map-trash-edges',PROJECT='projects',F='map-file-data';
export const GRAPH_STORES=Object.freeze([N,E,S,T,A,F]);
export function removeGraphMetadata(tx,actor,note){const p=[actor,note],r=IDBKeyRange.bound(p,[...p,[]],false,true);tx.objectStore(N).delete(r);tx.objectStore(E).delete(r);tx.objectStore(T).delete(r);tx.objectStore(A).delete(r);tx.objectStore(S).delete(p);tx.objectStore(F).delete(r)}
const fault=code=>Object.assign(Error(code),{code});
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const coordinate=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=P.maxCoordinate;
const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
const range=(prefix,after)=>IDBKeyRange.bound(after?[...prefix,...after]:prefix,[...prefix,[]],!!after,true);
export function upgradeGraph(db,tx){
 if(!db.objectStoreNames.contains(N)){
  const s=db.createObjectStore(N,{keyPath:['actor','note','id']});
  s.createIndex('spatial',['actor','note','cx','cy','id']);
 }
 if(!db.objectStoreNames.contains(E)){
  const s=db.createObjectStore(E,{keyPath:['actor','note','from','to']});
  s.createIndex('incoming',['actor','note','to','from']);
 }
 if(!db.objectStoreNames.contains(S))db.createObjectStore(S,{keyPath:['actor','note']});
 if(!db.objectStoreNames.contains(F))db.createObjectStore(F);
 if(!db.objectStoreNames.contains(T))db.createObjectStore(T,{keyPath:['actor','note','id']});
 if(!db.objectStoreNames.contains(A)){const s=db.createObjectStore(A,{keyPath:['actor','note','from','to']});s.createIndex('incoming',['actor','note','to','from']);}
 for(const name of [N,T]){const s=tx.objectStore(name);if(!s.indexNames.contains('chat-ref'))s.createIndex('chat-ref',['actor','chatId']);if(!s.indexNames.contains('attachment-ref'))s.createIndex('attachment-ref',['actor','ref.roomId']);}

}
const fileChunkBytes=STORAGE_POLICY.markdownAttachmentChunkBytes;
export async function prepareOwnedAttachment(file,codec){
 if(!(file instanceof Blob)||!Number.isSafeInteger(file.size)||file.size<0||file.size>STORAGE_POLICY.attachmentUploadBytes)throw fault('ATTACHMENT_LIMIT');
 const name=typeof file.name==='string'?file.name:'';
 if(!name||name.length>255||/[\x00-\x1f\x7f/\\]/.test(name))throw fault('INVALID_NAME');
 const meta={name,size:file.size,type:String(file.type||'').slice(0,100)},chunks=[];
 for(let offset=0;offset<file.size;offset+=fileChunkBytes)chunks.push(await codec.seal(chunks.length,new Uint8Array(await file.slice(offset,offset+fileChunkBytes).arrayBuffer())));
 return {meta,chunks};
}
function validateUpload(upload){
 const meta=upload?.meta,parts=upload?.chunks;
 if(!meta||!Number.isSafeInteger(meta.size)||meta.size<0||meta.size>STORAGE_POLICY.attachmentUploadBytes||
    typeof meta.name!=='string'||!meta.name||meta.name.length>255||typeof meta.type!=='string'||meta.type.length>100||
    !Array.isArray(parts)||parts.length!==Math.ceil(meta.size/fileChunkBytes))throw fault('INVALID_ATTACHMENT_UPLOAD');
 for(const [i,record] of parts.entries())if(!(record?.iv instanceof Uint8Array)||record.iv.length!==12||!(record.data instanceof ArrayBuffer)||record.data.byteLength!==Math.min(fileChunkBytes,meta.size-i*fileChunkBytes)+16)throw fault('INVALID_ATTACHMENT_UPLOAD');
}
// V6 single-file records retain their original encryption namespace and key.
export function ownedFiles(n){return Array.isArray(n.files)?n.files:n.file?[{...n.file,id:null,version:n.fileVersion}]:[]}
export function ownedMember(n,member=null){
 const rows=ownedFiles(n);if(!n.ownedFile||!rows.length)throw fault('MINDMAP_ATTACHMENT_MISSING');
 const f=rows.find(x=>x.id===member);if(!f)throw fault(rows.length>1&&member===null?'ATTACHMENT_MEMBER_REQUIRED':'MINDMAP_ATTACHMENT_MISSING');return f;
}
const cleanName=v=>{if(typeof v!=='string'||!v.trim()||v.trim().length>120)throw fault('INVALID_NAME');return v.trim()};
export function createGraphStore(db,actor,note,{onCommit=()=>{}}={}){
 if(typeof actor!=='string'||!actor||!validId(note))throw fault('INVALID_NOTE');
 const prefix=[actor,note],key=id=>[...prefix,id],edgeKey=(a,b)=>[...prefix,a,b];
 async function transact(mode,fn,expected){
  const tx=db.transaction([PROJECT,...GRAPH_STORES],mode),done=new Promise((ok,no)=>{tx.oncomplete=ok;tx.onabort=()=>no(tx.error||fault('TRANSACTION_ABORTED'))});
  // Attach a handler immediately; application validation aborts the transaction.
  done.catch(()=>{});
  try{
   const project=await req(tx.objectStore(PROJECT).get(actor+'|'+note));
   if(!project||project.accountId!==actor||project.deletedAt)throw fault('NOTE_NOT_FOUND');
   const ss=tx.objectStore(S),state=await req(ss.get(prefix))||{actor,note,revision:0,count:0};
   if(mode==='readwrite'&&(!Number.isSafeInteger(expected)||expected!==state.revision))throw fault('VERSION_CONFLICT');
   const result=await fn(tx.objectStore(N),tx.objectStore(E),state,tx.objectStore(T),tx.objectStore(A),tx.objectStore(F));
   if(mode==='readwrite'){state.revision++;ss.put(state)}
   await done;
   if(mode==='readwrite')try{onCommit(state.revision)}catch{}
   return {...result,revision:state.revision,count:state.count};
  }catch(e){try{tx.abort()}catch{}await done.catch(()=>{});throw e}
 }
 const checkedId=id=>{if(!validId(id))throw fault('INVALID_NODE_ID');return id};
 async function fetchNode(ns,id){const row=await req(ns.get(key(checkedId(id))));if(!row)throw fault('NODE_NOT_FOUND');return row}
 const clip=(n,limit)=>Math.min(limit,Math.max(1,Number.isSafeInteger(n)?n:P.page));
 async function slice(index,r,limit){const rows=await req(index.getAll(r,limit+1));return {rows:rows.slice(0,limit),more:rows.length>limit}}
 async function edgesFor(es,id){const a=await req(es.getAll(range(key(id)),P.degree+1)),b=await req(es.index('incoming').getAll(range(key(id)),P.degree+1));return [...a,...b]}
 return Object.freeze({
  info:()=>transact('readonly',async()=>({note})),
  read:id=>transact('readonly',async ns=>({node:await fetchNode(ns,id)})),
  ownedDescriptor:id=>transact('readonly',async(ns,es,state,trash,archived,files)=>{
   const n=await fetchNode(ns,id),entries=ownedFiles(n);
   if(!n.ownedFile||!entries.length||entries.length>STORAGE_POLICY.attachmentGroupFiles)throw fault('MINDMAP_ATTACHMENT_MISSING');
   for(const f of entries){const prefix=f.id===null?key(id):[...key(id),f.id];if(await req(files.count(range(prefix)))!==Math.ceil(f.size/fileChunkBytes))throw fault('MINDMAP_ATTACHMENT_MISSING')}
   return {node:n};
  }),
  ownedChunks:async(id,codec,begin=0,end=null,member=null,{signal}={})=>{
   signal?.throwIfAborted();
   const {node}=await transact('readonly',async(ns,es,state,trash,archived,files)=>{
    const n=await fetchNode(ns,id),f=ownedMember(n,member),prefix=member===null?key(id):[...key(id),member];
    if(await req(files.count(range(prefix)))!==Math.ceil(f.size/fileChunkBytes))throw fault('MINDMAP_ATTACHMENT_MISSING');return {node:n}
   }),f=ownedMember(node,member),prefix=member===null?key(id):[...key(id),member];
   end=end??f.size;if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||begin>end||end>f.size)throw fault('INVALID_RANGE');
   const result=[];
   for(let i=Math.floor(begin/fileChunkBytes);i<Math.ceil(end/fileChunkBytes);i++){
    signal?.throwIfAborted();
    const at=i*fileChunkBytes,record=await req(db.transaction(F,'readonly').objectStore(F).get([...prefix,i])),bytes=record?await codec.open(i,record):null;
    if(!bytes||bytes.length!==Math.min(fileChunkBytes,f.size-at))throw fault('MINDMAP_ATTACHMENT_MISSING');result.push(bytes.subarray(Math.max(0,begin-at),Math.min(bytes.length,end-at)));
   }
   const current=await transact('readonly',async ns=>({node:await fetchNode(ns,id)})),latest=ownedMember(current.node,member);
   signal?.throwIfAborted();
   if(latest.size!==f.size||latest.name!==f.name||latest.version!==f.version)throw fault('VERSION_CONFLICT');return {node,file:f,parts:result};
  },
  replaceOwned:(expected,id,version,upload,member=null)=>transact('readwrite',async(ns,es,state,trash,archived,files)=>{
   const n=await fetchNode(ns,id),f=ownedMember(n,member);if(f.version!==version||upload.meta.name!==f.name)throw fault('VERSION_CONFLICT');
   validateUpload(upload);if(ownedFiles(n).reduce((sum,x)=>sum+x.size,0)-f.size+upload.meta.size>STORAGE_POLICY.attachmentPendingBytes)throw fault('ATTACHMENT_LIMIT');
   const prefix=member===null?key(id):[...key(id),member];await req(files.delete(range(prefix)));for(const [i,record] of upload.chunks.entries())await req(files.add(record,[...prefix,i]));
   if(member===null){n.file={...upload.meta};n.fileVersion++}
   else n.files=n.files.map(x=>x.id===member?{...upload.meta,id:member,version:version+1}:x);
   await req(ns.put(n));return {node:n};
  },expected),
  list:({after=null,limit=P.page}={})=>transact('readonly',async ns=>{
   const {rows,more}=await slice(ns,range(prefix,after?[checkedId(after)]:null),clip(limit,P.page));
   return {nodes:rows,next:more?rows.at(-1).id:null}
  }),
  relations:({id,after=null,limit=P.page,direction='out'}={})=>transact('readonly',async(ns,es)=>{
   await fetchNode(ns,id);if(!['in','out'].includes(direction))throw fault('INVALID_ARGUMENT');const {rows,more}=await slice(direction==='in'?es.index('incoming'):es,range(key(id),after?[checkedId(after)]:null),clip(limit,P.page));
   return {edges:rows,next:more?rows.at(-1)[direction==='in'?'from':'to']:null}
  }),
  viewport:({left,top,right,bottom})=>transact('readonly',async(ns,es)=>{
   if(![left,top,right,bottom].every(Number.isFinite)||right<left||bottom<top)throw fault('INVALID_VIEWPORT');
   const minX=Math.floor(Math.max(-P.maxCoordinate,left-P.width)/P.tile),maxX=Math.floor(Math.min(P.maxCoordinate,right)/P.tile);
   const minY=Math.floor(Math.max(-P.maxCoordinate,top-P.height)/P.tile),maxY=Math.floor(Math.min(P.maxCoordinate,bottom)/P.tile);
   if(Math.max(0,maxX-minX+1)*Math.max(0,maxY-minY+1)>P.maxTiles)throw fault('VIEWPORT_LIMIT');
   const rows=[];let more=false;const ix=ns.index('spatial');
   outer:for(let x=minX;x<=maxX;x++)for(let y=minY;y<=maxY;y++){
    const tile=await slice(ix,range([...prefix,x,y]),P.limit);
    for(const n of tile.rows){if(n.x+P.width<left||n.y+P.height<top||n.x>right||n.y>bottom)continue;if(rows.length===P.limit){more=true;break outer}rows.push(n)}
    more||=tile.more;
   }
   const visible=new Set(rows.map(n=>n.id)),edges=[];
   for(const n of rows){for(const edge of await req(es.getAll(range(key(n.id)),P.degree)))if(visible.has(edge.to))edges.push(edge)}
   return {nodes:rows,edges,more};
  }),
  // Owner-only recycle actions are not part of the Agent batch vocabulary.
  restoreTrash:(expected,id,deletedAt)=>transact('readwrite',async(ns,es,state,trash,archived)=>{
   const k=key(checkedId(id)),entry=await req(trash.get(k));if(!entry||entry.deletedAt!==deletedAt)throw fault('VERSION_CONFLICT');
   if(await req(ns.getKey(k)))throw fault('NODE_EXISTS');
   const {deletedAt:ignored,...row}=entry;await req(ns.add(row));await req(trash.delete(k));state.count++;
   let restoredEdges=0,pendingEdges=0;
   const total=await req(archived.count(range(key(id))))+await req(archived.index('incoming').count(range(key(id)))),archivedRows=await edgesFor(archived,id);
   pendingEdges=Math.max(0,total-archivedRows.length);
   for(const edge of archivedRows){
    if(!await req(ns.getKey(key(edge.from)))||!await req(ns.getKey(key(edge.to)))){pendingEdges++;continue}
    const k=edgeKey(edge.from,edge.to);
    if(!await req(es.getKey(k))){
     if((await edgesFor(es,edge.from)).length>=P.degree||(await edgesFor(es,edge.to)).length>=P.degree){pendingEdges++;continue}
     await req(es.add(edge));restoredEdges++;
    }
    await req(archived.delete(k));
   }
   return {node:row,restoredEdges,pendingEdges};
  },expected),
  purgeTrash:(expected,id,deletedAt)=>transact('readwrite',async(ns,es,state,trash,archived,files)=>{
   const k=key(checkedId(id)),entry=await req(trash.get(k));if(!entry||entry.deletedAt!==deletedAt)throw fault('VERSION_CONFLICT');
   // Incoming index may have historical edges from several deletion cycles.
   // Delete by cursor rather than truncating to the live degree limit.
   await req(archived.delete(range(key(id))));
   await new Promise((resolve,reject)=>{const r=archived.index('incoming').openCursor(range(key(id)));r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c)return resolve();c.delete();c.continue()}});
   if(entry.ownedFile)await req(files.delete(range(k)));await req(trash.delete(k));return {purged:id};
  },expected),
  repairDangling:(expected,from,to)=>transact('readwrite',async(ns,es)=>{
   const k=edgeKey(checkedId(from),checkedId(to));if(!await req(es.getKey(k)))throw fault('VERSION_CONFLICT');
   if(await req(ns.getKey(key(from)))&&await req(ns.getKey(key(to))))throw fault('EDGE_NOT_DANGLING');
   await req(es.delete(k));return {removed:{from,to}};
  },expected),
  recoverChat:(expected,room)=>transact('readwrite',async(ns,es,state,trash)=>{
   const id=checkedId(room?.scope?.node),k=key(id);
   if(room.scope.note!==note||typeof room.id!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(room.id))throw fault('CHAT_SCOPE_MISMATCH');
   if(await req(ns.getKey(k))||await req(trash.getKey(k)))throw fault('NODE_EXISTS');
   const row={actor,note,id,type:'chat',name:cleanName((room.title||'Recovered chat').slice(0,120)),chatId:room.id,x:0,y:0,cx:0,cy:0};
   await req(ns.add(row));state.count++;return {node:row};
  },expected),
  mutate:(expected,operations,guard=()=>{},uploads=new Map())=>{
   if(!Array.isArray(operations)||!operations.length||operations.length>P.batch)throw fault('BATCH_LIMIT');
   return transact('readwrite',async(ns,es,state,trash,archived,files)=>{
    const changed=[];
    const put=async row=>{row.cx=Math.floor(row.x/P.tile);row.cy=Math.floor(row.y/P.tile);await req(ns.put(row));changed.push(row.id)};
    for(const op of operations){
     guard();if(!op||typeof op!=='object')throw fault('INVALID_OPERATION');
     const id=checkedId(op.id);
     if(op.op==='create'){
      if(await req(ns.getKey(key(id)))||await req(trash.getKey(key(id))))throw fault('NODE_EXISTS');
      if(!['chat','attachment'].includes(op.type)||!coordinate(op.x)||!coordinate(op.y))throw fault('INVALID_NODE');
      const row={actor,note,id,type:op.type,name:cleanName(op.name),x:op.x,y:op.y};
      if(op.type==='chat')row.chatId=crypto.randomUUID();
      else if(uploads.has(id)){
       const upload=uploads.get(id);row.ownedFile=true;
       if(Array.isArray(upload)){
        if(upload.length<2||upload.length>STORAGE_POLICY.attachmentGroupFiles||new Set(upload.map(x=>x.id)).size!==upload.length)throw fault('INVALID_ATTACHMENT_UPLOAD');
        let total=0;row.files=[];
        for(const part of upload){validateUpload(part);if(!validId(part.id))throw fault('INVALID_ATTACHMENT_UPLOAD');total+=part.meta.size;if(total>STORAGE_POLICY.attachmentPendingBytes)throw fault('ATTACHMENT_LIMIT');
         row.files.push({...part.meta,id:part.id,version:1});for(const [i,record] of part.chunks.entries())await req(files.add(record,[...key(id),part.id,i]));
        }
       }else{validateUpload(upload);row.file={...upload.meta};row.fileVersion=1;for(const [i,record] of upload.chunks.entries())await req(files.add(record,[...key(id),i]))}
      }else throw fault('ATTACHMENT_UPLOAD_REQUIRED');
      await put(row);state.count++;
     }else{
      const row=await fetchNode(ns,id);
      if(op.op==='delete'){
       await req(trash.add({...row,deletedAt:Date.now()}));
       for(const e of await edgesFor(es,id)){await req(archived.put(e));await req(es.delete(edgeKey(e.from,e.to)))}
       await req(ns.delete(key(id)));state.count--;changed.push(id);
      }else if(op.op==='rename'){row.name=cleanName(op.name);if(row.ownedFile&&row.file){const ext=/\.[^.]+$/.exec(row.file.name)?.[0]||'';const next=row.name;if(/[\x00-\x1f\x7f/\\]/.test(next))throw fault('INVALID_NAME');row.file={...row.file,name:ext&&!next.toLowerCase().endsWith(ext.toLowerCase())?next+ext:next};row.name=row.file.name.slice(0,120)}await put(row)}
      else if(op.op==='move'){if(!coordinate(op.x)||!coordinate(op.y))throw fault('INVALID_COORDINATE');row.x=op.x;row.y=op.y;await put(row)}
      else if(op.op==='connect'||op.op==='disconnect'){
       const to=checkedId(op.to);if(to===id)throw fault('INVALID_EDGE');await fetchNode(ns,to);
       const k=edgeKey(id,to);
       if(op.op==='disconnect')await req(es.delete(k));
       else if(!await req(es.getKey(k))){
        if((await edgesFor(es,id)).length>=P.degree||(await edgesFor(es,to)).length>=P.degree)throw fault('EDGE_LIMIT');
        await req(es.add({actor,note,from:id,to}));
       }changed.push(id,to);
      }else throw fault('INVALID_OPERATION');
     }
    }
    guard();return {changed:[...new Set(changed)]};
   },expected);
  },
 });
}

async function readPage(db,store,actor,after,limit){
 const tx=db.transaction([store,PROJECT],'readonly'),s=tx.objectStore(store),p=[actor];
 const n=Math.max(1,Math.min(P.page,Number.isSafeInteger(limit)?limit:P.page));
 if(after!==null&&after!==undefined&&(!Array.isArray(after)||after.length!==2||!after.every(validId)))throw fault('INVALID_CURSOR');
 const rows=await req(s.getAll(range(p,after||null),n+1)),hasMore=rows.length>n,entries=rows.slice(0,n),result=[];
 for(const row of entries){const project=await req(tx.objectStore(PROJECT).get(actor+'|'+row.note));if(project?.accountId===actor&&!project.deletedAt)result.push(row)}
 return {rows:result,next:hasMore?[entries.at(-1).note,entries.at(-1).id]:null,scanned:entries.length};
}
export const recycleNodesPage=(db,actor,after=null,limit=P.page)=>readPage(db,T,actor,after,limit);
export const activeNodesPage=(db,actor,after=null,limit=P.page)=>readPage(db,N,actor,after,limit);
export async function roomReferences(db,actor,roomId){
 const tx=db.transaction([N,T],'readonly'),p=[actor,roomId];let count=0;
 for(const name of [N,T])for(const index of ['chat-ref','attachment-ref'])count+=await req(tx.objectStore(name).index(index).count(IDBKeyRange.only(p)));
 return count;
}

export async function danglingEdgesPage(db,actor,after=null,limit=P.page){
 if(after!==null&&(!Array.isArray(after)||after.length!==3||!after.every(validId)))throw fault('INVALID_CURSOR');
 const cap=Math.max(1,Math.min(P.page,Number.isSafeInteger(limit)?limit:P.page)),tx=db.transaction([E,N,PROJECT],'readonly');
 const rows=await req(tx.objectStore(E).getAll(range([actor],after),cap+1)),entries=rows.slice(0,cap),bad=[];
 for(const edge of entries){
  const project=await req(tx.objectStore(PROJECT).get(actor+'|'+edge.note));
  if(project?.accountId!==actor||project.deletedAt)continue;
  const from=await req(tx.objectStore(N).getKey([actor,edge.note,edge.from])),to=await req(tx.objectStore(N).getKey([actor,edge.note,edge.to]));
  if(!from||!to)bad.push(edge);
 }
 const last=entries.at(-1);return {rows:bad,next:rows.length>cap?[last.note,last.from,last.to]:null,scanned:entries.length};
}

export async function orphanGraphPage(db,actor,cursor=null,limit=P.page){
 const store=cursor?.store==='trash'?T:N,after=cursor?.after||null,cap=Math.max(1,Math.min(P.page,Number.isSafeInteger(limit)?limit:P.page));
 if(after&&(!Array.isArray(after)||after.length!==2||!after.every(validId)))throw fault('INVALID_CURSOR');
 const tx=db.transaction([store,PROJECT,'note-trash'],'readonly'),rows=await req(tx.objectStore(store).getAll(range([actor],after),cap+1)),entries=rows.slice(0,cap),bad=[];
 for(const n of entries){
  const project=await req(tx.objectStore(PROJECT).get(actor+'|'+n.note));
  if(project?.accountId===actor&&!project.deletedAt)continue;
  if(await req(tx.objectStore('note-trash').getKey([actor,n.note])))continue;
  bad.push({...n,trash:store===T,issue:'NOTE_NOT_FOUND'});
 }
 const last=entries.at(-1);
 return {rows:bad,scanned:entries.length,next:rows.length>cap?{store:store===T?'trash':'live',after:[last.note,last.id]}:store===N?{store:'trash',after:null}:null};
}
export async function readOrphanGraphNode(db,actor,note,id,trash){
 const tx=db.transaction([trash?T:N,PROJECT,'note-trash'],'readonly'),row=await req(tx.objectStore(trash?T:N).get([actor,note,id]));
 if(!row)throw fault('NODE_NOT_FOUND');
 const project=await req(tx.objectStore(PROJECT).get(actor+'|'+note));
 if(project?.accountId===actor&&!project.deletedAt||await req(tx.objectStore('note-trash').getKey([actor,note])))throw fault('REFERENCE_ALREADY_REPAIRED');
 return row;
}
