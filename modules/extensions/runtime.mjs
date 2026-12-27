import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {normalizePolicy,encodeHex,decodeHex} from '../permission-registry/index.mjs';
import {validateExtensionCommands,registerExtensionCommands,unregisterExtensionCommands,getExtensionCommands,UI_COMMANDS} from '../command-core/registry.mjs';
import {buildNativeFilesZip} from '../chat/history-zip.mjs';
import {extError,createApiRegistry,registerCoreExtensionApis,registerChatAiExtensionApis} from './api-registry.mjs';
import {parseZipArchive,parseBackupZipArchive,readFolderEntries,normalizePackageFiles,mimeForPath,sha256Hex} from './zip-reader.mjs';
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

function strictBase64ToBytes(b64){
 if(typeof b64!=='string'||b64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)){
  throw extError('BACKUP_INTEGRITY_MISMATCH','Invalid base64 file payload in backup');
 }
 try{
  const binary=atob(b64);
  const out=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)out[i]=binary.charCodeAt(i);
  return out;
 }catch{
  throw extError('BACKUP_INTEGRITY_MISMATCH','Corrupt base64 file payload in backup');
 }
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

const makeSessionId=prefix=>
 (typeof crypto!=='undefined'&&crypto.randomUUID)?crypto.randomUUID():`${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Extension System V1 Manager (PRD-23..38, PRD-44..48; Hardening PRD-01..30).
 * Owns transactional install/update/rollback, capability registration,
 * sandboxed iframe mounting, headless execution, backup/restore, and multi-tab sync.
 */
export function createExtensionManager({
 actorId,
 storage,
 apiRegistry=null,
 commandCoreHooks=null,
 chatAiServices=null,
 audit=null,
 authorize=null,
 locks=globalThis.navigator?.locks??null,
 broadcastChannelFactory=null,
 headlessExecutor=null,
 sandboxUrl='/assets/extensions/sandbox-frame.html',
 getPaletteVars=()=>({}),
 getStyle=()=> 'none',
 getLanguage=()=>0,
 limits=EXTENSION_POLICY,
}){
 if(!actorId||!storage)throw extError('INVALID_MANAGER_CONTEXT','actorId and storage are required');

 const registry=apiRegistry||createApiRegistry({storage,actorId,audit,authorize});
 const services=new Map(); // serviceName -> { moduleId, spec }
 const listeners=new Set();
 const tabId=makeSessionId('tab');
 let modulesCache=[];
 let initialized=false;
 let activeFrame=null; // { moduleId, version, session, iframe, container, cleanup, controller }
 const activeSessions=new Map(); // sessionId -> sessionObj
 let globalInflight=0;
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
    category:status==='DENIED'||eventType==='EXT_SESSION_REVOKED'?'SECURITY':'EC',
    severity:status==='ERROR'?'ERROR':(status==='DENIED'||status==='WARN')?'WARN':'INFO',
    event_type:eventType,
    status,
    ...(errorCode?{error_code:errorCode}:{}),
    message,
    attributes:{
     source:'modules/extensions/runtime.mjs',
     actor_id:actorId,
     ...(moduleId?{module_id:moduleId}:{}),
     ...(errorCode?{error_code:errorCode}:{}),
     ...extra,
    },
   });
  }catch{}
 };

 function revokeModuleSessions(moduleId,reasonCode='SESSION_REVOKED'){
  if(activeFrame?.moduleId===moduleId)unmountUiFrame(reasonCode);
  for(const [sid,sess] of [...activeSessions]){
   if(sess.moduleId===moduleId){
    sess.abort(reasonCode);
    activeSessions.delete(sid);
   }
  }
 }

 async function authorizeModuleCall({apiId,moduleId,ctx={}}){
  if(ctx.sessionId){
   const sess=activeSessions.get(ctx.sessionId);
   if(!sess||sess.aborted||sess.controller.signal.aborted){
    throw extError('SESSION_REVOKED',`Session revoked for ${moduleId}`);
   }
  }
  if(ctx.signal?.aborted)throw extError('CANCELLED','Request aborted');
  const mod=await storage.getModule(actorId,moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED'){
   throw extError('MODULE_DISABLED',`Module ${moduleId} is not enabled`);
  }
  if(ctx.version&&mod.activeVersion!==ctx.version){
   throw extError('MODULE_VERSION_CHANGED',`Module ${moduleId} active version changed`);
  }
  const grant=await storage.getGrant(actorId,moduleId);
  const liveRev=grant?.permissionRevision??mod.permissionRevision??1;
  if(ctx.permissionRevision!==undefined&&liveRev!==ctx.permissionRevision){
   throw extError('PERMISSION_REVISION_MISMATCH',`Permission revision mismatch for ${moduleId}`);
  }
  const approvedApis=grant?.approvedApis||mod.approvedPermissions||[];
  if(!approvedApis.includes(apiId)){
   throw extError('MODULE_PERMISSION_NOT_GRANTED',`Module ${moduleId} is not granted ${apiId}`);
  }
  return {version:mod.activeVersion,permissionRevision:liveRev,moduleInstallation:mod.installedAt};
 }

 if(typeof registry.setAuthorizer==='function'){
  registry.setAuthorizer(authorizeModuleCall);
 }

 async function handleBridgeCall(sessionObj,{requestId='call',api,payload={},operationId}={}){
  if(!sessionObj||sessionObj.aborted||sessionObj.controller.signal.aborted){
   throw extError('SESSION_REVOKED',`Session revoked for ${sessionObj?.moduleId||'unknown'}`);
  }
  if(typeof api!=='string'||!api.trim()){
   throw extError('INVALID_REQUEST','API id must be a non-empty string');
  }
  if(byteLength(payload)>limits.maxBridgePayloadBytes){
   throw extError('PAYLOAD_TOO_LARGE','Payload exceeds maxBridgePayloadBytes');
  }
  if(sessionObj.inflight>=limits.maxConcurrentBridgeCalls||globalInflight>=limits.maxConcurrentBridgeCalls){
   throw extError('TOO_MANY_CONCURRENT_CALLS','Concurrent bridge call limit reached');
  }
  sessionObj.inflight++;
  globalInflight++;
  try{
   return await registry.dispatch(api,payload??{},{
    actorId,
    moduleId:sessionObj.moduleId,
    version:sessionObj.version,
    sessionId:sessionObj.sessionId,
    permissionRevision:sessionObj.permissionRevision,
    ...(typeof operationId==='string'&&operationId.trim()?{operationId:operationId.trim()}:{}),
    signal:sessionObj.controller.signal,
    taskId:`ext.${sessionObj.moduleId}.${requestId}`,
   });
  }finally{
   sessionObj.inflight--;
   globalInflight--;
  }
 }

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
    if(ctx.signal?.aborted)throw extError('CANCELLED','Request aborted');
    const size=byteLength(value);
    if(!Number.isFinite(size)||size>limits.maxModuleDataBytes)throw extError('STORAGE_QUOTA_EXCEEDED','Value exceeds maxModuleDataBytes');
    const existing=await storage.listModuleData(actorId,ctx.moduleId);
    const otherBytes=existing.filter(r=>r.key!==key).reduce((sum,r)=>sum+(r.size||0),0);
    if(otherBytes+size>limits.maxModuleDataBytes)throw extError('STORAGE_QUOTA_EXCEEDED','Module storage exceeds maxModuleDataBytes');
    if(ctx.signal?.aborted)throw extError('CANCELLED','Request aborted');
    await storage.setModuleData(actorId,ctx.moduleId,key,value,size);
    return {key,saved:true,size};
   },
   storageDelete:async({key},ctx)=>{
    if(!ctx.moduleId)throw extError('PERMISSION_DENIED','Module context required');
    if(ctx.signal?.aborted)throw extError('CANCELLED','Request aborted');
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
    commands:[...UI_COMMANDS,...getExtensionCommands()].map(c=>({id:c.id,action:c.action,engine:c.engine,...(c.engine==='Extension'?{displayPath:c.displayPath,runtime:'BROWSER_HOST_REQUIRED',mcpSupported:false,requiresConsent:c.requiresConsent}:{} )})),
   }),
   viewer:async(api,payload,ctx)=>{
    if(!ctx.moduleId||typeof commandCoreHooks?.viewer!=='function')throw extError('PROVIDER_UNAVAILABLE','Viewer host unavailable');
    return commandCoreHooks.viewer(api,payload,{
     actorId,moduleId:ctx.moduleId,sessionId:ctx.sessionId,signal:ctx.signal,
     verify:ctx.revalidateAccess,fullPermission:ctx.fullPermission===true,
    });
   },
   mountList:async(payload,ctx)=>{
    if(typeof commandCoreHooks?.listMounts!=='function')throw extError('PROVIDER_UNAVAILABLE','Mount adapter unavailable');
    return commandCoreHooks.listMounts(payload,{actorId,moduleId:ctx.moduleId,signal:ctx.signal});
   },
   wpsExecute:async({command},ctx)=>{
    if(typeof commandCoreHooks?.executeWps!=='function')throw extError('PROVIDER_UNAVAILABLE','WPS executor unavailable');
    return commandCoreHooks.executeWps(command,{
     signal:ctx.signal,actorId,moduleId:ctx.moduleId,operationId:ctx.operationId,permissionRevision:ctx.permissionRevision,
    });
   },
  };
 }

 // Only register core APIs once when manager owns or initializes the registry.
 if(!registry.getApi('extension.self.info')){
  registerCoreExtensionApis(registry,buildAdapters());
 }
 if(chatAiServices&&!registry.getApi('ai.task.submit')){
  registerChatAiExtensionApis(registry,chatAiServices);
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

 function findEnabledDependents(targetId,currentModules,candidateVersion=null){
  const out=[];
  for(const m of currentModules){
   if(!m||m.id===targetId||!m.enabled||m.state!=='ENABLED')continue;
   const range=m.dependencies?.[targetId];
   if(!range)continue;
   if(candidateVersion===null){
    out.push({id:m.id,range,reason:'DEPENDENCY_DISABLED'});
   }else if(!satisfiesRange(candidateVersion,range)){
    out.push({id:m.id,range,reason:'DEPENDENCY_VERSION_MISMATCH'});
   }
  }
  return out;
 }

 function validateCapabilitiesReadOnly(moduleId,manifest){
  const cli=manifest?.capabilities?.cli||[];
  if(cli.length){
   validateExtensionCommands(moduleId,cli.map(item=>({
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
   const owner=services.get(spec.name);
   if(owner&&owner.moduleId!==moduleId){
    throw extError('SERVICE_CONFLICT',`Service ${spec.name} is already owned by ${owner.moduleId}`);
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
  validateCapabilitiesReadOnly(moduleRecord.id,manifest);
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
   services.set(spec.name,{moduleId:moduleRecord.id,spec});
  }
 }

 async function refreshCacheAndCapabilities(){
  modulesCache=await storage.listModules(actorId);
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
  for(const [sid,sess] of [...activeSessions]){
   const mod=await storage.getModule(actorId,sess.moduleId);
   if(!mod||!mod.enabled||mod.state!=='ENABLED'||mod.activeVersion!==sess.version){
    revokeModuleSessions(sess.moduleId,'REMOTE_STATE_CHANGE');
    continue;
   }
   const grant=await storage.getGrant(actorId,sess.moduleId);
   const liveRev=grant?.permissionRevision??mod.permissionRevision??1;
   if(liveRev!==sess.permissionRevision){
    sess.abort('PERMISSION_REVISION_MISMATCH');
    activeSessions.delete(sid);
    if(activeFrame?.session===sid)unmountUiFrame('PERMISSION_REVISION_MISMATCH');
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
   permissionRevision:grant?.permissionRevision??mod.permissionRevision??1,
   dataBytes:dataRows.reduce((s,r)=>s+(r.size||0),0),
   dataKeys:dataRows.length,
  };
 }

 async function installNormalizedPackage(pkg,{sourceType='zip',enable=true,approveInitialPermissions=false,approveAddedPermissions=false,expectedActiveVersion}={}){
  return withLock(async()=>{
   const manifest=validateExtensionManifest(pkg.manifestText,pkg.files,limits);
   const freshModules=await storage.listModules(actorId);
   const existing=await storage.getModule(actorId,manifest.id);
   if(expectedActiveVersion!==undefined&&((existing?.activeVersion??null)!==expectedActiveVersion)){
    throw extError('VERSION_CAS_CONFLICT',`Expected active version ${expectedActiveVersion} for ${manifest.id}, found ${existing?.activeVersion??null}`);
   }
   if(!existing&&freshModules.length>=limits.maxModulesPerActor){
    throw extError('MAX_MODULES_REACHED',`Maximum ${limits.maxModulesPerActor} modules reached`);
   }
   validateDependencies(manifest,freshModules,manifest.id);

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
   const permissionRevision=existing?((existingGrant?.permissionRevision??existing.permissionRevision??1)+1):1;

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
    permissionRevision,
    packageHash:pkg.packageHash,
    totalBytes:pkg.totalBytes,
    fileCount:pkg.fileCount,
    sourceType,
    updatedAt:now,
    installedAt:existing?.installedAt||now,
   };

   // Read-only validation before staging/committing so live CLI/services stay untouched on failure.
   if(targetEnabled){
    validateCapabilitiesReadOnly(manifest.id,manifest);
   }

   await storage.stageVersion(actorId,versionRecord,[...pkg.files.values()]);
   const casExpected=expectedActiveVersion!==undefined?expectedActiveVersion:(existing?.activeVersion??null);
   try{
    await storage.commitVersion(actorId,moduleRecord,manifest.version,prevVersion,{
     expectedActiveVersion:casExpected,
     allowedStatuses:['STAGING'],
    });
   }catch(err){
    await storage.abortStaging(actorId,manifest.id,manifest.version).catch(()=>{});
    logEvent('EXT_TX_ABORT','ERROR',manifest.id,err.code||'TX_ABORT',`Aborted staging for ${manifest.id}@${manifest.version}`,{
     version:manifest.version,
     reason_code:err.code||'TX_ABORT',
    });
    logEvent('EXT_INSTALL_FAILED','ERROR',manifest.id,err.code||'INSTALL_FAILED',`Failed to install ${manifest.id}@${manifest.version}`);
    throw err;
   }

   if(existing)revokeModuleSessions(manifest.id,'MODULE_UPDATED');
   await refreshCacheAndCapabilities();
   broadcast(existing?'update':'install',manifest.id);
   logEvent(existing?'EXT_UPDATED':'EXT_INSTALLED','SUCCESS',manifest.id,null,`${existing?'Updated':'Installed'} ${manifest.id}@${manifest.version}`,{
    version:manifest.version,
    source_type:sourceType,
    pending_permissions:pendingPermissions.length,
    permission_revision:permissionRevision,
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
  const pkg=await normalizePackageFiles(rawEntries,limits);
  return installNormalizedPackage(pkg,{...options,sourceType:options.sourceType||'files'});
 }

 async function disableDependentsCascade(rootId,freshModules,targetState='DISABLED'){
  const visited=new Set([rootId]);
  const queue=[rootId];
  const ordered=[];
  while(queue.length){
   const cur=queue.shift();
   const deps=findEnabledDependents(cur,freshModules,null);
   for(const d of deps){
    if(visited.has(d.id))continue;
    visited.add(d.id);
    queue.push(d.id);
    ordered.push(d.id);
   }
  }
  for(const depId of ordered.reverse()){
   const depMod=freshModules.find(m=>m.id===depId);
   if(!depMod)continue;
   revokeModuleSessions(depId,'DEPENDENCY_DISABLED');
   unregisterCapabilities(depId);
   await storage.putModule(actorId,{...depMod,enabled:false,state:targetState,updatedAt:new Date().toISOString()});
   logEvent(`EXT_${targetState}`,'SUCCESS',depId,null,`Cascade ${targetState} ${depId} due to ${rootId}`,{reason_code:'CASCADE_DEPENDENT'});
  }
 }

 async function setModuleState(id,targetState,enabled,options={}){
  return withLock(async()=>{
   const freshModules=await storage.listModules(actorId);
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const ver=await storage.getVersion(actorId,id,mod.activeVersion);
   if(!ver?.manifest)throw extError('VERSION_NOT_FOUND',`Version missing for ${id}@${mod.activeVersion}`);
   if(enabled){
    validateDependencies(ver.manifest,freshModules,id);
    validateCapabilitiesReadOnly(id,ver.manifest);
   }else{
    const dependents=findEnabledDependents(id,freshModules,null);
    if(dependents.length){
     if(!options.cascade){
      throw extError('DEPENDENT_MODULE_ACTIVE',`Enabled modules depend on ${id}: ${dependents.map(d=>d.id).join(', ')}`,{dependents});
     }
     await disableDependentsCascade(id,freshModules,targetState);
    }
    revokeModuleSessions(id,targetState==='PAUSED'?'MODULE_PAUSED':'MODULE_DISABLED');
    unregisterCapabilities(id);
   }
   const updated={...mod,enabled,state:targetState,updatedAt:new Date().toISOString()};
   await storage.putModule(actorId,updated);
   await refreshCacheAndCapabilities();
   broadcast('state:'+targetState,id);
   logEvent(`EXT_${targetState}`,'SUCCESS',id,null,`Module ${id} -> ${targetState}`);
   return updated;
  });
 }

 const enableModule=(id,opts)=>setModuleState(id,'ENABLED',true,opts);
 const disableModule=(id,opts)=>setModuleState(id,'DISABLED',false,opts);
 const pauseModule=(id,opts)=>setModuleState(id,'PAUSED',false,opts);
 const resumeModule=(id,opts)=>setModuleState(id,'ENABLED',true,opts);

 async function approvePermissions(id,apis=null){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const existingGrant=await storage.getGrant(actorId,id);
   const baseApproved=existingGrant?.approvedApis||mod.approvedPermissions||[];
   const basePending=mod.pendingPermissions||[];
   const toApprove=Array.isArray(apis)?basePending.filter(p=>apis.includes(p)):[...basePending];
   const approvedPermissions=[...new Set([...baseApproved,...toApprove])];
   const pendingPermissions=basePending.filter(p=>!toApprove.includes(p));
   const permissionRevision=(existingGrant?.permissionRevision??mod.permissionRevision??1)+1;
   const now=new Date().toISOString();
   const updated={...mod,approvedPermissions,pendingPermissions,permissionRevision,updatedAt:now};
   await storage.putModuleAndGrant(actorId,updated,{
    approvedApis:approvedPermissions,
    version:mod.activeVersion,
    permissionRevision,
    updatedAt:now,
   });
   await refreshCacheAndCapabilities();
   broadcast('permissions',id);
   logEvent('EXT_PERMISSIONS_APPROVED','SUCCESS',id,null,`Approved permissions for ${id}`,{
    approved:toApprove.length,
    permission_revision:permissionRevision,
   });
   return updated;
  });
 }

 async function revokePermissions(id,apis=null){
  return withLock(async()=>{
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const existingGrant=await storage.getGrant(actorId,id);
   const baseApproved=existingGrant?.approvedApis||mod.approvedPermissions||[];
   const toRevoke=Array.isArray(apis)?baseApproved.filter(p=>apis.includes(p)):[...baseApproved];
   const approvedPermissions=baseApproved.filter(p=>!toRevoke.includes(p));
   const requested=mod.requestedPermissions||[];
   const pendingPermissions=[...new Set([...(mod.pendingPermissions||[]),...toRevoke.filter(p=>requested.includes(p))])];
   const permissionRevision=(existingGrant?.permissionRevision??mod.permissionRevision??1)+1;
   const now=new Date().toISOString();
   const updated={...mod,approvedPermissions,pendingPermissions,permissionRevision,updatedAt:now};
   await storage.putModuleAndGrant(actorId,updated,{
    approvedApis:approvedPermissions,
    version:mod.activeVersion,
    permissionRevision,
    updatedAt:now,
   });
   revokeModuleSessions(id,'PERMISSION_REVOKED');
   await refreshCacheAndCapabilities();
   broadcast('permissions',id);
   logEvent('EXT_PERMISSIONS_REVOKED','SUCCESS',id,null,`Revoked permissions for ${id}`,{
    revoked:toRevoke.length,
    permission_revision:permissionRevision,
   });
   return updated;
  });
 }

 async function rollbackModule(id){
  return withLock(async()=>{
   const freshModules=await storage.listModules(actorId);
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   if(!mod.previousVersion)throw extError('NO_PREVIOUS_VERSION',`Module ${id} has no previous version`);
   const prevVer=await storage.getVersion(actorId,id,mod.previousVersion);
   if(!prevVer?.manifest)throw extError('VERSION_NOT_FOUND',`Previous version ${mod.previousVersion} missing`);
   const nextActive=mod.previousVersion;
   const nextPrev=mod.activeVersion;
   if(mod.enabled){
    validateDependencies(prevVer.manifest,freshModules,id);
    const broken=findEnabledDependents(id,freshModules,nextActive);
    if(broken.length){
     throw extError('REVERSE_DEPENDENCY_CONFLICT',`Rolling back ${id} to ${nextActive} breaks dependents: ${broken.map(d=>d.id).join(', ')}`,{dependents:broken});
    }
    validateCapabilitiesReadOnly(id,prevVer.manifest);
   }
   const existingGrant=await storage.getGrant(actorId,id);
   const baseApproved=existingGrant?.approvedApis||mod.approvedPermissions||[];
   const prevApproved=baseApproved.filter(p=>prevVer.manifest.permissions.includes(p));
   const pendingPermissions=prevVer.manifest.permissions.filter(p=>!prevApproved.includes(p));
   const permissionRevision=(existingGrant?.permissionRevision??mod.permissionRevision??1)+1;
   const now=new Date().toISOString();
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
    pendingPermissions,
    permissionRevision,
    packageHash:prevVer.packageHash,
    totalBytes:prevVer.totalBytes,
    fileCount:prevVer.fileCount,
    updatedAt:now,
   };
   await storage.commitVersion(actorId,nextModule,nextActive,nextPrev,{
    expectedActiveVersion:mod.activeVersion,
    allowedStatuses:['PREVIOUS'],
   });
   revokeModuleSessions(id,'ROLLBACK');
   await refreshCacheAndCapabilities();
   broadcast('rollback',id);
   logEvent('EXT_ROLLBACK','SUCCESS',id,null,`Rolled back ${id} to ${nextActive}`,{
    version:nextActive,
    pending_permissions:pendingPermissions.length,
    permission_revision:permissionRevision,
   });
   return nextModule;
  });
 }

 async function uninstallModule(id,{deleteData=false,cascade=false}={}){
  return withLock(async()=>{
   const freshModules=await storage.listModules(actorId);
   const mod=await storage.getModule(actorId,id);
   if(!mod)throw extError('MODULE_NOT_FOUND',`Module not found: ${id}`);
   const dependents=findEnabledDependents(id,freshModules,null);
   if(dependents.length){
    if(!cascade){
     throw extError('DEPENDENT_MODULE_ACTIVE',`Enabled modules depend on ${id}: ${dependents.map(d=>d.id).join(', ')}`,{dependents});
    }
    await disableDependentsCascade(id,freshModules,'DISABLED');
   }
   revokeModuleSessions(id,'UNINSTALL');
   unregisterCapabilities(id);
   await storage.deleteModule(actorId,id,{deleteData:Boolean(deleteData)});
   await refreshCacheAndCapabilities();
   broadcast('uninstall',id);
   logEvent('EXT_UNINSTALLED','SUCCESS',id,null,`Uninstalled ${id}`,{delete_data:Boolean(deleteData)});
   return {id,uninstalled:true,dataDeleted:Boolean(deleteData)};
  });
 }

 function unmountUiFrame(reasonCode='UNMOUNT'){
  if(!activeFrame)return;
  const f=activeFrame;
  activeFrame=null;
  activeSessions.delete(f.session);
  f.cleanup(reasonCode);
 }

 async function mountUiFrame(container,moduleId){
  unmountUiFrame('REMOUNT');
  const mod=await storage.getModule(actorId,moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('MODULE_DISABLED',`Module ${moduleId} is not enabled`);
  if(!mod.sidebar)throw extError('NO_SIDEBAR_CAPABILITY',`Module ${moduleId} has no sidebar UI`);
  const ver=await storage.getVersion(actorId,moduleId,mod.activeVersion);
  const filesMap=await storage.getVersionFiles(actorId,moduleId,mod.activeVersion);
  if(!ver?.manifest||!filesMap.size)throw extError('MODULE_FILES_MISSING',`Files missing for ${moduleId}@${mod.activeVersion}`);
  const grant=await storage.getGrant(actorId,moduleId);
  const permissionRevision=grant?.permissionRevision??mod.permissionRevision??1;

  const session=makeSessionId('s');
  const html=bundleExtensionUiHtml({
   manifest:ver.manifest,
   filesMap,
   session,
   paletteVars:getPaletteVars(),
   style:getStyle(),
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
  let readyMounted=false;
  const sessionObj={
   sessionId:session,
   moduleId:mod.id,
   version:mod.activeVersion,
   permissionRevision,
   kind:'ui',
   controller,
   inflight:0,
   aborted:false,
   abort(reasonCode='SESSION_REVOKED'){
    if(this.aborted)return;
    this.aborted=true;
    controller.abort();
    if(activeFrame?.session===session)unmountUiFrame(reasonCode);
    else logEvent('EXT_SESSION_REVOKED','WARN',mod.id,reasonCode,`Session revoked for ${mod.id}`,{session_id:session,version:mod.activeVersion,permission_revision:permissionRevision,reason_code:reasonCode});
   },
  };
  activeSessions.set(session,sessionObj);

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
   try{
    const data=await handleBridgeCall(sessionObj,{
     requestId:d.requestId,
     api:d.api,
     payload:d.payload??{},
     operationId:d.operationId,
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
      error:{
       code:err?.code||'API_ERROR',
       message:String(err?.message||err?.code||'API_ERROR').slice(0,256),
       ...(err?.outcome!==undefined?{outcome:err.outcome}:{}),
       ...(err?.operationId!==undefined?{operationId:err.operationId}:{}),
      },
     },'*');
    }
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
   cleanup(reasonCode='UNMOUNT'){
    sessionObj.aborted=true;
    controller.abort();
    window.removeEventListener('message',onMessage);
    try{iframe.src='about:blank';}catch{}
    iframe.remove();
    if(reasonCode&&reasonCode!=='UNMOUNT'&&reasonCode!=='REMOUNT'){
     logEvent('EXT_SESSION_REVOKED','WARN',mod.id,reasonCode,`UI session revoked for ${mod.id}`,{session_id:session,version:mod.activeVersion,permission_revision:permissionRevision,reason_code:reasonCode});
    }
   },
  };
  logEvent('EXT_UI_MOUNTED','SUCCESS',mod.id,null,`Mounted ${mod.id}@${mod.activeVersion}`,{session_id:session,version:mod.activeVersion,permission_revision:permissionRevision});
  return {moduleId:mod.id,session};
 }

 function syncTheme(paletteVars,style=getStyle()){
  if(!activeFrame?.iframe?.contentWindow)return;
  activeFrame.iframe.contentWindow.postMessage({type:'cluster.extension.theme',session:activeFrame.session,palette:paletteVars,style},'*');
 }

 function syncLanguage(language){
  if(!activeFrame?.iframe?.contentWindow)return;
  activeFrame.iframe.contentWindow.postMessage({type:'cluster.extension.language',session:activeFrame.session,language},'*');
 }

 async function runHeadless({moduleId,manifest,filesMap,handlerPath,callKind,targetName,args={},payload={},signal,timeoutMs=limits.bridgeTimeoutMs}){
  const mod=await storage.getModule(actorId,moduleId);
  if(!mod||!mod.enabled||mod.state!=='ENABLED')throw extError('MODULE_DISABLED',`Module ${moduleId} is not enabled`);
  const grant=await storage.getGrant(actorId,moduleId);
  const permissionRevision=grant?.permissionRevision??mod.permissionRevision??1;
  const session=makeSessionId('h');
  const controller=new AbortController();
  const onParentAbort=()=>controller.abort(signal?.reason);
  signal?.addEventListener('abort',onParentAbort,{once:true});

  if(typeof headlessExecutor==='function'){
   let callSeq=0;
   const sessionObj={
    sessionId:session,
    moduleId,
    version:mod.activeVersion,
    permissionRevision,
    kind:callKind,
    controller,
    inflight:0,
    aborted:false,
    abort(reasonCode='SESSION_REVOKED'){
     if(this.aborted)return;
     this.aborted=true;
     controller.abort();
     logEvent('EXT_SESSION_REVOKED','WARN',moduleId,reasonCode,`Headless session revoked for ${moduleId}`,{session_id:session,version:mod.activeVersion,permission_revision:permissionRevision,reason_code:reasonCode});
    },
   };
   activeSessions.set(session,sessionObj);
   const api={
    moduleId,
    version:mod.activeVersion,
    invoke:(apiId,p={},opts={})=>handleBridgeCall(sessionObj,{
     requestId:`${callKind}-${++callSeq}`,
     api:apiId,
     payload:p,
     operationId:opts?.operationId,
    }),
   };
   try{
    return await headlessExecutor({moduleId,manifest,filesMap,handlerPath,callKind,targetName,args,payload,api,signal:controller.signal});
   }finally{
    sessionObj.aborted=true;
    activeSessions.delete(session);
    signal?.removeEventListener('abort',onParentAbort);
   }
  }
  if(typeof document==='undefined'){
   signal?.removeEventListener('abort',onParentAbort);
   throw extError('HEADLESS_UNAVAILABLE','Sandboxed execution requires browser iframe or injected executor');
  }

  const html=bundleHeadlessRunnerHtml({manifest,filesMap,handlerPath,callKind,targetName,args,payload,session,timeoutMs});
  const iframe=document.createElement('iframe');
  iframe.setAttribute('sandbox','allow-scripts');
  iframe.setAttribute('referrerpolicy','no-referrer');
  iframe.hidden=true;
  iframe.style.cssText='position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
  iframe.src=sandboxUrl;

  return new Promise((resolve,reject)=>{
   let settled=false;
   let readyMounted=false;
   let timer;
   const finish=(ok,val)=>{
    if(settled)return;
    settled=true;
    sessionObj.aborted=true;
    clearTimeout(timer);
    controller.abort();
    signal?.removeEventListener('abort',onParentAbort);
    window.removeEventListener('message',onMessage);
    activeSessions.delete(session);
    try{iframe.src='about:blank';}catch{}
    iframe.remove();
    if(ok)resolve(val);else reject(val);
   };
   const sessionObj={
    sessionId:session,
    moduleId,
    version:mod.activeVersion,
    permissionRevision,
    kind:callKind,
    controller,
    inflight:0,
    aborted:false,
    abort(reasonCode='SESSION_REVOKED'){
     logEvent('EXT_SESSION_REVOKED','WARN',moduleId,reasonCode,`Headless session revoked for ${moduleId}`,{session_id:session,version:mod.activeVersion,permission_revision:permissionRevision,reason_code:reasonCode});
     finish(false,extError(reasonCode==='CANCELLED'?'CANCELLED':'SESSION_REVOKED','Execution cancelled'));
    },
   };
   activeSessions.set(session,sessionObj);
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
      const data=await handleBridgeCall(sessionObj,{
       requestId:d.requestId,
       api:d.api,
       payload:d.payload??{},
       operationId:d.operationId,
      });
      iframe.contentWindow?.postMessage({type:'cluster.extension.response',session,requestId:d.requestId,ok:true,data:data??null},'*');
     }catch(err){
      iframe.contentWindow?.postMessage({
       type:'cluster.extension.response',
       session,
       requestId:d.requestId,
       ok:false,
       error:{
        code:err?.code||'API_ERROR',
        message:String(err?.message||'API_ERROR').slice(0,256),
        ...(err?.outcome!==undefined?{outcome:err.outcome}:{}),
        ...(err?.operationId!==undefined?{operationId:err.operationId}:{}),
       },
      },'*');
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
  const mod=await storage.getModule(actorId,modId);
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
  const mod=await storage.getModule(actorId,entry.moduleId);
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
  const zipBlob=await buildNativeFilesZip(
   [{name:'extension-backup.json',size:bytes.byteLength}],
   async()=>[bytes],
  );
  logEvent('EXT_BACKUP_EXPORTED','SUCCESS',null,null,'Exported extension backup',{modules:backupModules.length});
  return {blob:zipBlob,moduleCount:backupModules.length};
 }

 async function parseAndVerifyBackup(input,{overwrite=true,approveBackupPermissions=false,applyApiPolicies=false}={}){
  const backup=await parseBackupZipArchive(input,limits);
  if(backup?.format!==limits.backupFormat||!Array.isArray(backup.modules)){
   throw extError('INVALID_BACKUP','Unrecognized backup format');
  }
  const existingModules=await storage.listModules(actorId);
  const existingMap=new Map(existingModules.map(m=>[m.id,m]));
  const verifiedModules=[];
  const skipped=[];
  const conflicts=[];
  const permissionChanges=[];
  const moduleSummaries=[];
  const now=new Date().toISOString();

  for(const item of backup.modules){
   const mod=item?.module;
   if(!mod?.id||!Array.isArray(item.versions))throw extError('INVALID_BACKUP','Invalid module entry in backup');
   const existing=existingMap.get(mod.id);
   if(existing&&!overwrite){skipped.push(mod.id);continue;}

   const verifiedVersions=[];
   let activeManifest=null;
   let activeMeta=null;
   for(const v of item.versions){
    if(!v?.version||!Array.isArray(v.files))throw extError('INVALID_BACKUP',`Invalid version entry for ${mod.id}`);
    const rawEntries=[];
    for(const f of v.files){
     const bytes=strictBase64ToBytes(f.data);
     if(Number.isInteger(f.size)&&bytes.byteLength!==f.size){
      throw extError('BACKUP_INTEGRITY_MISMATCH',`File size mismatch for ${mod.id}@${v.version}:${f.path}`);
     }
     const digest=await sha256Hex(bytes);
     if(f.sha256&&digest!==f.sha256){
      throw extError('BACKUP_INTEGRITY_MISMATCH',`File SHA-256 mismatch for ${mod.id}@${v.version}:${f.path}`);
     }
     rawEntries.push({path:f.path,bytes});
    }
    const normalized=await normalizePackageFiles(rawEntries,limits);
    if(v.packageHash&&normalized.packageHash!==v.packageHash){
     throw extError('BACKUP_INTEGRITY_MISMATCH',`Package hash mismatch for ${mod.id}@${v.version}`);
    }
    const manifest=validateExtensionManifest(normalized.manifestText,normalized.files,limits);
    if(manifest.id!==mod.id||manifest.version!==v.version){
     throw extError('BACKUP_INTEGRITY_MISMATCH',`Manifest identity mismatch for ${mod.id}@${v.version}`);
    }
    const localVer=await storage.getVersion(actorId,mod.id,v.version);
    if(localVer&&localVer.packageHash!==normalized.packageHash){
     conflicts.push({
      moduleId:mod.id,
      version:v.version,
      localHash:localVer.packageHash,
      backupHash:normalized.packageHash,
     });
    }
    const record={
     id:mod.id,
     version:v.version,
     manifest,
     packageHash:normalized.packageHash,
     totalBytes:normalized.totalBytes,
     fileCount:normalized.fileCount,
     installedAt:v.installedAt||now,
     sourceType:'backup',
    };
    verifiedVersions.push({record,files:[...normalized.files.values()]});
    if(v.version===mod.activeVersion){
     activeManifest=manifest;
     activeMeta=record;
    }
   }
   if(!activeManifest||!activeMeta){
    throw extError('INVALID_BACKUP',`Active version ${mod.activeVersion} missing for ${mod.id}`);
   }

   const dataRows=[];
   if(Array.isArray(item.data)){
    let totalDataBytes=0;
    for(const row of item.data){
     if(typeof row?.key!=='string')throw extError('INVALID_BACKUP',`Invalid moduleData key for ${mod.id}`);
     const sz=byteLength(row.value);
     if(!Number.isFinite(sz)||sz>limits.maxModuleDataBytes){
      throw extError('STORAGE_QUOTA_EXCEEDED',`Backup data exceeds maxModuleDataBytes for ${mod.id}:${row.key}`);
     }
     totalDataBytes+=sz;
     if(totalDataBytes>limits.maxModuleDataBytes){
      throw extError('STORAGE_QUOTA_EXCEEDED',`Backup module data total exceeds maxModuleDataBytes for ${mod.id}`);
     }
     dataRows.push({key:row.key,value:row.value,size:sz,updatedAt:row.updatedAt||now});
    }
   }

   // Never trust item.grant blindly: intersect with existing local grants unless explicitly opted in.
   const localGrant=existing?await storage.getGrant(actorId,mod.id):null;
   const localApproved=localGrant?.approvedApis||existing?.approvedPermissions||[];
   const declaredPerms=activeManifest.permissions||[];
   const backupClaimed=[...new Set([...(item.grant?.approvedApis||[]),...(mod.approvedPermissions||[])])].filter(p=>declaredPerms.includes(p));
   const approvedPermissions=approveBackupPermissions
    ?[...new Set([...localApproved.filter(p=>declaredPerms.includes(p)),...backupClaimed])]
    :localApproved.filter(p=>declaredPerms.includes(p));
   const pendingPermissions=declaredPerms.filter(p=>!approvedPermissions.includes(p));
   const elevatedPermissions=backupClaimed.filter(p=>!localApproved.includes(p));
   const permissionRevision=Math.max(localGrant?.permissionRevision??existing?.permissionRevision??0,0)+1;

   if(elevatedPermissions.length){
    permissionChanges.push({moduleId:mod.id,elevatedPermissions});
   }

   const nextModule={
    id:mod.id,
    name:activeManifest.name,
    description:activeManifest.description,
    author:activeManifest.author,
    icon:activeManifest.icon,
    activeVersion:activeManifest.version,
    previousVersion:mod.previousVersion&&verifiedVersions.some(v=>v.record.version===mod.previousVersion)?mod.previousVersion:null,
    enabled:Boolean(mod.enabled),
    state:mod.state==='PAUSED'?'PAUSED':(mod.enabled?'ENABLED':'DISABLED'),
    capabilities:{
     sidebar:Boolean(activeManifest.capabilities.sidebar),
     cli:(activeManifest.capabilities.cli||[]).map(c=>c.action),
     services:(activeManifest.capabilities.services||[]).map(s=>s.name),
    },
    sidebar:activeManifest.capabilities.sidebar||null,
    dependencies:activeManifest.dependencies,
    requestedPermissions:declaredPerms,
    approvedPermissions,
    pendingPermissions,
    permissionRevision,
    packageHash:activeMeta.packageHash,
    totalBytes:activeMeta.totalBytes,
    fileCount:activeMeta.fileCount,
    sourceType:'backup',
    updatedAt:now,
    installedAt:existing?.installedAt||mod.installedAt||now,
   };

   verifiedModules.push({
    module:nextModule,
    versions:verifiedVersions,
    grant:{approvedApis:approvedPermissions,version:activeManifest.version,permissionRevision,updatedAt:now},
    data:dataRows,
   });
   moduleSummaries.push({
    id:mod.id,
    version:activeManifest.version,
    versions:verifiedVersions.map(v=>v.record.version),
    elevatedPermissions,
    pendingPermissions,
   });
  }

  const policiesToApply=[];
  const ignoredPolicies=[];
  if(Array.isArray(backup.api_policies)){
   for(const p of backup.api_policies){
    if(!p?.apiId||!p?.policy){ignoredPolicies.push(p?.apiId||'invalid');continue;}
    const spec=registry.getApi(p.apiId);
    if(!spec||spec.internalOnly||spec.reserved){ignoredPolicies.push(p.apiId);continue;}
    const normalized=typeof p.policy==='string'?decodeHex(p.policy):normalizePolicy(p.policy);
    policiesToApply.push({
     apiId:p.apiId,
     policy:normalized,
     hex:encodeHex(normalized),
     updatedAt:now,
    });
   }
  }

  const summary={
   moduleCount:verifiedModules.length,
   modules:moduleSummaries,
   skipped,
   conflicts,
   permissionChanges,
   policyCount:policiesToApply.length,
   ignoredPolicies,
   apiPoliciesApplied:Boolean(applyApiPolicies),
  };
  return {verifiedModules,policiesToApply,summary};
 }

 async function previewBackup(input,{overwrite=true}={}){
  const {summary}=await parseAndVerifyBackup(input,{overwrite,approveBackupPermissions:false,applyApiPolicies:false});
  return summary;
 }

 async function restoreBackup(input,{overwrite=true,overwriteSameVersion=false,approveBackupPermissions=false,applyApiPolicies=false,operationId}={}){
  return withLock(async()=>{
   let parsed;
   try{
    parsed=await parseAndVerifyBackup(input,{overwrite,approveBackupPermissions,applyApiPolicies});
   }catch(err){
    logEvent('EXT_BACKUP_ABORTED','ERROR',null,err.code||'INVALID_BACKUP','Backup verification failed',{
     reason_code:err.code||'INVALID_BACKUP',
     ...(operationId?{operation_id:operationId}:{}),
    });
    throw err;
   }
   const {verifiedModules,policiesToApply,summary}=parsed;
   if(summary.conflicts.length&&!overwriteSameVersion){
    const err=extError('VERSION_CONTENT_CONFLICT','Backup contains conflicting content for existing module version',{conflicts:summary.conflicts});
    logEvent('EXT_BACKUP_ABORTED','DENIED',null,err.code,'Backup restore aborted due to same-version conflict',{
     conflicts:summary.conflicts.length,
     ...(operationId?{operation_id:operationId}:{}),
    });
    throw err;
   }
   try{
    await storage.applyBackupBatch(actorId,{
     modules:verifiedModules,
     apiPolicies:applyApiPolicies?policiesToApply:[],
    });
   }catch(err){
    logEvent('EXT_BACKUP_ABORTED','ERROR',null,err.code||'STORAGE_UNAVAILABLE','Atomic backup batch failed and rolled back',{
     reason_code:err.code||'STORAGE_UNAVAILABLE',
     ...(operationId?{operation_id:operationId}:{}),
    });
    throw err;
   }
   for(const item of verifiedModules){
    revokeModuleSessions(item.module.id,'BACKUP_RESTORED');
   }
   await registry.loadPolicies();
   await refreshCacheAndCapabilities();
   broadcast('restore',null);
   logEvent('EXT_BACKUP_RESTORED','SUCCESS',null,null,'Restored extension backup',{
    restored:verifiedModules.length,
    policies_applied:applyApiPolicies?policiesToApply.length:0,
    ...(operationId?{operation_id:operationId}:{}),
   });
   return {restored:verifiedModules.length,summary};
  });
 }

 function subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}

 function dispose(){
  if(disposed)return;
  disposed=true;
  unmountUiFrame('DISPOSE');
  for(const [sid,sess] of [...activeSessions]){
   sess.abort('DISPOSE');
   activeSessions.delete(sid);
  }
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
  revokePermissions,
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
  previewBackup,
  restoreBackup,
  syncFromRemoteTab,
  subscribe,
  dispose,
 });
}
