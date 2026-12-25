import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';

const STORES=['modules','versions','files','apiPolicies','moduleData','grants'];

function reqToPromise(req){
 return new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error||new Error('IDB_REQUEST_FAILED'));
 });
}

function txDone(tx){
 return new Promise((resolve,reject)=>{
  tx.oncomplete=()=>resolve();
  tx.onabort=()=>reject(tx.error||new Error('IDB_TX_ABORTED'));
  tx.onerror=()=>reject(tx.error||new Error('IDB_TX_FAILED'));
 });
}

function actorRange(actorId,prefix=[]){
 const head=[actorId,...prefix];
 return IDBKeyRange.bound(head,[...head,'\uffff']);
}

/**
 * Lightweight startup reader: queries ONLY the `modules` object store so
 * workspace initialization never loads extension bundles, runtime, or panel JS (PRD-37).
 */
export async function readEnabledSidebarMetadata(actorId,{name=EXTENSION_POLICY.idbName,version=EXTENSION_POLICY.idbVersion}={}){
 if(!actorId||typeof indexedDB==='undefined')return [];
 // Avoid creating a brand-new database if the user has never opened Extensions.
 if(typeof indexedDB.databases==='function'){
  try{
   const list=await indexedDB.databases();
   if(!list.some(d=>d.name===name))return [];
  }catch{}
 }
 let db;
 try{
  db=await openDb(name,version);
  if(!db.objectStoreNames.contains('modules'))return [];
  const tx=db.transaction('modules','readonly');
  const done=txDone(tx);
  const rows=await reqToPromise(tx.objectStore('modules').getAll(actorRange(actorId)));
  await done;
  return rows
   .filter(m=>m&&m.enabled&&m.state==='ENABLED'&&m.sidebar)
   .map(m=>({
    id:m.id,
    name:m.name,
    version:m.activeVersion,
    sidebar:m.sidebar,
   }))
   .sort((a,b)=>a.id.localeCompare(b.id));
 }catch{
  return [];
 }finally{
  db?.close();
 }
}

/**
 * Lightweight CLI metadata reader: returns enabled modules' CLI specs from
 * `modules` and `versions` stores without reading JS bytes or loading runtime.
 */
export async function readEnabledCliMetadata(actorId,{name=EXTENSION_POLICY.idbName,version=EXTENSION_POLICY.idbVersion}={}){
 if(!actorId||typeof indexedDB==='undefined')return [];
 if(typeof indexedDB.databases==='function'){
  try{
   const list=await indexedDB.databases();
   if(!list.some(d=>d.name===name))return [];
  }catch{}
 }
 let db;
 try{
  db=await openDb(name,version);
  if(!db.objectStoreNames.contains('modules')||!db.objectStoreNames.contains('versions'))return [];
  const tx=db.transaction(['modules','versions'],'readonly');
  const done=txDone(tx);
  const mStore=tx.objectStore('modules');
  const vStore=tx.objectStore('versions');
  const out=[];
  await new Promise((resolve,reject)=>{
   const listReq=mStore.getAll(actorRange(actorId));
   listReq.onerror=()=>reject(listReq.error||new Error('IDB_REQUEST_FAILED'));
   listReq.onsuccess=()=>{
    const enabled=(listReq.result||[]).filter(m=>m&&m.enabled&&m.state==='ENABLED'&&m.capabilities?.cli?.length);
    if(!enabled.length){resolve();return;}
    let pending=enabled.length;
    for(const m of enabled){
     const vReq=vStore.get([actorId,m.id,m.activeVersion]);
     vReq.onerror=()=>{if(--pending===0)resolve();};
     vReq.onsuccess=()=>{
      const cli=vReq.result?.manifest?.capabilities?.cli;
      if(Array.isArray(cli)&&cli.length)out.push({moduleId:m.id,cli});
      if(--pending===0)resolve();
     };
    }
   };
  });
  await done;
  return out.sort((a,b)=>a.moduleId.localeCompare(b.moduleId));
 }catch{
  return [];
 }finally{
  db?.close();
 }
}

function openDb(name,version){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(name,version);
  req.onupgradeneeded=()=>{
   const db=req.result;
   if(!db.objectStoreNames.contains('modules')){
    db.createObjectStore('modules',{keyPath:['actorId','id']});
   }
   if(!db.objectStoreNames.contains('versions')){
    db.createObjectStore('versions',{keyPath:['actorId','id','version']});
   }
   if(!db.objectStoreNames.contains('files')){
    db.createObjectStore('files',{keyPath:['actorId','id','version','path']});
   }
   if(!db.objectStoreNames.contains('apiPolicies')){
    db.createObjectStore('apiPolicies',{keyPath:['actorId','apiId']});
   }
   if(!db.objectStoreNames.contains('moduleData')){
    db.createObjectStore('moduleData',{keyPath:['actorId','moduleId','key']});
   }
   if(!db.objectStoreNames.contains('grants')){
    db.createObjectStore('grants',{keyPath:['actorId','moduleId']});
   }
  };
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error||new Error('IDB_OPEN_FAILED'));
 });
}

/**
 * IndexedDB storage implementation for Extension System V1 (PRD-05, PRD-22..24, PRD-46).
 */
export async function openExtensionStorage({name=EXTENSION_POLICY.idbName,version=EXTENSION_POLICY.idbVersion}={}){
 const db=await openDb(name,version);

 async function withStore(storeNames,mode,fn){
  const tx=db.transaction(storeNames,mode);
  const done=txDone(tx);
  try{
   const result=await fn(tx);
   await done;
   return result;
  }catch(err){
   try{tx.abort();}catch{}
   done.catch(()=>{});
   throw err;
  }
 }

 return Object.freeze({
  kind:'indexeddb',
  async listModules(actorId){
   return withStore('modules','readonly',tx=>reqToPromise(tx.objectStore('modules').getAll(actorRange(actorId))));
  },
  async getModule(actorId,id){
   return withStore('modules','readonly',tx=>reqToPromise(tx.objectStore('modules').get([actorId,id])));
  },
  async putModule(actorId,record){
   const item={...record,actorId};
   await withStore('modules','readwrite',tx=>reqToPromise(tx.objectStore('modules').put(item)));
   return item;
  },
  async listEnabledSidebarEntries(actorId){
   const rows=await this.listModules(actorId);
   return rows
    .filter(m=>m&&m.enabled&&m.state==='ENABLED'&&m.sidebar)
    .map(m=>({id:m.id,name:m.name,version:m.activeVersion,sidebar:m.sidebar}))
    .sort((a,b)=>a.id.localeCompare(b.id));
  },
  async stageVersion(actorId,versionRecord,fileEntries){
   await withStore(['versions','files'],'readwrite',tx=>{
    const vStore=tx.objectStore('versions');
    const fStore=tx.objectStore('files');
    vStore.put({...versionRecord,actorId,status:'STAGING'});
    for(const f of fileEntries){
     fStore.put({
      actorId,
      id:versionRecord.id,
      version:versionRecord.version,
      path:f.path,
      bytes:f.bytes instanceof Uint8Array?f.bytes.slice():new Uint8Array(f.bytes),
      mime:f.mime,
      size:f.size,
      sha256:f.sha256,
     });
    }
   });
  },
  async commitVersion(actorId,moduleRecord,version,previousVersion=null){
   await withStore(['modules','versions','grants'],'readwrite',tx=>new Promise((resolve,reject)=>{
    const vStore=tx.objectStore('versions');
    const mStore=tx.objectStore('modules');
    const gStore=tx.objectStore('grants');
    const getStaged=vStore.get([actorId,moduleRecord.id,version]);
    getStaged.onerror=()=>reject(getStaged.error||new Error('IDB_REQUEST_FAILED'));
    getStaged.onsuccess=()=>{
     const staged=getStaged.result;
     if(!staged){
      const err=Object.assign(new Error('STAGING_VERSION_MISSING'),{code:'STAGING_VERSION_MISSING'});
      try{tx.abort();}catch{}
      reject(err);
      return;
     }
     vStore.put({...staged,status:'ACTIVE'});
     mStore.put({...moduleRecord,actorId});
     gStore.put({
      actorId,
      moduleId:moduleRecord.id,
      approvedApis:[...(moduleRecord.approvedPermissions||[])],
      version,
      updatedAt:moduleRecord.updatedAt||new Date().toISOString(),
     });
     if(previousVersion&&previousVersion!==version){
      const getPrev=vStore.get([actorId,moduleRecord.id,previousVersion]);
      getPrev.onerror=()=>reject(getPrev.error||new Error('IDB_REQUEST_FAILED'));
      getPrev.onsuccess=()=>{
       const prev=getPrev.result;
       if(prev)vStore.put({...prev,status:'PREVIOUS'});
       resolve();
      };
     }else{
      resolve();
     }
    };
   }));
  },
  async abortStaging(actorId,id,ver){
   await withStore(['versions','files'],'readwrite',tx=>new Promise((resolve,reject)=>{
    tx.objectStore('versions').delete([actorId,id,ver]);
    const fStore=tx.objectStore('files');
    const range=IDBKeyRange.bound([actorId,id,ver],[actorId,id,ver,'\uffff']);
    const req=fStore.getAllKeys(range);
    req.onerror=()=>reject(req.error||new Error('IDB_REQUEST_FAILED'));
    req.onsuccess=()=>{
     for(const k of req.result||[])fStore.delete(k);
     resolve();
    };
   }));
  },
  async reconcileStaging(actorId){
   const cleaned=[];
   const versions=await withStore('versions','readonly',tx=>reqToPromise(tx.objectStore('versions').getAll(actorRange(actorId))));
   for(const v of versions){
    if(v.status==='STAGING'){
     await this.abortStaging(actorId,v.id,v.version);
     cleaned.push(`${v.id}@${v.version}`);
    }
   }
   return cleaned;
  },
  async getVersion(actorId,id,ver){
   return withStore('versions','readonly',tx=>reqToPromise(tx.objectStore('versions').get([actorId,id,ver])));
  },
  async listVersions(actorId,id){
   const range=IDBKeyRange.bound([actorId,id],[actorId,id,'\uffff']);
   return withStore('versions','readonly',tx=>reqToPromise(tx.objectStore('versions').getAll(range)));
  },
  async getVersionFiles(actorId,id,ver){
   const range=IDBKeyRange.bound([actorId,id,ver],[actorId,id,ver,'\uffff']);
   const rows=await withStore('files','readonly',tx=>reqToPromise(tx.objectStore('files').getAll(range)));
   const map=new Map();
   for(const row of rows){
    map.set(row.path,{
     path:row.path,
     bytes:row.bytes instanceof Uint8Array?row.bytes:new Uint8Array(row.bytes),
     mime:row.mime,
     size:row.size,
     sha256:row.sha256,
    });
   }
   return map;
  },
  async getGrant(actorId,moduleId){
   return withStore('grants','readonly',tx=>reqToPromise(tx.objectStore('grants').get([actorId,moduleId])));
  },
  async putGrant(actorId,moduleId,grant){
   const row={...grant,actorId,moduleId};
   await withStore('grants','readwrite',tx=>reqToPromise(tx.objectStore('grants').put(row)));
   return row;
  },
  async deleteModule(actorId,id,{deleteData=false}={}){
   const storeNames=deleteData?['modules','versions','files','grants','moduleData']:['modules','versions','files','grants'];
   await withStore(storeNames,'readwrite',tx=>new Promise((resolve,reject)=>{
    tx.objectStore('modules').delete([actorId,id]);
    tx.objectStore('grants').delete([actorId,id]);
    const range=IDBKeyRange.bound([actorId,id],[actorId,id,'\uffff']);
    const targets=['versions','files',...(deleteData?['moduleData']:[])];
    let pending=targets.length;
    for(const storeName of targets){
     const s=tx.objectStore(storeName);
     const req=s.getAllKeys(range);
     req.onerror=()=>reject(req.error||new Error('IDB_REQUEST_FAILED'));
     req.onsuccess=()=>{
      for(const k of req.result||[])s.delete(k);
      if(--pending===0)resolve();
     };
    }
   }));
  },
  async listApiPolicies(actorId){
   return withStore('apiPolicies','readonly',tx=>reqToPromise(tx.objectStore('apiPolicies').getAll(actorRange(actorId))));
  },
  async setApiPolicy(actorId,apiId,record){
   await withStore('apiPolicies','readwrite',tx=>reqToPromise(tx.objectStore('apiPolicies').put({...record,actorId,apiId})));
  },
  async setAllApiPolicies(actorId,records){
   await withStore('apiPolicies','readwrite',tx=>{
    const s=tx.objectStore('apiPolicies');
    for(const r of records)s.put({...r,actorId});
   });
  },
  async getModuleData(actorId,moduleId,key){
   return withStore('moduleData','readonly',tx=>reqToPromise(tx.objectStore('moduleData').get([actorId,moduleId,key])));
  },
  async setModuleData(actorId,moduleId,key,value,size){
   const item={actorId,moduleId,key,value,size,updatedAt:new Date().toISOString()};
   await withStore('moduleData','readwrite',tx=>reqToPromise(tx.objectStore('moduleData').put(item)));
   return item;
  },
  async deleteModuleData(actorId,moduleId,key){
   await withStore('moduleData','readwrite',tx=>reqToPromise(tx.objectStore('moduleData').delete([actorId,moduleId,key])));
  },
  async listModuleData(actorId,moduleId){
   const range=IDBKeyRange.bound([actorId,moduleId],[actorId,moduleId,'\uffff']);
   return withStore('moduleData','readonly',tx=>reqToPromise(tx.objectStore('moduleData').getAll(range)));
  },
  close(){
   db.close();
  },
 });
}

/**
 * In-memory storage adapter matching the exact IndexedDB API for Node tests.
 */
export function createMemoryExtensionStorage(){
 const modules=new Map();
 const versions=new Map();
 const files=new Map();
 const apiPolicies=new Map();
 const moduleData=new Map();
 const grants=new Map();

 const k=(...parts)=>JSON.stringify(parts);
 const clone=v=>v===undefined?undefined:structuredClone(v);

 return Object.freeze({
  kind:'memory',
  async listModules(actorId){
   return [...modules.values()].filter(m=>m.actorId===actorId).map(clone);
  },
  async getModule(actorId,id){
   const v=modules.get(k(actorId,id));
   return v?clone(v):null;
  },
  async putModule(actorId,record){
   const item={...clone(record),actorId};
   modules.set(k(actorId,record.id),item);
   return clone(item);
  },
  async listEnabledSidebarEntries(actorId){
   return [...modules.values()]
    .filter(m=>m.actorId===actorId&&m.enabled&&m.state==='ENABLED'&&m.sidebar)
    .map(m=>({id:m.id,name:clone(m.name),version:m.activeVersion,sidebar:clone(m.sidebar)}))
    .sort((a,b)=>a.id.localeCompare(b.id));
  },
  async stageVersion(actorId,versionRecord,fileEntries){
   versions.set(k(actorId,versionRecord.id,versionRecord.version),{...clone(versionRecord),actorId,status:'STAGING'});
   for(const f of fileEntries){
    files.set(k(actorId,versionRecord.id,versionRecord.version,f.path),{
     actorId,id:versionRecord.id,version:versionRecord.version,path:f.path,
     bytes:f.bytes instanceof Uint8Array?f.bytes.slice():new Uint8Array(f.bytes),
     mime:f.mime,size:f.size,sha256:f.sha256,
    });
   }
  },
  async commitVersion(actorId,moduleRecord,version,previousVersion=null){
   const vKey=k(actorId,moduleRecord.id,version);
   const staged=versions.get(vKey);
   if(!staged)throw Object.assign(new Error('STAGING_VERSION_MISSING'),{code:'STAGING_VERSION_MISSING'});
   versions.set(vKey,{...staged,status:'ACTIVE'});
   if(previousVersion&&previousVersion!==version){
    const pKey=k(actorId,moduleRecord.id,previousVersion);
    const prev=versions.get(pKey);
    if(prev)versions.set(pKey,{...prev,status:'PREVIOUS'});
   }
   modules.set(k(actorId,moduleRecord.id),{...clone(moduleRecord),actorId});
   grants.set(k(actorId,moduleRecord.id),{
    actorId,moduleId:moduleRecord.id,
    approvedApis:[...(moduleRecord.approvedPermissions||[])],
    version,updatedAt:moduleRecord.updatedAt||new Date().toISOString(),
   });
  },
  async abortStaging(actorId,id,ver){
   versions.delete(k(actorId,id,ver));
   for(const [fk,fv] of files){
    if(fv.actorId===actorId&&fv.id===id&&fv.version===ver)files.delete(fk);
   }
  },
  async reconcileStaging(actorId){
   const cleaned=[];
   for(const v of [...versions.values()]){
    if(v.actorId===actorId&&v.status==='STAGING'){
     await this.abortStaging(actorId,v.id,v.version);
     cleaned.push(`${v.id}@${v.version}`);
    }
   }
   return cleaned;
  },
  async getVersion(actorId,id,ver){
   const v=versions.get(k(actorId,id,ver));
   return v?clone(v):null;
  },
  async listVersions(actorId,id){
   return [...versions.values()].filter(v=>v.actorId===actorId&&v.id===id).map(clone);
  },
  async getVersionFiles(actorId,id,ver){
   const map=new Map();
   for(const f of files.values()){
    if(f.actorId===actorId&&f.id===id&&f.version===ver){
     map.set(f.path,{path:f.path,bytes:f.bytes.slice(),mime:f.mime,size:f.size,sha256:f.sha256});
    }
   }
   return map;
  },
  async getGrant(actorId,moduleId){
   const g=grants.get(k(actorId,moduleId));
   return g?clone(g):null;
  },
  async putGrant(actorId,moduleId,grant){
   const row={...clone(grant),actorId,moduleId};
   grants.set(k(actorId,moduleId),row);
   return clone(row);
  },
  async deleteModule(actorId,id,{deleteData=false}={}){
   modules.delete(k(actorId,id));
   grants.delete(k(actorId,id));
   for(const [vk,vv] of versions)if(vv.actorId===actorId&&vv.id===id)versions.delete(vk);
   for(const [fk,fv] of files)if(fv.actorId===actorId&&fv.id===id)files.delete(fk);
   if(deleteData){
    for(const [dk,dv] of moduleData)if(dv.actorId===actorId&&dv.moduleId===id)moduleData.delete(dk);
   }
  },
  async listApiPolicies(actorId){
   return [...apiPolicies.values()].filter(p=>p.actorId===actorId).map(clone);
  },
  async setApiPolicy(actorId,apiId,record){
   apiPolicies.set(k(actorId,apiId),{...clone(record),actorId,apiId});
  },
  async setAllApiPolicies(actorId,records){
   for(const r of records)apiPolicies.set(k(actorId,r.apiId),{...clone(r),actorId});
  },
  async getModuleData(actorId,moduleId,key){
   const d=moduleData.get(k(actorId,moduleId,key));
   return d?clone(d):null;
  },
  async setModuleData(actorId,moduleId,key,value,size){
   const item={actorId,moduleId,key,value:clone(value),size,updatedAt:new Date().toISOString()};
   moduleData.set(k(actorId,moduleId,key),item);
   return clone(item);
  },
  async deleteModuleData(actorId,moduleId,key){
   moduleData.delete(k(actorId,moduleId,key));
  },
  async listModuleData(actorId,moduleId){
   return [...moduleData.values()].filter(d=>d.actorId===actorId&&d.moduleId===moduleId).map(clone);
  },
  close(){},
 });
}
