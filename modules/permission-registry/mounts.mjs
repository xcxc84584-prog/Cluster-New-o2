import {resourceParts,childId} from './resource-id.mjs';
// Browser capability memory, not permission verification for data operations.
// The adapter remains private to the registry; public records omit handles.
export function createMountRegistry({store, actorId, newId=()=>crypto.randomUUID()}) {
  if(typeof actorId!=='string'||!actorId.trim())throw new TypeError('INVALID_REGISTRY_CONTEXT');
  let active=true, busy=false;
  // Keep the originally authorized native handle alive for this account/session.
  // IndexedDB is durable memory, not the source of a new handle on every operation.
  const live=new Map();
  const remember=row=>live.set(row.id,{handle:row.handle,revision:row.handleRevision});
  const check=()=>{if(!active)throw new Error('REGISTRY_UNAVAILABLE');};
  const publicRow=({id,name,kind,state})=>Object.freeze({id,name,kind,state});
  function useLiveHandle(row){
    const cached=live.get(row.id);
    if(cached&&cached.revision===row.handleRevision)row.handle=cached.handle;
    else remember(row);
    return row;
  }
  const rows=async()=>{
    check();const r=await store.list(actorId);check();
    const ids=new Set(r.map(row=>row.id));
    for(const id of live.keys())if(!ids.has(id))live.delete(id);
    return r.map(useLiveHandle);
  };
  async function read(id){
    check();
    if(!store.get)return (await rows()).find(row=>row.id===id);
    const row=await store.get(actorId,id);
    check();
    if(!row){live.delete(id);return undefined;}
    return useLiveHandle(row);
  }
  async function save(row){check();await store.put(row);check();remember(row);}
  async function setState(row,state){
    check();
    if(typeof store.updateState==='function'){
      const updated=await store.updateState(actorId,row.id,row.handleRevision,state);check();
      if(!updated){live.delete(row.id);return false;}
      row.state=state;
    }else{row.state=state;await save(row);}
    return true;
  }
  async function mount(handle){
    check();
    if(busy)throw new Error('RECOVERY_BUSY');
    if(!handle||!['file','directory'].includes(handle.kind)||typeof handle.name!=='string' ||
       typeof handle.queryPermission!=='function'||typeof handle.isSameEntry!=='function')
      throw new TypeError('INVALID_HANDLE');
    busy=true;
    try{
      // Probe native write access without prompting; directory picker already requests readwrite.
      try{await handle.queryPermission({mode:'readwrite'});}catch{/* read-only mount remains valid */}
      for(const row of await rows()){
        if(row.kind!==handle.kind)continue;
        let same=false;
        try{same=await handle.isSameEntry(row.handle)}catch(error){
          // A deleted or invalid saved native handle must not block mounting
          // a newly selected independent entry. Keep its registry record.
          if(!['NotFoundError','InvalidStateError'].includes(error?.name))throw error;
        }
        if(same){
          row.handle=handle;row.handleRevision=crypto.randomUUID();row.state=await handle.queryPermission({mode:'read'})==='granted'?'granted':'recover';
          await save(row);return publicRow(row);
        }
      }
      const state=await handle.queryPermission({mode:'read'})==='granted'?'granted':'recover';
      check();
      const row={actor:actorId,id:newId(),name:handle.name,kind:handle.kind,handle,handleRevision:crypto.randomUUID(),state};
      await save(row);return publicRow(row);
    }finally{busy=false;}
  }
  async function refresh({shouldContinue=()=>true}={}){
    if(busy)throw new Error('RECOVERY_BUSY');
    busy=true;
    try{
      for(const row of await rows()){
        if(!shouldContinue())break;
        const previous=row.state;let next;
        try{const granted=await row.handle.queryPermission({mode:'read'})==='granted';next=granted?'granted':previous==='lost'?'lost':'recover';if(granted)try{await row.handle.queryPermission({mode:'readwrite'});}catch{/* read remains granted */}}
        catch(error){next=error?.name==='NotFoundError'||previous==='lost'?'lost':'recover';}
        // Do not persist results of permission probes interrupted by backgrounding.
        if(!shouldContinue())break;
        if(next!==previous)await setState(row,next);
      }
      return (await rows()).map(publicRow);
    }finally{busy=false;}
  }
  async function recover(ids,onProgress=()=>{},{automatic=false,shouldContinue=()=>true}={}){
    check();
    if(busy)throw new Error('RECOVERY_BUSY');
    busy=true;
    try{
      const snapshot=(await rows()).filter(row=>(ids==null||ids.includes(row.id))&&(!automatic||row.state==='recover'));
      let completed=0,success=0,failed=0;
      const emit=()=>onProgress(Object.freeze({total:snapshot.length,completed,success,failed}));
      emit();
      for(const row of snapshot){
        check();if(automatic&&!shouldContinue())break;
        const previous=row.state;let next;
        try{
          const opts={mode:'read'};
          const before=await row.handle.queryPermission(opts);
          if(automatic&&!shouldContinue())break;
          const result=before==='granted'?'granted':await row.handle.requestPermission(opts);
          // Noninteractive denial may mean browser activation is unavailable, not a lost file.
          next=result==='granted'?'granted':automatic?'recover':'lost';
        }catch(error){
          const retryable=['SecurityError','NotAllowedError','AbortError','InvalidStateError'].includes(error?.name);
          next=error?.name==='NotFoundError'?'lost':automatic||retryable?(previous==='lost'?'lost':'recover'):'lost';
        }
        if(automatic&&!shouldContinue())break;
        if(next!==previous)await setState(row,next);
        completed++;if(row.state==='granted')success++;else failed++;
        emit();
      }
      return Object.freeze({total:snapshot.length,completed,success,failed});
    }finally{busy=false;}
  }
  async function children(id){
    const {root,path}=resourceParts(id);const row=await read(root);
    if(!row||row.state!=='granted'||row.kind!=='directory')throw new Error('MOUNT_UNAVAILABLE');
    let dir=row.handle;
    for(const name of path){check();dir=await dir.getDirectoryHandle(name);}
    const result=[];
    for await(const [name,handle] of dir.entries()){check();result.push(Object.freeze({id:childId(id,name),name,kind:handle.kind,state:row.state,rootId:root}));}
    return result;
  }
  async function remove(id){
    check();if(busy)throw new Error('RECOVERY_BUSY');
    await store.remove(actorId,id);check();live.delete(id);
  }
  // Host-only capability access for trusted WPS. Never return handles through the public bridge.
  async function capability(id){
    const row=await read(id);
    if(!row)throw new Error('MOUNT_LOST');
    return Object.freeze({handle:row.handle,revision:row.handleRevision,kind:row.kind});
  }
  function requestWrite(id){
    check();const cached=live.get(id);
    if(!cached)throw new Error('MOUNT_LOST');
    return cached.handle.requestPermission({mode:'readwrite'});
  }
  return Object.freeze({mount,refresh,children,capability,requestWrite,list:async()=>(await rows()).map(publicRow),describe:async id=>{const row=await read(id);return row?publicRow(row):null},recover,remove,dispose(){active=false;live.clear();}});
}


// Module metadata listing: never pass a native handle outside the host, and
// never prompt for QUERY or a stale native grant. The cursor is an ordering
// boundary, not authority; all candidates are re-authorized on every page.
export async function listAuthorizedMountMetadata({mounts,permissions,payload={},signal,isActive=()=>true}){
 const check=()=>{if(signal?.aborted||!isActive())throw Object.assign(Error('CANCELLED'),{code:'CANCELLED'});};
 const {cursor='',limit=20}=payload;
 if(typeof cursor!=='string'||cursor.length>128||!Number.isInteger(limit)||limit<1||limit>50)
  throw Object.assign(Error('INVALID_ARGUMENT'),{code:'INVALID_ARGUMENT'});
 check();
 const candidates=(await mounts.list()).filter(row=>typeof row.id==='string'&&row.id>cursor&&row.state==='granted')
  .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const items=[];
 for(const row of candidates){
  check();
  if((await permissions.get(row.id)).R!=='A')continue;
  try{
   const before=await mounts.capability(row.id);
   if(await before.handle.queryPermission({mode:'read'})!=='granted')continue;
   check();
   // Compare revision again after asynchronous native permission lookup.
   const current=await mounts.capability(row.id);
   if(current.revision!==before.revision||(await permissions.get(row.id)).R!=='A')continue;
  }catch(error){check();if(['MOUNT_LOST','NotFoundError','NotAllowedError','SecurityError'].includes(error?.code||error?.name)||error?.message==='MOUNT_LOST')continue;throw error;}
  check();
  items.push({id:row.id,name:row.name,kind:row.kind});
  if(items.length>limit)break;
 }
 const hasMore=items.length>limit;
 if(hasMore)items.pop();
 return {items,nextCursor:hasMore?items.at(-1).id:null};
}
