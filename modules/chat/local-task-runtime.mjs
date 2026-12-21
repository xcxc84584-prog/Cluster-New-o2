// A task handle outlives view visibility, never the owning document/session.
// Authority (room lease, admission, budget, tool policy) remains in its caller.
export function createLocalTaskRuntime({onState=()=>{}}={}) {
 let task=null, closed=false, visible=true;
 const report=(slot,state)=>{try{onState({roomId:slot.roomId,taskId:slot.taskId,state});}catch{}};
 return {
  get active(){return task!==null;},
  start({roomId,taskId}){
   if(closed||task||!roomId||!taskId)return null;
   const slot={roomId,taskId,controller:new AbortController()};
   task=slot;report(slot,visible?'FOREGROUND':'BACKGROUND');
   return Object.freeze({
    signal:slot.controller.signal,
    current:()=>!closed&&task===slot,
    finish(state){if(task===slot){task=null;report(slot,state);}},
   });
  },
  setVisible(value){
   value=Boolean(value);
   if(visible===value)return;
   visible=value;if(task&&!closed)report(task,visible?'FOREGROUND':'BACKGROUND');
  },
  cancel(){
   if(!task||task.controller.signal.aborted)return false;
   task.controller.abort();report(task,'CANCELLING');return true;
  },
  close(){
   if(closed)return;
   closed=true;
   if(task){const old=task;task=null;old.controller.abort();report(old,'DISPOSED');}
  },
 };
}
