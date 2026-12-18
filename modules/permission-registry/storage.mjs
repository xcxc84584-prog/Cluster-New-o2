// Dedicated local configuration DB. No paths, handles, file data or credentials.
export async function openPermissionStorage(factory=globalThis.indexedDB) {
  if(!factory)throw new Error('INDEXEDDB_UNAVAILABLE');
  const db=await new Promise((resolve,reject)=>{
    const req=factory.open('cluster-o2-permission-registry',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('policies',{keyPath:['actor','id']});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error('DATABASE_UPGRADE_BLOCKED'));
  });
  db.onversionchange=()=>db.close();
  const pair=key=>JSON.parse(key);
  function transact(mode,fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('policies',mode);
      let req;
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error||new Error('TRANSACTION_ABORTED'));
      try{req=fn(tx.objectStore('policies'));}catch(e){tx.abort();reject(e);}
    });
  }
  return Object.freeze({
    async get(key){return (await transact('readonly',s=>s.get(pair(key))))?.policy;},
    async put(key,policy){const [actor,id]=pair(key);await transact('readwrite',s=>s.put({actor,id,policy}));},
    async list(actor){
      const rows=await transact('readonly',s=>s.getAll(IDBKeyRange.bound([actor],[actor,[]],false,true)));
      return rows.map(({id,policy})=>({id,policy}));
    },
    close(){db.close();}
  });
}
