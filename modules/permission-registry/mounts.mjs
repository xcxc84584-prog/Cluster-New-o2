import {resourceParts,childId} from './resource-id.mjs';
// Browser capability memory, not permission verification for data operations.
// The adapter remains private to the registry; public records omit handles.
export function createMountRegistry({store, actorId, newId=()=>crypto.randomUUID()}) {
  if(typeof actorId!=='string'||!actorId.trim())throw new TypeError('INVALID_REGISTRY_CONTEXT');
  let active=true, busy=false;
  const check=()=>{if(!active)throw new Error('REGISTRY_UNAVAILABLE');};
  const publicRow=({id,name,kind,state})=>Object.freeze({id,name,kind,state});
  const rows=async()=>{check();const r=await store.list(actorId);check();return r;};
  async function mount(handle){
    check();
    if(busy)throw new Error('RECOVERY_BUSY');
    if(!handle||!['file','directory'].includes(handle.kind)||typeof handle.name!=='string' ||
       typeof handle.queryPermission!=='function'||typeof handle.isSameEntry!=='function')
      throw new TypeError('INVALID_HANDLE');
    busy=true;
    try{
      for(const row of await rows()){
        if(await handle.isSameEntry(row.handle)){
          row.handle=handle;row.state=await handle.queryPermission({mode:'read'})==='granted'?'granted':'recover';
          check();await store.put(row);check();return publicRow(row);
        }
      }
      const state=await handle.queryPermission({mode:'read'})==='granted'?'granted':'recover';
      check();
      const row={actor:actorId,id:newId(),name:handle.name,kind:handle.kind,handle,state};
      await store.put(row);check();return publicRow(row);
    }finally{busy=false;}
  }
  async function refresh(){
    if(busy)throw new Error('RECOVERY_BUSY');
    busy=true;
    try{
      for(const row of await rows()){
        try{const granted=await row.handle.queryPermission({mode:'read'})==='granted';row.state=granted?'granted':row.state==='lost'?'lost':'recover';}
        catch(error) {row.state=error?.name==='NotFoundError'||row.state==='lost'?'lost':'recover';}
        check();await store.put(row);
      }
      return (await rows()).map(publicRow);
    }finally{busy=false;}
  }
  async function recover(ids,onProgress=()=>{},{automatic=false}={}){
    check();
    if(busy)throw new Error('RECOVERY_BUSY');
    busy=true;
    try{
      const snapshot=(await rows()).filter(row=>(ids==null||ids.includes(row.id))&&(!automatic||row.state==='recover'));
      let completed=0,success=0,failed=0;
      const emit=()=>onProgress(Object.freeze({total:snapshot.length,completed,success,failed}));
      emit();
      for(const row of snapshot){
        check();
        try{
          const opts={mode:'read'};
          const before=await row.handle.queryPermission(opts);
          const activated=globalThis.navigator?.userActivation?.isActive===true;
          const result=before==='granted'?'granted':await row.handle.requestPermission(opts);
          // A browser can silently return denied without an activation; keep it retryable.
          row.state=result==='granted'?'granted':automatic&&!activated?'recover':'lost';
        }catch(error){row.state=automatic&&error?.name!=='NotFoundError'?'recover':'lost';}
        check();await store.put(row);check();
        completed++;if(row.state==='granted')success++;else failed++;
        emit();
      }
      return Object.freeze({total:snapshot.length,completed,success,failed});
    }finally{busy=false;}
  }
  async function children(id){
    const {root,path}=resourceParts(id);const row=(await rows()).find(r=>r.id===root);
    if(!row||row.state!=='granted'||row.kind!=='directory')throw new Error('MOUNT_UNAVAILABLE');
    let dir=row.handle;
    for(const name of path){check();dir=await dir.getDirectoryHandle(name);}
    const result=[];
    for await(const [name,handle] of dir.entries()){check();result.push(Object.freeze({id:childId(id,name),name,kind:handle.kind,state:row.state,rootId:root}));}
    return result;
  }
  async function remove(id){
    check();if(busy)throw new Error('RECOVERY_BUSY');
    await store.remove(actorId,id);check();
  }
  return Object.freeze({mount,refresh,children,list:async()=>(await rows()).map(publicRow),recover,remove,dispose(){active=false;}});
}
