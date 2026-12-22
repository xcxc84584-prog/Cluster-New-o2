import {CHAT_REPLICA_POLICY as policy} from '../core/ai-main-core.mjs';
// Actor-scoped invalidations only. The encrypted local store is the source of
// truth; the channel carries no messages, credentials, tasks or tool payloads.
export function createRoomReplica({actor, read, apply, onError = () => {}, onCommit = () => {}, onHandoff = () => {}}) {
 const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('cluster-o2:room-replica:v'+policy.version+':'+actor) : null;
 let room = null, epoch = 0, requested = false, pumping = false, closed = false;
 async function pump() {
  if(pumping || !room || closed)return;
  pumping=true;
  try {
   while(requested&&room&&!closed){
    requested=false;
    const id=room, generation=epoch;
    try {
     const snapshot=await read(id);
     if(!closed&&generation===epoch&&room===id)apply(snapshot);
    } catch(error) {
     if(!closed&&generation===epoch)onError(error);
    }
   }
  } finally { pumping=false; }
 }
 function refresh(){if(room&&!closed){requested=true;void pump();}}
 if(channel)channel.onmessage=event=>{
  const data=event.data;
  if(data?.version!==policy.version||typeof data.room!=='string')return;
  if(data.type==='room-handoff'){
   const now=Date.now();
   if(Number.isSafeInteger(data.deadline)&&data.deadline>now&&data.deadline<=now+policy.takeoverWaitMs)
    void Promise.resolve().then(()=>onHandoff({room:data.room,deadline:data.deadline})).catch(onError);
   return;
  }
  if(data.type!=='room-committed')return;
  if(data.room===room)refresh();
  onCommit(data.room);
 };
 return {
  watch(id){room=id;epoch++;requested=false;if(room)refresh();},
  notify(id){if(!closed&&typeof id==='string'&&id){channel?.postMessage({version:policy.version,type:'room-committed',room:id});onCommit(id);}},
  requestHandoff(id){if(!closed&&typeof id==='string'&&id)channel?.postMessage({version:policy.version,type:'room-handoff',room:id,deadline:Date.now()+policy.takeoverWaitMs});},
  refresh,
  close(){closed=true;room=null;epoch++;requested=false;channel?.close();},
 };
}
