import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {registerExtensionCommands,unregisterExtensionCommands,getExtensionCommands,UI_COMMANDS} from '../command-core/registry.mjs';
import {buildNativeFilesZip} from '../chat/history-zip.mjs';
import {extError,createApiRegistry,registerCoreExtensionApis} from './api-registry.mjs';
import {parseZipArchive,readFolderEntries,mimeForPath} from './zip-reader.mjs';
import {validateExtensionManifest,compareSemver,satisfiesRange} from './manifest.mjs';
import {bundleExtensionUiHtml,bundleHeadlessRunnerHtml} from './bundler.mjs';

const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:false});

function bytesToBase64(bytes){
 let binary='';
 const chunk=0x8000;
 for(let i=0;i<bytes.length;i+=chunk){
  binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));
 }
 return btoa(binary);
}

function base64ToBytes(b64){
 const binary=atob(b64);
 const out=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)out[i]=binary.charCodeAt(i);
 return out;
}

const byteLength=v=>{
 try{return encoder.encode(JSON.stringify(v??null)).byteLength;}catch{return Infinity;}
};

const localized=(value,locale=0)=>{
 if(typeof value==='string')return value;
 if(!value||typeof value!=='object')return '';
 const keys=['zh','en','fr','ja','es','hi'];
 const k=typeof locale==='number'?keys[locale]||'zh':locale;
 return value[k]||value.zh||value.en||Object.values(value)[0]||'';
};

/**
 * Extension System V1 Manager (PRD-23..38, PRD-44..48).
 * Owns transactional install/update/rollback, capability registration,
 * sandboxed iframe mounting, headless execution, backup/restore, and multi-tab sync.
 */
export function createExtensionManager({
 actorId,
 storage,
 apiRegistry=null,
 commandCoreHooks=null,
 audit=null,
 authorize=null,
 locks=globalThis.navigator?.locks??null,
 broadcastChannelFactory=null,
 headlessExecutor=null,
 sandboxUrl='/assets/extensions/sandbox-frame.html',
 getPaletteVars=()=>({}),
 getLanguage=()=>0,
 limits=EXTENSION_POLICY,
}){
 if(!actorId||!storage)throw extError('INVALID_MANAGER_CONTEXT','actorId and storage are required');

 const registry=apiRegistry||createApiRegistry({storage,actorId,audit,authorize});
 const services=new Map(); // serviceName -> { moduleId, spec }
 const listeners=new Set();
 const tabId=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():'tab-'+Math.random().toString(36).slice(2);
 let modulesCache=[];
 let initialized=false;
 let activeFrame=null; // { moduleId, session, iframe, container, cleanup, controller, inflight }
 const headlessSessions=new Set();
 let lockQueue=Promise.resolve();
 let disposed=false;

 const emit=(event,detail={})=>{
  for(const fn of listeners)try{fn(event,detail);}catch{}
 };

 const logEvent=(eventType,status,moduleId=null,errorCode=null,message=eventType,extra={})=>{
  if(typeof audit!=='function')return;
  try{
   audit({
    plugin_id:'extensions',
    task_id:moduleId?`ext.${moduleId}`:'ext.manager',
    category:status==='DENIED'?'SECURITY':'EC',
    severity:status==='ERROR'?'ERROR':status==='DENIED'?'WARN':'INFO',
    event_type:eventType,
    status,
    ...(errorCode?{error_code:errorCode}:{}),
    message,
    attributes:{
     source:'modules/extensions/runtime.mjs',
     ...(moduleId?{module_id:moduleId}:{}),
     ...(errorCode?{error_code:errorCode}:{}),
     ...extra,
    },
   });
  }catch{}
 };

 const makeChannel=()=>{
  const name=`cluster-o2:extensions:${actorId}`;
  if(typeof broadcastChannelFactory==='function')return broadcastChannelFactory(name);
  if(typeof BroadcastChannel==='function')try{return new BroadcastChannel(name);}catch{return null;}
  return null;
 };
 const channel=makeChannel();
 const broadcast=(reason,moduleId=null)=>{
  if(!channel)return;
  try{channel.postMessage({type:'ext-change',actorId,tabId,reason,moduleId,ts:Date.now()});}catch{}
 };

 if(channel){
  const onSync=e=>{
   const d=e.data;
   if(!d||d.type!=='ext-change'||d.actorId!==actorId||d.tabId===tabId)return;
   void syncFromRemoteTab(d);
  };
  if(typeof channel.addEventListener==='function')channel.addEventListener('message',onSync);
  else channel.onmessage=onSync;
 }

 function withLock(fn){
  if(locks&&typeof locks.request==='function'){
   return locks.request(`cluster-o2:ext-lock:${actorId}`,()=>fn());
  }
  const run=lockQueue.then(fn,fn);
  lockQueue=run.then(()=>{},()=>{});
  return run;
 }

 function buildAdapters(){
  return {
   selfInfo:async ctx=>{
    if(!ctx.moduleId)return {id:null};
    const mod=modulesCache.find(m=>m.id===ctx.moduleId)||await storage.getModule(actorId,ctx.moduleId);
    if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${ctx.moduleId}`);
    return {
     id:mod.id,
     name:localized(mod.name,getLanguage()),
     version:mod.activeVersion,
     state:mod.state,
     enabled:mod.enabled,
     capabilities:Object.keys(mod.capabilities||{}),
    };
   },
   sidebarRegister:async(payload,ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    const mod=await storage.getModule(actorId,ctx.moduleId);
    if(!mod||!mod.sidebar)throw extError('CAPABILITY_NOT_DECLARED','Module did not declare sidebar capability');
    return {registered:true,moduleId:mod.id,title:payload?.title||mod.sidebar.title,icon:payload?.icon||mod.sidebar.icon};
   },
   panelRender:async(payload,ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    return {rendered:true,moduleId:ctx.moduleId,title:payload?.title||null};
   },
   storageRead:async({key},ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    const row=await storage.getModuleData(actorId,ctx.moduleId,key);
    return {key,exists:Boolean(row),value:row?row.value:null};
   },
   storageWrite:async({key,value},ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    const size=byteLength(value);
    if(!Number.isFinite(size)||size>limits.maxModuleDataBytes)throw extError('STORAGE_QUOTA_EXCEEDED','Value exceeds maxModuleDataBytes');
    const existing=await storage.listModuleData(actorId,ctx.moduleId);
    const otherBytes=existing.filter(r=>r.key!==key).reduce((sum,r)=>sum+(r.size||0),0);
    if(otherBytes+size>limits.maxModuleDataBytes)throw extError('STORAGE_QUOTA_EXCEEDED','Module storage exceeds maxModuleDataBytes');
    await storage.setModuleData(actorId,ctx.moduleId,key,value,size);
    return {key,saved:true,size};
   },
   storageDelete:async({key},ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    await storage.deleteModuleData(actorId,ctx.moduleId,key);
    return {key,deleted:true};
   },
   serviceList:async()=>({
    services:[...services.entries()].map(([name,entry])=>({
     service:name,
     moduleId:entry.moduleId,
     description:localized(entry.spec.description,getLanguage()),
    })),
   }),
   serviceInvoke:async({service,payload={}},ctx)=>invokeService(service,payload,{callerModuleId:ctx.moduleId,signal:ctx.signal}),
   wpsList:async()=>({
    commands:[...UI_COMMANDS,...getExtensionCommands()].map(c=>({id:c.id,action:c.action,engine:c.engine})),
   }),
   wpsExecute:async({command},ctx)=>{
    if(typeof commandCoreHooks?.executeWps!=='function')throw extError('PROVIDER_UNAVAILABLE','WPS executor unavailable');
    return commandCoreHooks.executeWps(command,{signal:ctx.signal});
   },
  };
 }

 // Only register core APIs once when manager owns or initializes the registry.
 if(!registry.getApi('extension.self.info')){
  registerCoreExtensionApis(registry,buildAdapters());
 }

 function validateDependencies(manifest,currentModules,ignoreId=null){
  const byId=new Map(currentModules.map(m=>[m.id,m]));
  for(const [depId,range] of Object.entries(manifest.dependencies||{})){
   if(depId===ignoreId)continue;
   const dep=byId.get(depId);
   if(!dep||!dep.enabled||dep.state!=='ENABLED'){
    throw extError('MISSING_DEPENDENCY',`Required dependency ${depId} (${range}) is missing or disabled`,{depId,range});
   }
   if(!satisfiesRange(dep.activeVersion,range)){
    throw extError('DEPENDENCY_VERSION_MISMATCH',`Dependency ${depId}@${dep.activeVersion} does not satisfy ${range}`,{depId,installed:dep.activeVersion,range});
   }
  }
 }

 function unregisterCapabilities(moduleId){
  unregisterExtensionCommands(moduleId);
  for(const [name,entry] of services){
   if(entry.moduleId===moduleId)services.delete(name);
  }
 }

 function registerCapabilities(moduleRecord,manifest){
  unregisterCapabilities(moduleRecord.id);
  const cli=manifest?.capabilities?.cli||[];
  if(cli.length){
   registerExtensionCommands(moduleRecord.id,cli.map(item=>({
    action:item.action,
    description:item.description,
    required:item.required,
    optional:item.optional,
    rwxd:item.rwxd,
    requiresConsent:item.requiresConsent,
   })));
  }
  const svcs=manifest?.capabilities?.services||[];
  for(const spec of svcs){
   if(services.has(spec.name)&&services.get(spec.name).moduleId!==moduleRecord.id){
    unregisterCapabilities(moduleRecord.id);
    throw extError('SERVICE_CONFLICT',`Service ${spec.name} is already owned by ${services.get(spec.name).moduleId}`);
   }
   services.set(spec.name,{moduleId:moduleRecord.id,spec});
  }
 }

 async function refreshCacheAndCapabilities(){
  modulesCache=await storage.listModules(actorId);
  // Clear all extension registrations before re-applying enabled ones atomically.
  for(const cmd of getExtensionCommands())unregisterExtensionCommands(cmd.moduleId);
  services.clear();
  for(const m of modulesCache){
   if(m.enabled&&m.state==='ENABLED'){
    const ver=await storage.getVersion(actorId,m.id,m.activeVersion);
    if(ver?.manifest){
     try{registerCapabilities(m,ver.manifest);}
     catch(err){
      logEvent('EXT_ACTIVATE_FAILED','ERROR',m.id,err.code||'ACTIVATE_FAILED',`Failed to activate ${m.id}`);
     }
    }
   }
  }
  commandCoreHooks?.refreshWps?.();
  emit('change',{modules:getModules()});
 }

 async function init(){
  if(initialized)return getModules();
  await storage.reconcileStaging(actorId);
  await registry.loadPolicies();
  await refreshCacheAndCapabilities();
  initialized=true;
  logEvent('EXT_MANAGER_INIT','SUCCESS',null,null,'Extension manager initialized',{count:modulesCache.length});
  return getModules();
 }

 async function syncFromRemoteTab(detail={}){
  await registry.loadPolicies();
  await refreshCacheAndCapabilities();
  if(activeFrame){
   const mod=modulesCache.find(m=>m.id===activeFrame.moduleId);
   if(!mod||!mod.enabled||mod.state!=='ENABLED'||mod.activeVersion!==activeFrame.version){
    unmountUiFrame();
   }
  }
  emit('remote-sync',detail);
 }

 function getModules(){
  return modulesCache
   .map(m=>({...m,capabilities:m.capabilities||{}}))
   .sort((a,b)=>a.id.localeCompare(b.id));
 }

 function getSidebarEntries(){
  return modulesCache
   .filter(m=>m.enabled&&m.state==='ENABLED'&&m.sidebar)
   .map(m=>({id:m.id,name:m.name,version:m.activeVersion,sidebar:m.sidebar}))
   .sort((a,b)=>a.id.localeCompare(b.id));
 }

 async function getModuleDetails(id){
  const mod=modulesCache.find(m=>m.id===id)||await storage.getModule(actorId,id);
  if(!mod)return null;
  const versions=await storage.listVersions(actorId,id);
  const activeVer=versions.find(v=>v.version===mod.activeVersion)||null;
  const grant=await storage.getGrant(actorId,id);
  const dataRows=await storage.listModuleData(actorId,id);
  return {
   module:mod,
   manifest:activeVer?.manifest||null,
   versions:versions.sort((a,b)=>compareSemver(b.version,a.version)),
   approvedPermissions:grant?.approvedApis||mod.approvedPermissions||[],
   pendingPermissions:mod.pendingPermissions||[],
   dataBytes:dataRows.reduce((s,r)=>s+(r.size||0),0),
   dataKeys:dataRows.length,
  };
 }

 async function installNormalizedPackage(pkg,{sourceType='zip',enable=true,approveInitialPermissions=false,approveAddedPermissions=false}={}){
  return withLock(async()=>{
   const manifest=validateExtensionManifest(pkg.manifestText,pkg.files,limits);
   const existing=await storage.getModule(actorId,manifest.id);
   if(!existing&&modulesCache.length>=limits.maxModulesPerActor){
    throw extError('MAX_MODULES_REACHED',`Maximum ${limits.maxModulesPerActor} modules reached`);
   }
   validateDependencies(manifest,modulesCache,manifest.id);

   const prevVersion=existing?.activeVersion||null;
   if(existing&&existing.activeVersion===manifest.version){
    const prevVerRec=await storage.getVersion(actorId,manifest.id,manifest.version);
    if(prevVerRec&&prevVerRec.packageHash===pkg.packageHash){
     return {module:existing,manifest,idempotent:true,addedPermissions:[]};
    }
    throw extError('VERSION_CONFLICT',`Module ${manifest.id}@${manifest.version} already exists with different content`);
   }
   if(existing&&compareSemver(manifest.version,existing.activeVersion)<0){
    throw extError('VERSION_DOWNGRADE_REJECTED',`Cannot install older version ${manifest.version} over ${existing.activeVersion}`);
   }

   // PRD-44: Permission escalation guard. Never silently grant new APIs on update.
   const existingGrant=existing?await storage.getGrant(actorId,manifest.id):null;
   const prevApproved=existingGrant?.approvedApis||existing?.approvedPermissions||[];
   const addedPermissions=existing
    ?manifest.permissions.filter(p=>!prevApproved.includes(p))
    :[...manifest.permissions];
   const approvedPermissions=existing
    ?(approveAddedPermissions?[...new Set([...prevApproved,...manifest.permissions])]:prevApproved.filter(p=>manifest.permissions.includes(p)))
    :(approveInitialPermissions?[...manifest.permissions]:[]);
   const pendingPermissions=existing
    ?(approveAddedPermissions?[]:addedPermissions)
    :(approveInitialPermissions?[]:[...manifest.permissions]);

   const now=new Date().toISOString();
   const versionRecord={
    id:manifest.id,
    version:manifest.version,
    manifest,
    packageHash:pkg.packageHash,
    totalBytes:pkg.totalBytes,
    fileCount:pkg.fileCount,
    installedAt:now,
    sourceType,
   };

   const targetEnabled=existing?existing.enabled:Boolean(enable);
   const moduleRecord={
    id:manifest.id,
    name:manifest.name,
    description:manifest.description,
    author:manifest.author,
    icon:manifest.icon,
    activeVersion:manifest.version,
    previousVersion:prevVersion,
    enabled:targetEnabled,
    state:targetEnabled?'ENABLED':'DISABLED',
    capabilities:{
     sidebar:Boolean(manifest.capabilities.sidebar),
     cli:(manifest.capabilities.cli||[]).map(c=>c.action),
     services:(manifest.capabilities.services||[]).map(s=>s.name),
    },
    sidebar:manifest.capabilities.sidebar||null,
    dependencies:manifest.dependencies,
    requestedPermissions:manifest.permissions,
    approvedPermissions,
    pendingPermissions,
    packageHash:pkg.packageHash,
    totalBytes:pkg.totalBytes,
    fileCount:pkg.fileCount,
    sourceType,
    updatedAt:now,
    installedAt:existing?.installedAt||now,
   };

   // Transactional staging -> commit -> activation with automatic rollback on failure.
   await storage.stageVersion(actorId,versionRecord,[...pkg.files.values()]);
   try{
    if(targetEnabled){
     // Pre-validate CLI/Service registration conflicts before committing.
     const prevManifest=existing&&prevVersion?(await storage.getVersion(actorId,existing.id,prevVersion))?.manifest:null;
     try{
      registerCapabilities(moduleRecord,manifest);
     }catch(err){
      if(prevManifest&&existing.enabled)registerCapabilities(existing,prevManifest);
      else unregisterCapabilities(manifest.id);
      throw err;
     }
    }
    await storage.commitVersion(actorId,moduleRecord,manifest.version,prevVersion);
   }catch(err){
    await storage.abortStaging(actorId,manifest.id,manifest.version).catch(()=>{});
    logEvent('EXT_INSTALL_FAILED','ERROR',manifest.id,err.code||'INSTALL_FAILED',`Failed to install ${manifest.id}@${manifest.version}`);
    throw err;
   }

   await refreshCacheAndCapabilities();
   broadcast(existing?'update':'install',manifest.id);
   logEvent(existing?'EXT_UPDATED':'EXT_INSTALLED','SUCCESS',manifest.id,null,`${existing?'Updated':'Installed'} ${manifest.id}@${manifest.version}`,{
    version:manifest.version,
    source_type:sourceType,
    pending_permissions:pendingPermissions.length,
   });
   return {module:modulesCache.find(m=>m.id===manifest.id),manifest,idempotent:false,addedPermissions,pendingPermissions};
  });
 }

 async function installFromZip(input,options={}){
  const pkg=await parseZipArchive(input,limits);
  return installNormalizedPackage(pkg,{...options,sourceType:'zip'});
 }

 async function installFromFolder(source,options={}){
  const pkg=await readFolderEntries(source,limits);
  return installNormalizedPackage(pkg,{...options,sourceType:'folder'});
 }

 async function installFromFiles(rawEntries,options={}){
  const {normalizePackageFiles}=await import('./zip-reader.mjs');
  const pkg=await normalizePackageFiles(rawEntries,limits);
  return installNormalizedPackage(pkg,{...options,sourceType:options.sourceType||'files'});
 }

 async function setModuleState(id,targetState,enabled){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const ver=await storage.getVersion(actorId,id,mod.activeVersion);
   if(!ver?.manifest)throw extError('VERSION_NOT_FOUND',`Version missing for ${id}@${mod.activeVersion}`);
   if(enabled){
    validateDependencies(ver.manifest,modulesCache,id);
    registerCapabilities({...mod,enabled:true,state:'ENABLED'},ver.manifest);
   }else{
    unregisterCapabilities(id);
    if(activeFrame?.moduleId===id)unmountUiFrame();
   }
   const updated={...mod,enabled,state:targetState,updatedAt:new Date().toISOString()};
   await storage.putModule(actorId,updated);
   await refreshCacheAndCapabilities();
   broadcast('state:'+targetState,id);
   logEvent(`EXT_${targetState}`,'SUCCESS',id,null,`Module ${id} -> ${targetState}`);
   return updated;
  });
 }

 const enableModule=id=>setModuleState(id,'ENABLED',true);
 const disableModule=id=>setModuleState(id,'DISABLED',false);
 const pauseModule=id=>setModuleState(id,'PAUSED',false);
 const resumeModule=id=>setModuleState(id,'ENABLED',true);

 async function approvePermissions(id,apis=null){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const toApprove=Array.isArray(apis)
    ?mod.pendingPermissions.filter(p=>apis.includes(p))
    :[...(mod.pendingPermissions||[])];
   const approvedPermissions=[...new Set([...(mod.approvedPermissions||[]),...toApprove])];
   const pendingPermissions=(mod.pendingPermissions||[]).filter(p=>!toApprove.includes(p));
   const updated={...mod,approvedPermissions,pendingPermissions,updatedAt:new Date().toISOString()};
   await storage.putModule(actorId,updated);
   await storage.putGrant(actorId,id,{approvedApis:approvedPermissions,version:mod.activeVersion,updatedAt:updated.updatedAt});
   await refreshCacheAndCapabilities();
   broadcast('permissions',id);
   logEvent('EXT_PERMISSIONS_APPROVED','SUCCESS',id,null,`Approved permissions for ${id}`,{approved:toApprove.length});
   return updated;
  });
 }

 async function rollbackModule(id){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   if(!mod.previousVersion)throw extError('NO_PREVIOUS_VERSION',`Module ${id} has no previous version`);
   const prevVer=await storage.getVersion(actorId,id,mod.previousVersion);
   if(!prevVer?.manifest)throw extError('VERSION_NOT_FOUND',`Previous version ${mod.previousVersion} missing`);
   const nextActive=mod.previousVersion;
   const nextPrev=mod.activeVersion;
   const now=new Date().toISOString();
   const prevApproved=(mod.approvedPermissions||[]).filter(p=>prevVer.manifest.permissions.includes(p));
   const nextModule={
    ...mod,
    name:prevVer.manifest.name,
    description:prevVer.manifest.description,
    author:prevVer.manifest.author,
    icon:prevVer.manifest.icon,
    activeVersion:nextActive,
    previousVersion:nextPrev,
    capabilities:{
     sidebar:Boolean(prevVer.manifest.capabilities.sidebar),
     cli:(prevVer.manifest.capabilities.cli||[]).map(c=>c.action),
     services:(prevVer.manifest.capabilities.services||[]).map(s=>s.name),
    },
    sidebar:prevVer.manifest.capabilities.sidebar||null,
    dependencies:prevVer.manifest.dependencies,
    requestedPermissions:prevVer.manifest.permissions,
    approvedPermissions:prevApproved,
    pendingPermissions:[],
    packageHash:prevVer.packageHash,
    totalBytes:prevVer.totalBytes,
    fileCount:prevVer.fileCount,
    updatedAt:now,
   };
   if(activeFrame?.moduleId===id)unmountUiFrame();
   await storage.commitVersion(actorId,nextModule,nextActive,nextPrev);
   await refreshCacheAndCapabilities();
   broadcast('rollback',id);
   logEvent('EXT_ROLLBACK','SUCCESS',id,null,`Rolled back ${id} to ${nextActive}`);
   return nextModule;
  });
 }

 async function uninstallModule(id,{deleteData=false}={}){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   if(activeFrame?.moduleId===id)unmountUiFrame();
   for(const sess of [...headlessSessions]){
    if(sess.moduleId===id)sess.abort();
   }
   unregisterCapabilities(id);
   await storage.deleteModule(actorId,id,{deleteData:Boolean(deleteData)});
   await refreshCacheAndCapabilities();
   broadcast('uninstall',id);
   logEvent('EXT_UNINSTALLED','SUCCESS',id,null,`Uninstalled ${id}`,{delete_data:Boolean(deleteData)});
   return {id,uninstalled:true,dataDeleted:Boolean(deleteData)};
  });
 }

 function unmountUiFrame(){
  if(!activeFrame)return;
  const f=activeFrame;
  activeFrame=null;
  f.cleanup();
 }

 async function mountUiFrame(container,moduleId){
  unmountUiFrame();
  const mod=modulesCache.find(m=>m.id===moduleId)||await storage.getModule(actorId,moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('MODULE_DISABLED',`Module ${moduleId} is not enabled`);
  if(!mod.sidebar)throw extError('NO_SIDEBAR_CAPABILITY',`Module ${moduleId} has no sidebar UI`);
  const ver=await storage.getVersion(actorId,moduleId,mod.activeVersion);
  const filesMap=await storage.getVersionFiles(actorId,moduleId,mod.activeVersion);
  if(!ver?.manifest||!filesMap.size)throw extError('MODULE_FILES_MISSING',`Files missing for ${moduleId}@${mod.activeVersion}`);
  const grant=await storage.getGrant(actorId,moduleId);
  const grantedApis=grant?.approvedApis||mod.approvedPermissions||[];

  const session=(typeof crypto!=='undefined'&&crypto.randomUUID)?crypto.randomUUID():`s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const html=bundleExtensionUiHtml({
   manifest:ver.manifest,
   filesMap,
   session,
   paletteVars:getPaletteVars(),
   language:getLanguage(),
   timeoutMs:limits.bridgeTimeoutMs,
  });

  const iframe=document.createElement('iframe');
  iframe.setAttribute('sandbox','allow-scripts');
  iframe.setAttribute('referrerpolicy','no-referrer');
  iframe.title=localized(mod.sidebar.title||mod.name,getLanguage());
  iframe.style.cssText='width:100%;height:100%;border:0;display:block;background:transparent;';
  iframe.src=sandboxUrl;

  const controller=new AbortController();
  let inflight=0;
  let readyMounted=false;

  const onMessage=async e=>{
   if(!activeFrame||activeFrame.session!==session||e.source!==iframe.contentWindow||e.origin!=='null')return;
   const d=e.data;
   if(!d||typeof d!=='object')return;
   if(d.type==='cluster.extension.sandbox.ready'&&!readyMounted&&typeof d.token==='string'){
    readyMounted=true;
    iframe.contentWindow?.postMessage({type:'cluster.extension.sandbox.mount',token:d.token,html},'*');
    return;
   }
   if(d.type!=='cluster.extension.request'||d.session!==session||typeof d.requestId!=='string'||typeof d.api!=='string')return;
   if(byteLength(d.payload)>limits.maxBridgePayloadBytes){
    iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:false,error:{code:'PAYLOAD_TOO_LARGE',message:'Payload exceeds maxBridgePayloadBytes'}},'*');
    return;
   }
   if(inflight>=limits.maxConcurrentBridgeCalls){
    iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:false,error:{code:'TOO_MANY_CONCURRENT_CALLS',message:'Concurrent bridge call limit reached'}},'*');
    return;
   }
   inflight++;
   try{
    const data=await registry.dispatch(d.api,d.payload??{},{
     moduleId:mod.id,
     grantedApis,
     signal:controller.signal,
     taskId:`ext.${mod.id}.${d.requestId}`,
    });
    if(activeFrame?.session===session){
     iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:true,data:data??null},'*');
    }
   }catch(err){
    if(activeFrame?.session===session){
     iframe.contentWindow?.postMessage({
      type:'cluster.extension.response',
      session,
      requestId:d.requestId,
      ok:false,
      error:{code:err?.code||'API_ERROR',message:String(err?.message||err?.code||'API_ERROR').slice(0,256)},
     },'*');
    }
   }finally{
    inflight--;
   }
  };

  window.addEventListener('message',onMessage);
  container.replaceChildren(iframe);

  activeFrame={
   moduleId:mod.id,
   version:mod.activeVersion,
   session,
   iframe,
   container,
   controller,
   cleanup(){
    controller.abort();
    window.removeEventListener('message',onMessage);
    try{iframe.src='about:blank';}catch{}
    iframe.remove();
   },
  };
  logEvent('EXT_UI_MOUNTED','SUCCESS',mod.id,null,`Mounted ${mod.id}@${mod.activeVersion}`,{session});
  return {moduleId:mod.id,session};
 }

 function syncTheme(paletteVars){
  if(!activeFrame?.iframe?.contentWindow)return;
  activeFrame.iframe.contentWindow.postMessage({type:'cluster.extension.theme',session:activeFrame.session,palette:paletteVars},'*');
 }

 function syncLanguage(language){
  if(!activeFrame?.iframe?.contentWindow)return;
  activeFrame.iframe.contentWindow.postMessage({type:'cluster.extension.language',session:activeFrame.session,language},'*');
 }

 async function runHeadless({moduleId,manifest,filesMap,handlerPath,callKind,targetName,args={},payload={},signal,timeoutMs=limits.bridgeTimeoutMs}){
  const mod=await storage.getModule(actorId,moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('MODULE_DISABLED',`Module ${moduleId} is not enabled`);
  const grant=await storage.getGrant(actorId,moduleId);
  const grantedApis=grant?.approvedApis||mod.approvedPermissions||[];

  if(typeof headlessExecutor==='function'){
   const api={
    moduleId,
    version:mod.activeVersion,
    invoke:(apiId,p={})=>registry.dispatch(apiId,p,{moduleId,grantedApis,signal,taskId:`ext.${moduleId}.${callKind}`}),
   };
   return headlessExecutor({moduleId,manifest,filesMap,handlerPath,callKind,targetName,args,payload,api,signal});
  }
  if(typeof document==='undefined')throw extError('HEADLESS_UNAVAILABLE','Sandboxed execution requires browser iframe or injected executor');

  const session=(typeof crypto!=='undefined'&&crypto.randomUUID)?crypto.randomUUID():`h-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const html=bundleHeadlessRunnerHtml({manifest,filesMap,handlerPath,callKind,targetName,args,payload,session,timeoutMs});
  const iframe=document.createElement('iframe');
  iframe.setAttribute('sandbox','allow-scripts');
  iframe.setAttribute('referrerpolicy','no-referrer');
  iframe.hidden=true;
  iframe.style.cssText='position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
  iframe.src=sandboxUrl;

  const controller=new AbortController();
  const onParentAbort=()=>controller.abort(signal?.reason);
  signal?.addEventListener('abort',onParentAbort,{once:true});

  return new Promise((resolve,reject)=>{
   let settled=false;
   let readyMounted=false;
   let timer;
   const finish=(ok,val)=>{
    if(settled)return;
    settled=true;
    clearTimeout(timer);
    controller.abort();
    signal?.removeEventListener('abort',onParentAbort);
    window.removeEventListener('message',onMessage);
    headlessSessions.delete(entry);
    try{iframe.src='about:blank';}catch{}
    iframe.remove();
    if(ok)resolve(val);else reject(val);
   };
   const entry={moduleId,abort:()=>finish(false,extError('CANCELLED','Execution cancelled'))};
   headlessSessions.add(entry);
   timer=setTimeout(()=>finish(false,extError('API_TIMEOUT',`Extension ${callKind} timed out`)),timeoutMs);
   controller.signal.addEventListener('abort',()=>finish(false,extError('CANCELLED','Execution cancelled')),{once:true});

   const onMessage=async e=>{
    if(settled||e.source!==iframe.contentWindow||e.origin!=='null')return;
    const d=e.data;
    if(!d||typeof d!=='object')return;
    if(d.type==='cluster.extension.sandbox.ready'&&!readyMounted&&typeof d.token==='string'){
     readyMounted=true;
     iframe.contentWindow?.postMessage({type:'cluster.extension.sandbox.mount',token:d.token,html},'*');
     return;
    }
    if(d.session!==session)return;
    if(d.type==='cluster.extension.headless.result'){
     if(d.ok)finish(true,d.data);
     else finish(false,extError(d.error?.code||'HANDLER_ERROR',d.error?.message||'Handler failed'));
     return;
    }
    if(d.type==='cluster.extension.request'&&typeof d.requestId==='string'&&typeof d.api==='string'){
     try{
      const data=await registry.dispatch(d.api,d.payload??{},{moduleId,grantedApis,signal:controller.signal,taskId:`ext.${moduleId}.${d.requestId}`});
      iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:true,data:data??null},'*');
     }catch(err){
      iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:false,error:{code:err?.code||'API_ERROR',message:String(err?.message||'API_ERROR').slice(0,256)}},'*');
     }
    }
   };
   window.addEventListener('message',onMessage);
   document.body.append(iframe);
  });
 }

 async function invokeCli(request,ctx={}){
  const modId=request.moduleId;
  const action=request.extAction;
  const mod=modulesCache.find(m=>m.id===modId)||await storage.getModule(actorId,modId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('MODULE_DISABLED',`Module ${modId} is not enabled`);
  const ver=await storage.getVersion(actorId,modId,mod.activeVersion);
  const spec=ver?.manifest?.capabilities?.cli?.find(c=>c.action===action);
  if(!spec)throw extError('UNKNOWN_COMMAND',`CLI action ${action} not found on ${modId}`);
  const filesMap=await storage.getVersionFiles(actorId,modId,mod.activeVersion);
  return runHeadless({
   moduleId:modId,
   manifest:ver.manifest,
   filesMap,
   handlerPath:spec.handler,
   callKind:'cli',
   targetName:action,
   args:request.args||{},
   signal:ctx.signal,
  });
 }

 async function invokeService(serviceName,payload={},ctx={}){
  const entry=services.get(serviceName);
  if(!entry)throw extError('SERVICE_NOT_FOUND',`Service not found: ${serviceName}`);
  const mod=modulesCache.find(m=>m.id===entry.moduleId)||await storage.getModule(actorId,entry.moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('PROVIDER_UNAVAILABLE',`Service owner ${entry.moduleId} is not enabled`);
  const ver=await storage.getVersion(actorId,entry.moduleId,mod.activeVersion);
  const filesMap=await storage.getVersionFiles(actorId,entry.moduleId,mod.activeVersion);
  return runHeadless({
   moduleId:entry.moduleId,
   manifest:ver.manifest,
   filesMap,
   handlerPath:entry.spec.handler,
   callKind:'service',
   targetName:serviceName,
   payload,
   signal:ctx.signal,
   timeoutMs:entry.spec.timeoutMs,
  });
 }

 async function exportBackup({moduleIds=null}={}){
  const allModules=await storage.listModules(actorId);
  const selected=Array.isArray(moduleIds)&&moduleIds.length
   ?allModules.filter(m=>moduleIds.includes(m.id))
   :allModules;
  const apiPolicies=await storage.listApiPolicies(actorId);
  const backupModules=[];
  for(const mod of selected){
   const versions=await storage.listVersions(actorId,mod.id);
   const versionEntries=[];
   for(const v of versions){
    if(v.status==='STAGING')continue;
    const filesMap=await storage.getVersionFiles(actorId,mod.id,v.version);
    const files=[...filesMap.values()].map(f=>({
     path:f.path,
     mime:f.mime,
     size:f.size,
     sha256:f.sha256,
     data:bytesToBase64(f.bytes),
    }));
    versionEntries.push({...v,files});
   }
   const grant=await storage.getGrant(actorId,mod.id);
   const data=await storage.listModuleData(actorId,mod.id);
   backupModules.push({module:mod,versions:versionEntries,grant,data});
  }
  const payload={
   format:limits.backupFormat,
   schema_version:1,
   exported_at:new Date().toISOString(),
   api_policies:apiPolicies,
   modules:backupModules,
  };
  const bytes=encoder.encode(JSON.stringify(payload));
  // Reuse Cluster's existing ZIP32 writer (buildNativeFilesZip).
  const zipBlob=await buildNativeFilesZip(
   [{name:'extension-backup.json',size:bytes.byteLength}],
   async()=>[bytes],
  );
  logEvent('EXT_BACKUP_EXPORTED','SUCCESS',null,null,'Exported extension backup',{modules:backupModules.length});
  return {blob:zipBlob,moduleCount:backupModules.length};
 }

 async function restoreBackup(input,{overwrite=true}={}){
  return withLock(async()=>{
   const rawBytes=input instanceof Uint8Array?input:input instanceof ArrayBuffer?new Uint8Array(input):new Uint8Array(await input.arrayBuffer());
   // Parse ZIP32 with an inline single-file reader allowing extension-backup.json without requiring manifest.json.
   const view=new DataView(rawBytes.buffer,rawBytes.byteOffset,rawBytes.byteLength);
   let eocd=-1;
   for(let i=rawBytes.byteLength-22;i>=Math.max(0,rawBytes.byteLength-65557);i--){
    if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}
   }
   if(eocd<0)throw extError('INVALID_BACKUP','Backup is not a valid ZIP archive');
   const cdOffset=view.getUint32(eocd+16,true);
   if(cdOffset+46>rawBytes.byteLength||view.getUint32(cdOffset,true)!==0x02014b50){
    throw extError('INVALID_BACKUP','Backup central directory invalid');
   }
   const method=view.getUint16(cdOffset+10,true);
   const compSize=view.getUint32(cdOffset+20,true);
   const uncompSize=view.getUint32(cdOffset+24,true);
   const localOffset=view.getUint32(cdOffset+42,true);
   if(method!==0||compSize!==uncompSize)throw extError('INVALID_BACKUP','Unsupported backup compression');
   const lNameLen=view.getUint16(localOffset+26,true);
   const lExtraLen=view.getUint16(localOffset+28,true);
   const start=localOffset+30+lNameLen+lExtraLen;
   const jsonBytes=rawBytes.subarray(start,start+uncompSize);
   let backup;
   try{backup=JSON.parse(decoder.decode(jsonBytes));}catch{throw extError('INVALID_BACKUP','Backup JSON corrupt');}
   if(backup?.format!==limits.backupFormat||!Array.isArray(backup.modules)){
    throw extError('INVALID_BACKUP','Unrecognized backup format');
   }

   let restored=0;
   for(const item of backup.modules){
    const mod=item?.module;
    if(!mod?.id||!Array.isArray(item.versions))continue;
    const existing=await storage.getModule(actorId,mod.id);
    if(existing&&!overwrite)continue;
    for(const v of item.versions){
     const fileEntries=(v.files||[]).map(f=>({
      path:f.path,
      mime:f.mime||mimeForPath(f.path),
      size:f.size,
      sha256:f.sha256,
      bytes:base64ToBytes(f.data),
     }));
     await storage.stageVersion(actorId,{
      id:mod.id,
      version:v.version,
      manifest:v.manifest,
      packageHash:v.packageHash,
      totalBytes:v.totalBytes,
      fileCount:fileEntries.length,
      installedAt:v.installedAt||new Date().toISOString(),
      sourceType:'backup',
     },fileEntries);
    }
    if(item.versions.some(v=>v.version===mod.activeVersion)){
     await storage.commitVersion(actorId,{...mod,updatedAt:new Date().toISOString()},mod.activeVersion,mod.previousVersion||null);
    }
    if(item.grant){
     await storage.putGrant(actorId,mod.id,item.grant);
    }
    if(Array.isArray(item.data)){
     for(const row of item.data){
      if(typeof row?.key==='string')await storage.setModuleData(actorId,mod.id,row.key,row.value,row.size||byteLength(row.value));
     }
    }
    restored++;
   }
   if(Array.isArray(backup.api_policies)){
    for(const p of backup.api_policies){
     if(p?.apiId&&p?.policy)await storage.setApiPolicy(actorId,p.apiId,p);
    }
   }
   await registry.loadPolicies();
   await refreshCacheAndCapabilities();
   broadcast('restore',null);
   logEvent('EXT_BACKUP_RESTORED','SUCCESS',null,null,'Restored extension backup',{restored});
   return {restored};
  });
 }

 function subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}

 function dispose(){
  if(disposed)return;
  disposed=true;
  unmountUiFrame();
  for(const sess of [...headlessSessions])sess.abort();
  headlessSessions.clear();
  for(const cmd of getExtensionCommands())unregisterExtensionCommands(cmd.moduleId);
  services.clear();
  listeners.clear();
  try{channel?.close();}catch{}
 }

 return Object.freeze({
  registry,
  init,
  getModules,
  getSidebarEntries,
  getModuleDetails,
  installFromZip,
  installFromFolder,
  installFromFiles,
  enableModule,
  disableModule,
  pauseModule,
  resumeModule,
  approvePermissions,
  rollbackModule,
  uninstallModule,
  mountUiFrame,
  unmountUiFrame,
  syncTheme,
  syncLanguage,
  invokeCli,
  invokeService,
  listServices:()=>[...services.entries()].map(([service,e])=>({service,moduleId:e.moduleId,spec:e.spec})),
  exportBackup,
  restoreBackup,
  syncFromRemoteTab,
  subscribe,
  dispose,
 });
}
