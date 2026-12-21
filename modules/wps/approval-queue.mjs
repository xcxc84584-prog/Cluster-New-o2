// FIFO approval requests with per-request deadlines. Only the active item is
// shown by the host, while every agent keeps an independent resolve path.
export function createApprovalQueue({limit=16,onActivate=()=>{}}={}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>128)throw new RangeError('invalid approval queue limit');
 let queued=[],current=null,disposed=false;
 function activate(){if(current||disposed)return;current=queued.shift()||null;if(current)onActivate(current);}
 function settle(item,choice){
  if(!item)return false;
  clearTimeout(item.timer);
  if(current===item){current=null;item.resolve(choice);queueMicrotask(activate);return true;}
  const index=queued.indexOf(item);if(index<0)return false;
  queued.splice(index,1);item.resolve(choice);return true;
 }
 return Object.freeze({
  request(detail,timeoutMs){
   if(disposed||queued.length+(current?1:0)>=limit)return Promise.resolve('reject');
   return new Promise(resolve=>{
    const item={detail,resolve,timer:null};
    item.timer=setTimeout(()=>settle(item,'reject'),Math.max(0,Number(timeoutMs)||0));
    queued.push(item);activate();
   });
  },
  current(){return current;},
  finish(choice){return settle(current,choice);},
  dispose(){if(disposed)return;disposed=true;for(const item of [...queued])settle(item,'reject');settle(current,'reject');queued=[];current=null;}
 });
}
