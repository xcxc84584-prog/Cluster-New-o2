// Account-local recycle/consistency service. Only the authenticated owner UI
// receives this mutation API; it is deliberately not registered as Agent CLI.
import {createGraphStore,recycleNodesPage,activeNodesPage,roomReferences,danglingEdgesPage,orphanGraphPage,readOrphanGraphNode} from './graph.mjs';
import {readProject,recycledNote,recycleNotesPage,restoreRecycledNote,purgeRecycledNote,recoverOriginalNote} from './loading.mjs';
const fault=code=>Object.assign(Error(code),{code});
export function createRecycleService({db,actor,getChats,alive=()=>true,onNoteChanged=()=>{},audit=()=>{}}){
 const check=()=>{if(!alive())throw fault('SESSION_CLOSED')};
 const run=fn=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,async()=>{check();return fn()});
 function graph(note){return createGraphStore(db,actor,note,{onCommit:revision=>{try{const c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actor,note]));c.postMessage({revision});c.close()}catch{}}})}
 const noteChanged=(id,revision)=>{try{onNoteChanged(id,revision)}catch{}};
 function record(event){try{audit(event)}catch{}}
 const chatStore=async()=>{check();const store=await getChats();check();return store};
 const same=(a,b)=>a&&b&&a.id===b.id&&a.revision===b.revision&&a.scope?.note===b.scope?.note&&a.scope?.node===b.scope?.node;
 async function orphan(store,row){
  const current=await store.mapRoomStatus(row.id);check();if(!same(current,row)||await roomReferences(db,actor,row.id)!==0)throw fault('ROOM_REFERENCED_OR_CHANGED');return current;
 }
 return Object.freeze({
  async list(kind,cursor=null,{limit,cancelled=()=>false}={}){
   check();
   if(kind==='notes')return recycleNotesPage(db,actor,cursor,limit);
   if(kind==='nodes')return recycleNodesPage(db,actor,cursor,limit);
   if(kind==='edges')return danglingEdgesPage(db,actor,cursor,limit);
   if(kind==='orphans')return orphanGraphPage(db,actor,cursor,limit);
   const s=await chatStore();
   if(kind==='rooms'){
    const page=await s.mapRoomPage(cursor,limit),rows=[];
    for(const room of page.rooms){if(cancelled())break;check();if(await roomReferences(db,actor,room.id)===0)rows.push(room)}
    return {...page,rows};
   }
   if(kind==='broken'){
    const page=await activeNodesPage(db,actor,cursor,limit),rows=[];
    for(const n of page.rows){if(cancelled())break;check();
     try{
      if(n.type==='chat'){if(await s.mapTitle(n.chatId,{note:n.note,node:n.id})===null)rows.push({...n,issue:'CHAT_NOT_FOUND'})}
      else if(n.ownedFile)await graph(n.note).ownedDescriptor(n.id);else await s.attachmentDescriptor(n.ref.roomId,n.ref.seq,n.ref.fileId);
     }catch(e){
      if(['CHAT_ATTACHMENT_MISSING','CHAT_SCOPE_MISMATCH','CHAT_MESSAGE_MISSING','MINDMAP_ATTACHMENT_MISSING'].includes(e.code))rows.push({...n,issue:e.code});else throw e;
     }
    }
    return {...page,rows};
   }
   throw fault('INVALID_ARGUMENT');
  },
  restoreNote:row=>run(async()=>{const next=await restoreRecycledNote(db,actor,row.id,row.deletedAt);if(!next)throw fault('VERSION_CONFLICT');noteChanged(row.id,next);record('MINDMAP_NOTE_RESTORED');return next}),
  purgeNote:row=>run(async()=>{const next=await purgeRecycledNote(db,actor,row.id,row.deletedAt);if(!next)throw fault('VERSION_CONFLICT');noteChanged(row.id,next);record('MINDMAP_NOTE_RECYCLE_PURGED');return next}),
  restoreNode:row=>run(async()=>{const g=graph(row.note),v=await g.info();const r=await g.restoreTrash(v.revision,row.id,row.deletedAt);record('MINDMAP_NODE_RESTORED');return r}),
  purgeNode:row=>run(async()=>{const g=graph(row.note),v=await g.info();const r=await g.purgeTrash(v.revision,row.id,row.deletedAt);record('MINDMAP_NODE_RECYCLE_PURGED');return r}),
  restoreRoom:row=>run(async()=>{
   const s=await chatStore(),room=await orphan(s,row),note=room.scope.note;
   if(!await readProject(db,actor,note)){
    const backup=await recycledNote(db,actor,note);
    // Restoring a room whose original note was removed creates/reopens that
    // exact note identity; a valid note is never overwritten.
    const next=backup?await restoreRecycledNote(db,actor,note,backup.deletedAt):await recoverOriginalNote(db,actor,note,(room.title||room.id).slice(0,120));
    if(next)noteChanged(note,next);
   }
   check();const g=graph(note),v=await g.info();await orphan(s,row);
   const result=await g.recoverChat(v.revision,room);record('MINDMAP_ORPHAN_ROOM_RESTORED');return result;
  }),
  purgeRoom:row=>run(async()=>{
   const s=await chatStore();await orphan(s,row);
   // Graph policy lock serializes all owner/Agent graph mutations. Chat
   // store obtains its own room lease and checks the encrypted header again
   // under that lease; busy/resumable rooms cannot be permanently purged.
   await s.purgeMapRoom(row.id,row.scope,row.revision,async()=>{check();if(await roomReferences(db,actor,row.id)!==0)throw fault('ROOM_REFERENCED_OR_CHANGED')});
   record('MINDMAP_ORPHAN_ROOM_PURGED');
  }),
  recycleBroken:row=>run(async()=>{
   const s=await chatStore(),g=graph(row.note),r=await g.read(row.id),n=r.node;
   if(n.type!==row.type||n.chatId!==row.chatId||JSON.stringify(n.ref)!==JSON.stringify(row.ref)||n.fileVersion!==row.fileVersion||JSON.stringify(n.files)!==JSON.stringify(row.files))throw fault('VERSION_CONFLICT');
   let broken=false;
   try{if(n.type==='chat')broken=await s.mapTitle(n.chatId,{note:n.note,node:n.id})===null;else if(n.ownedFile)await g.ownedDescriptor(n.id);else await s.attachmentDescriptor(n.ref.roomId,n.ref.seq,n.ref.fileId)}
   catch(e){if(['CHAT_ATTACHMENT_MISSING','CHAT_SCOPE_MISMATCH','CHAT_MESSAGE_MISSING','MINDMAP_ATTACHMENT_MISSING'].includes(e.code))broken=true;else throw e}
   if(!broken)throw fault('REFERENCE_ALREADY_REPAIRED');check();const result=await g.mutate(r.revision,[{op:'delete',id:n.id}],check);record('MINDMAP_BROKEN_REFERENCE_RECYCLED');return result;
  }),
  recoverMissingNote:row=>run(async()=>{const current=await readOrphanGraphNode(db,actor,row.note,row.id,row.trash);check();const next=await recoverOriginalNote(db,actor,current.note,(current.name||current.note).slice(0,120));if(!next)throw fault('VERSION_CONFLICT');noteChanged(current.note,next);record('MINDMAP_ORPHAN_NOTE_RECOVERED');return next}),
  repairEdge:row=>run(async()=>{const g=graph(row.note),v=await g.info();const result=await g.repairDangling(v.revision,row.from,row.to);record('MINDMAP_DANGLING_EDGE_REMOVED');return result})
 });
}
