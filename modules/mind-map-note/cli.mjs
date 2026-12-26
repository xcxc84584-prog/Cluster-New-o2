// Runs only in the authenticated browser via CommandCore. The Worker/Agent
// receives bounded results, never an IndexedDB handle or encryption key.
import {createGraphStore,ownedMember,GRAPH_POLICY as P} from './graph.mjs';
import {openDb,readProject,listSlice,readIndexState} from './loading.mjs';
import {decodeHex,encodeHex} from '../permission-registry/index.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {openChatStore} from '../chat/storage.mjs';
const fail=code=>Object.assign(Error(code),{code});
export const noteResource=id=>'mindmap:'+id;
// Note-owned uploads inherit the note root. Legacy external references keep their source guard.
export const attachmentResource=n=>n.ownedFile?noteResource(n.note):'mindmap-file:'+JSON.stringify([n.ref?.roomId??n.roomId,n.ref?.seq??n.seq,n.ref?.fileId??n.fileId]);
const integer=(s,defaultValue=null,min=0,max=Number.MAX_SAFE_INTEGER)=>{if(s===undefined&&defaultValue!==null)return defaultValue;if(typeof s!=='string'||!/^\d+$/.test(s)||!Number.isSafeInteger(+s)||+s<min||+s>max)throw fail('INVALID_ARGUMENT');return +s};
const parseJSON=s=>{try{return JSON.parse(s)}catch{throw fail('INVALID_ARGUMENT')}};
const plainNode=({actor,cx,cy,...node})=>node;
const plainEdge=({actor,note,...edge})=>edge;
export async function listNoteIds(db,actor){
 const ids=[];let anchor=null;
 do{const r=await listSlice(db,actor,{anchor});ids.push(...r.rows.map(n=>n.id));if(!r.more)return ids;anchor=r.anchor;await new Promise(r=>setTimeout(r,0))}while(anchor);
 return ids;
}
export function createMindMapApi({actorId,registry}){
 return async function execute(request,context){
  const {args:a,action}=request,op=action.slice('mindmap.'.length),db=await openDb();let chats;
  const chat=async()=>chats||(chats=await openChatStore(actorId));
  const verify=async()=>{context.signal?.throwIfAborted();await context.verify();context.guard()};
  const lock=fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actorId,fn);
  const accessPolicy=async resource=>{await verify();return context.fullPermission===true&&resource.startsWith('mindmap:')?{R:'A',W:'A',X:'A',D:'A'}:registry.get(resource);};
  const grant=async(resource,rights)=>{
   const before=await accessPolicy(resource);
   for(const right of rights){if(before[right]==='-')throw fail('RWXD_DENIED');if(before[right]==='Q'&&!await context.approve(right,resource))throw fail('RWXD_DENIED')}
   return async()=>{await verify();const policy=await accessPolicy(resource);for(const right of rights)if(policy[right]!==before[right]||policy[right]==='-')throw fail('RWXD_DENIED')};
  };
  async function graphFor(id){
   const row=await readProject(db,actorId,id);if(!row)throw fail('NOTE_NOT_FOUND');
   return {row,g:createGraphStore(db,actorId,id,{onCommit:revision=>{try{const c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actorId,id]));c.postMessage({revision});c.close()}catch{}}})};
  }
  try{
   await verify();
   if(op==='list'){
    const anchor=a.cursor===undefined?null:parseJSON(a.cursor);
    if(anchor!==null&&(!Array.isArray(anchor)||anchor.length!==2||!Number.isFinite(anchor[0])||typeof anchor[1]!=='string'))throw fail('INVALID_CURSOR');
    const r=await listSlice(db,actorId,{anchor,limit:integer(a.limit,20,1,20)}),notes=[];
    // List only automatically readable notes. QUERY notes require targeting
    // their ID directly, otherwise enumeration could disclose their names.
    for(const n of r.rows){await verify();if((await accessPolicy(noteResource(n.id))).R==='A')notes.push({id:n.id,name:n.name,revision:n.revision||0})}
    return {notes,next:r.more?JSON.stringify(r.anchor):null};
   }
   if(op==='permission.unify'){
    if(!context.owner||a.confirm!=='yes')throw fail('CONFIRMATION_REQUIRED');
    return await lock(async()=>{const before=await readIndexState(db,actorId),ids=await listNoteIds(db,actorId);if(ids.length!==integer(a.count)||!ids.length)throw fail('VERSION_CONFLICT');
     await verify();if((await readIndexState(db,actorId)).revision!==before.revision)throw fail('VERSION_CONFLICT');
     const p=decodeHex(a.policy);await registry.setAll(ids.map(noteResource),p);context.markMutation();return {count:ids.length,policy:encodeHex(p)}
    });
   }
   const {row,g}=await graphFor(a.note),resource=noteResource(a.note);
   let permissionTarget=resource;if(a.id&&op.startsWith('permission.')){const n=(await g.read(a.id)).node;if(n.ownedFile&&op==='permission.set')throw fail('INVALID_ARGUMENT');permissionTarget=n.type==='chat'?childId(resource,'chat-'+n.id):attachmentResource(n)}
   if(op==='permission.get'&&context.owner)return {policy:encodeHex(await registry.get(permissionTarget))};
   if(op==='permission.set'){
    if(!context.owner||a.confirm!=='yes')throw fail('CONFIRMATION_REQUIRED');
    return await lock(async()=>{await verify();if(!await readProject(db,actorId,a.note))throw fail('NOTE_NOT_FOUND');const p=decodeHex(a.policy);await registry.set(permissionTarget,p);context.markMutation();return {policy:encodeHex(p)}});
   }
   const rights=op==='node.delete'?['D']:op==='node.batch'?(()=>{const ops=parseJSON(a.data);if(!Array.isArray(ops)||!ops.length||ops.length>P.batch)throw fail('BATCH_LIMIT');return [...new Set(ops.map(x=>x?.op==='delete'?'D':'W'))]})():op.startsWith('node.')&&!['node.read'].includes(op)?['W']:['R'];
   const check=await grant(resource,rights);
   return await lock(async()=>{
    await check();const page={after:a.cursor||null,limit:integer(a.limit,P.page,1,P.page)};
    let result;
    if(op==='permission.get'){const targetCheck=permissionTarget===resource?check:await grant(permissionTarget,['R']);await targetCheck();result={policy:encodeHex(await registry.get(permissionTarget))};}
    else if(op==='info')result={id:row.id,name:row.name,...await g.info()};
    else if(op==='node.read'){const r=await g.read(a.id);result={...r,node:plainNode(r.node)}}
    else if(op==='tree.read'||op==='attachment.list'){const r=await g.list(page);result={...r,nodes:r.nodes.filter(n=>op!=='attachment.list'||n.type==='attachment').map(plainNode)}}
    else if(op==='tree.query'){const r=await g.relations({id:a.id,...page,direction:a.direction||'out'});result={...r,edges:r.edges.map(plainEdge)}}
    else if(op==='chat.read'||op==='attachment.read'){
     const n=(await g.read(a.id)).node;
     if(op==='chat.read'){
      if(n.type!=='chat')throw fail('INVALID_NODE_TYPE');
      // The note's own room is actor-bound and must also satisfy the
      // inherited child policy, which cannot broaden the note's rights.
      const child=await grant(childId(resource,'chat-'+n.id),['R']);await child();
      const s=await chat();if(await s.mapTitle(n.chatId,{note:n.note,node:n.id})===null)throw fail('CHAT_NOT_FOUND');
      if(a.seq!==undefined){
       const m=await s.messageDescriptor(n.chatId,integer(a.seq)),text=String(m.text||''),offset=integer(a.offset,0),length=integer(a.length,16000,1,16000);if(offset>text.length)throw fail('INVALID_RANGE');
       result={seq:m._seq,role:m.role,text:text.slice(offset,offset+length),offset,nextOffset:offset+length<text.length?offset+length:null};
      }else{const r=await s.page(n.chatId,a.cursor===undefined?undefined:integer(a.cursor),Math.min(12,page.limit),false);
      result={messages:r.messages.map(m=>({seq:m._seq,role:m.role,text:String(m.text||'').slice(0,16000),truncated:String(m.text||'').length>16000,files:m.files?.map(f=>({id:f._file,name:f.name,size:f.size}))})),next:r.older};}await child();
     }else{
      if(n.type!=='attachment')throw fail('INVALID_NODE_TYPE');
      // External room/file references are separately denied by default.
      const fileCheck=n.ownedFile?check:await grant(attachmentResource(n),['R']);await fileCheck();
      if(!n.ownedFile&&a.file!==undefined)throw fail('INVALID_ARGUMENT');const s=await chat(),offset=integer(a.offset,0),length=integer(a.length,65536,1,65536);
      const f=n.ownedFile?ownedMember((await g.ownedDescriptor(n.id)).node,a.file??null):await s.attachmentDescriptor(n.ref.roomId,n.ref.seq,n.ref.fileId);
      if(offset>f.size)throw fail('INVALID_RANGE');const end=Math.min(f.size,offset+length);let bytes=new Uint8Array(end-offset);
      if(end>offset){
       if(n.ownedFile){const r=await g.ownedChunks(n.id,s.mindMapFileCodec(n.note,n.id,f.version,f.id),offset,end,f.id);let at=0;for(const part of r.parts){bytes.set(part,at);at+=part.length}}
       else if(f._chunked)bytes=await s.fileRange(n.ref.roomId,f,offset,end);
       else{const full=await s.file(n.ref.roomId,f);const raw=atob(full.data.slice(full.data.indexOf(',')+1));bytes=Uint8Array.from(raw.slice(offset,end),v=>v.charCodeAt(0))}
      }
      result={name:f.name,size:f.size,offset,next:end<f.size?end:null,encoding:'base64',data:btoa(String.fromCharCode(...bytes))};await fileCheck();
     }
    }else{
     const version=integer(a['if-version']);let operations;
     if(op==='node.create'){const data=parseJSON(a.data);if(!data||Array.isArray(data)||typeof data!=='object')throw fail('INVALID_ARGUMENT');operations=[{...data,op:'create',id:crypto.randomUUID()}]}
     else if(op==='node.update')operations=[{op:'rename',id:a.id,name:a.name}];
     else if(op==='node.move')operations=[{op:'move',id:a.id,x:Number(a.x),y:Number(a.y)}];
     else if(op==='node.delete')operations=[{op:'delete',id:a.id}];
     else if(op==='node.batch')operations=parseJSON(a.data);
     else throw fail('UNKNOWN_COMMAND');
     // New attachments must originate from the authenticated user's file
     // chooser, not a forged room reference or an Agent-supplied path/body.
     for(const item of Array.isArray(operations)?operations:[])if(item?.op==='create'&&item.type==='attachment')throw fail('ATTACHMENT_UPLOAD_REQUIRED');
     await check();if((await g.info()).revision!==version)throw fail('VERSION_CONFLICT');
     const renames=operations.filter(item=>item.op==='rename');if(renames.length&&operations.length!==1)throw fail('BATCH_RENAME_REQUIRES_SINGLE_OPERATION');
     if(renames.length){const item=renames[0];if(typeof item.name!=='string'||!item.name.trim()||item.name.trim().length>120)throw fail('INVALID_NAME');const n=(await g.read(item.id)).node;if(n.type==='chat'){const s=await chat();if(await s.mapTitle(n.chatId,{note:n.note,node:n.id})!==null){await s.rename(n.chatId,item.name);context.markMutation()}}}
     await check();result=await g.mutate(version,operations,context.guard);context.markMutation();
     const pendingRooms=[];for(const item of operations){if(item.op==='create'&&item.type==='chat'){const n=(await g.read(item.id)).node;try{await (await chat()).ensureMapRoom(n)}catch(e){pendingRooms.push({id:n.id,error:e.code||'CHAT_ROOM_UNAVAILABLE'})}}}
     if(pendingRooms.length)result={...result,pendingRooms};
    }
    if(!['node.create','node.update','node.delete','node.move','node.batch'].includes(op))await check();return result;
   });
  }finally{chats?.close();db.close()}
 };
}
