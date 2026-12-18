// Dedicated IndexedDB structured-clone store for native handles.
export async function openMountStorage(factory=globalThis.indexedDB){
  if(!factory)throw new Error('INDEXEDDB_UNAVAILABLE');
  const db=await new Promise((resolve,reject)=>{
    const req=factory.open('cluster-o2-mount-memory',1);
    req.onupgradeneeded=()=>{
      const s=req.result.createObjectStore('mounts',{keyPath:['actor','id']});
      s.createIndex('actor','actor');
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error('DATABASE_UPGRADE_BLOCKED'));
  });
  db.onversionchange=()=>db.close();
  function transact(mode,fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('mounts',mode);let req;
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error||new Error('TRANSACTION_ABORTED'));
      try{req=fn(tx.objectStore('mounts'));}catch(e){tx.abort();reject(e);}
    });
  }
  return Object.freeze({
    list:actor=>transact('readonly',s=>s.index('actor').getAll(actor)),
    put:row=>transact('readwrite',s=>s.put(row)),
    remove:(actor,id)=>transact('readwrite',s=>s.delete([actor,id])),
    close:()=>db.close()
  });
}
