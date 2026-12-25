// A task handle outlives view visibility, never the owning document/session.
// Authority (room lease, admission, budget, tool policy) remains in its caller.
export function createLocalTaskRuntime({onState=()=>{},maxTasks=1}={}) {
 if(!Number.isSafeInteger(maxTasks)||maxTasks<1)throw Error('INVALID_CHAT_TASK_LIMIT');
 const tasks=new Map();let closed=false,visible=true,visibleRoom=null;
 const report=(slot,state)=>{try{onState({roomId:slot.roomId,taskId:slot.taskId,state});}catch{}};
 const stateOf=slot=>visible&&(visibleRoom===null||visibleRoom===slot.roomId)?'FOREGROUND':'BACKGROUND';
 return {
  get active(){return tasks.size!==0;},
  get size(){return tasks.size;},
  get full(){return tasks.size>=maxTasks;},
  has(roomId){return tasks.has(roomId);},
  start({roomId,taskId}){
   if(closed||tasks.has(roomId)||tasks.size>=maxTasks||!roomId||!taskId||[...tasks.values()].some(t=>t.taskId===taskId))return null;
   const slot={roomId,taskId,controller:new AbortController(),paused:false};
   tasks.set(roomId,slot);report(slot,stateOf(slot));
   return Object.freeze({
    signal:slot.controller.signal,
    current:()=>!closed&&tasks.get(roomId)===slot,
    isPaused:()=>slot.paused,
    finish(state){if(tasks.get(roomId)===slot){tasks.delete(roomId);report(slot,state);}},
   });
  },
  setVisible(value,roomId=null){
   const old=new Map([...tasks.values()].map(slot=>[slot,stateOf(slot)]));
   visible=Boolean(value);visibleRoom=roomId;
   for(const slot of tasks.values())if(old.get(slot)!==stateOf(slot))report(slot,stateOf(slot));
  },
  pause(roomId){
   const slot=roomId===undefined&&tasks.size===1?tasks.values().next().value:tasks.get(roomId);
   if(!slot||slot.controller.signal.aborted||slot.paused)return false;
   slot.paused=true;report(slot,'PAUSING');return true;
  },
  isPaused(roomId){
   const slot=roomId===undefined&&tasks.size===1?tasks.values().next().value:tasks.get(roomId);
   return Boolean(slot?.paused);
  },
  cancel(roomId){
   const slot=roomId===undefined&&tasks.size===1?tasks.values().next().value:tasks.get(roomId);
   if(!slot||slot.controller.signal.aborted)return false;
   slot.controller.abort();report(slot,'CANCELLING');return true;
  },
  close(){
   if(closed)return;
   closed=true;
   const old=[...tasks.values()];tasks.clear();
   for(const slot of old){slot.controller.abort();report(slot,'DISPOSED');}
  },
 };
}
