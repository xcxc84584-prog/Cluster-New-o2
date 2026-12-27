import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {makeWorker} from '../src/index.mjs';
import {EXTENSION_ASSET_PATHS} from '../src/extension-assets.mjs';
import {EXTENSION_POLICY} from '../../modules/core/ai-main-core.mjs';
import {createApiRegistry,registerCoreExtensionApis,SUPPORTED_SCHEMA_KEYWORDS} from '../../modules/extensions/api-registry.mjs';
import {parseZipArchive,readFolderEntries} from '../../modules/extensions/zip-reader.mjs';
import {developerGuideFiles,exportExtensionContracts} from '../../modules/extensions/developer-guide.mjs';
import {validateExtensionManifest} from '../../modules/extensions/manifest.mjs';
import {createMemoryExtensionStorage,classifyStorageError} from '../../modules/extensions/storage.mjs';
import {bundleExtensionUiHtml,bundleHeadlessRunnerHtml} from '../../modules/extensions/bundler.mjs';
import {createExtensionManager} from '../../modules/extensions/runtime.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {parse,getExtensionCommands,registerExtensionCommands,validateExtensionCommands,unregisterExtensionCommands} from '../../modules/command-core/registry.mjs';

test('developer guide contains every shipped source and the unfiltered current API catalogue',async()=>{
 const registry=createApiRegistry({actorId:'guide-fixture'});
 registerCoreExtensionApis(registry);
 const options={locale:'en',clusterVersion:'V41'};
 const root=new URL('../../modules/extensions/',import.meta.url);
 const names=(await readdir(root)).sort();
 const sources=await Promise.all(names.map(async name=>{
  const raw=await readFile(new URL(name,root));
  return {name,size:raw.length,sha256:createHash('sha256').update(raw).digest('hex'),content:raw.toString('utf8')};
 }));
 const snapshot={format:1,cluster_version:options.clusterVersion,files:sources};
 const files=await developerGuideFiles(registry,{...options,query:'storage.local'},{fetchSource:async url=>{
  assert.equal(url.href,new URL('developer-guide-sources.json',root).href);
  return Response.json(snapshot);
 }});
 assert.deepEqual(files.map(f=>f.name),[...names,'cluster-api-contracts.json']);
 for(const f of files.slice(0,-1)){
  assert.deepEqual(Buffer.from(await f.blob.arrayBuffer()),await readFile(new URL(f.name,root)));
 }
 await assert.rejects(()=>developerGuideFiles(registry,options,{fetchSource:async()=>new Response('',{status:404})}),/GUIDE_SOURCE_UNAVAILABLE/);
 for(const invalid of [
  {...snapshot,cluster_version:'wrong'},
  {...snapshot,files:[{...sources[0],content:'tampered'}]},
  {...snapshot,files:[{...sources[0],name:'../unsafe.mjs'}]},
  {...snapshot,files:[sources[0],sources[0]]}
 ]){
  await assert.rejects(()=>developerGuideFiles(registry,options,{fetchSource:async()=>Response.json(invalid)}),/GUIDE_SOURCE_INVALID/);
 }
 const exported=JSON.parse(await files.at(-1).blob.text()),live=exportExtensionContracts(registry,options);
 for(const f of files)assert.equal(f.size,f.blob.size);
 assert.equal(exported.cluster_version,options.clusterVersion);
 assert.equal(exported.record_count,live.record_count);
 assert.deepEqual(exported.apis,live.apis);
 assert.ok(exported.apis.some(a=>a.id==='extension.self.info'));
 assert.ok(!exported.apis.some(a=>['extension.install','extension.uninstall'].includes(a.id)));
 assert.equal(exported.query,'');
});

const encoder=new TextEncoder();
const crcTable=Uint32Array.from({length:256},(_,v)=>{
 for(let b=0;b<8;b++)v=(v>>>1)^(v&1?0xedb88320:0);
 return v>>>0;
});
function crc32(bytes){
 let crc=0xffffffff;
 for(let i=0;i<bytes.length;i++)crc=(crc>>>8)^crcTable[(crc^bytes[i])&255];
 return (~crc)>>>0;
}

function makeZip(entries,{method=0,flags=0,externalAttr=0,corruptCrc=false}={}){
 const locals=[];
 const centrals=[];
 let offset=0;
 for(const entry of entries){
  const nameBytes=encoder.encode(entry.path);
  const raw=typeof entry.content==='string'?encoder.encode(entry.content):entry.content;
  const isDir=entry.path.endsWith('/');
  const useMethod=isDir?0:(entry.method??method);
  const comp=useMethod===8?new Uint8Array(deflateRawSync(raw)):raw;
  const crc=corruptCrc?((crc32(raw)^0xff)>>>0):crc32(raw);
  const local=new Uint8Array(30+nameBytes.length+comp.length);
  const lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);
  lv.setUint16(4,20,true);
  lv.setUint16(6,entry.flags??flags,true);
  lv.setUint16(8,useMethod,true);
  lv.setUint32(14,crc,true);
  lv.setUint32(18,comp.length,true);
  lv.setUint32(22,raw.length,true);
  lv.setUint16(26,nameBytes.length,true);
  local.set(nameBytes,30);
  local.set(comp,30+nameBytes.length);
  locals.push(local);

  const central=new Uint8Array(46+nameBytes.length);
  const cv=new DataView(central.buffer);
  cv.setUint32(0,0x02014b50,true);
  cv.setUint16(4,0x0314,true);
  cv.setUint16(6,20,true);
  cv.setUint16(8,entry.flags??flags,true);
  cv.setUint16(10,useMethod,true);
  cv.setUint32(16,crc,true);
  cv.setUint32(20,comp.length,true);
  cv.setUint32(24,raw.length,true);
  cv.setUint16(28,nameBytes.length,true);
  cv.setUint32(38,entry.externalAttr??externalAttr,true);
  cv.setUint32(42,offset,true);
  central.set(nameBytes,46);
  centrals.push(central);
  offset+=local.length;
 }
 const cdSize=centrals.reduce((s,b)=>s+b.length,0);
 const eocd=new Uint8Array(22);
 const ev=new DataView(eocd.buffer);
 ev.setUint32(0,0x06054b50,true);
 ev.setUint16(8,centrals.length,true);
 ev.setUint16(10,centrals.length,true);
 ev.setUint32(12,cdSize,true);
 ev.setUint32(16,offset,true);
 const out=new Uint8Array(offset+cdSize+22);
 let pos=0;
 for(const b of [...locals,...centrals,eocd]){out.set(b,pos);pos+=b.length;}
 return out;
}

class MemoryStorage{
 constructor(){this.map=new Map();}
 getItem(k){return this.map.has(k)?this.map.get(k):null;}
 setItem(k,v){this.map.set(k,String(v));}
 removeItem(k){this.map.delete(k);}
}

test('API Registry: declarative registration, conflicts, RWXD/hex policy, reserved stubs, export, and batch update',async()=>{
 const store=createMemoryExtensionStorage();
 const audits=[];
 let consentReply=true;
 const registry=createApiRegistry({
  storage:store,
  actorId:'u1',
  audit:e=>audits.push(e),
  authorize:async()=>consentReply,
 });
 registerCoreExtensionApis(registry,{
  selfInfo:async ctx=>({id:ctx.moduleId,ok:true}),
  storageRead:async({key})=>({key,value:'v'}),
  storageWrite:async({key,value})=>({key,value,saved:true}),
 });

 // Incremental extensibility: add custom API without modifying central switch/case (PRD-10, PRD-16).
 const customSpec={
  id:'custom.math.add',
  version:'1.0.0',
  providerId:'math-ext',
  component:'Custom',
  operations:['X'],
  defaultPolicy:'02',
  description:{en:'Add two numbers',zh:'相加'},
  inputSchema:{type:'object',required:['a','b'],properties:{a:{type:'number'},b:{type:'number'}},additionalProperties:false},
  outputSchema:{type:'object',required:['sum'],properties:{sum:{type:'number'}}},
  handler:async({a,b})=>({sum:a+b}),
 };
 registry.register(customSpec);
 // Idempotent re-registration succeeds.
 registry.register({...customSpec});
 // Owner conflict.
 assert.throws(()=>registry.register({...customSpec,providerId:'other-ext'}),e=>e.code==='API_OWNER_CONFLICT');
 // Same version, different contract conflict.
 assert.throws(()=>registry.register({...customSpec,operations:['R']}),e=>e.code==='API_CONTRACT_CONFLICT');
 // Incompatible major version conflict.
 assert.throws(()=>registry.register({...customSpec,version:'2.0.0'}),e=>e.code==='API_VERSION_CONFLICT');

 const sum=await registry.dispatch('custom.math.add',{a:2,b:3},{moduleId:'m1',grantedApis:['custom.math.add']});
 assert.deepEqual(sum,{sum:5});

 // Input schema validation.
 await assert.rejects(()=>registry.dispatch('custom.math.add',{a:'x',b:3},{moduleId:'m1',grantedApis:['custom.math.add']}),e=>e.code==='INVALID_REQUEST');
 // Module grant check.
 await assert.rejects(()=>registry.dispatch('custom.math.add',{a:1,b:2},{moduleId:'m1',grantedApis:[]}),e=>e.code==='MODULE_PERMISSION_NOT_GRANTED');
 // Provider disabled check (PRD-15).
 registry.setProviderStatus('math-ext','DISABLED');
 await assert.rejects(()=>registry.dispatch('custom.math.add',{a:1,b:2},{moduleId:'m1',grantedApis:['custom.math.add']}),e=>e.code==='PROVIDER_UNAVAILABLE');
 registry.setProviderStatus('math-ext','ACTIVE');

 // Internal-only and reserved future slots (PRD-16).
 await assert.rejects(()=>registry.dispatch('extension.install',{}),e=>e.code==='API_INTERNAL_ONLY');
 await assert.rejects(()=>registry.dispatch('chat.message.read',{}),e=>e.code==='API_NOT_IMPLEMENTED');

 // RWXD / 2-hex policy checks (PRD-13).
 await registry.setApiPolicy('storage.local.write','40'); // W=Q
 consentReply=false;
 await assert.rejects(()=>registry.dispatch('storage.local.write',{key:'k',value:1},{moduleId:'m1',grantedApis:['storage.local.write']}),e=>e.code==='PERMISSION_DENIED');
 consentReply=true;
 const wr=await registry.dispatch('storage.local.write',{key:'k',value:1},{moduleId:'m1',grantedApis:['storage.local.write']});
 assert.equal(wr.saved,true);

 // Filtered JSON export (PRD-14).
 const exp=registry.exportContracts({query:'storage.local',locale:'en'});
 assert.equal(exp.format,'cluster-extension-api-contracts-v1');
 assert.equal(exp.record_count,3);
 assert.ok(exp.apis.every(a=>a.id.startsWith('storage.local')));

 // Batch update applies to ALL non-internal APIs regardless of filter (PRD-42).
 const batch=await registry.updateAllApiPolicies('08');
 assert.ok(batch.updated>=10);
 assert.equal(registry.getEffectivePolicy('storage.local.write').R,'A');
 assert.equal(registry.getEffectivePolicy('extension.install').R,'-');
 assert.ok(audits.some(e=>e.event_type==='EXT_API_DENIED'));
 assert.ok(audits.some(e=>e.event_type==='EXT_API_POLICY_BATCH'));
});

test('ZIP/Folder import normalization, deflate, and security guards (PRD-17..21)',async()=>{
 const manifest={
  schema_version:1,
  id:'sample-ui',
  name:{zh:'範例',en:'Sample'},
  version:'1.0.0',
  capabilities:{sidebar:{title:'Sample',icon:'layers',entry:'index.html'}},
 };
 const files=[
  {path:'wrap-dir/manifest.json',content:JSON.stringify(manifest)},
  {path:'wrap-dir/index.html',content:'<!doctype html><html><head></head><body>Hi</body></html>'},
 ];
 const zipStored=makeZip(files,{method:0});
 const zipDeflated=makeZip(files,{method:8});
 const parsedStored=await parseZipArchive(zipStored);
 const parsedDeflated=await parseZipArchive(zipDeflated);
 const folderFiles=files.map(f=>({
  name:f.path.split('/').at(-1),
  webkitRelativePath:f.path,
  size:encoder.encode(f.content).byteLength,
  arrayBuffer:async()=>encoder.encode(f.content).buffer,
 }));
 const parsedFolder=await readFolderEntries(folderFiles);
 assert.equal(parsedStored.packageHash,parsedDeflated.packageHash);
 assert.equal(parsedStored.packageHash,parsedFolder.packageHash);
 assert.ok(parsedStored.files.has('manifest.json'));
 assert.ok(parsedStored.files.has('index.html'));

 // Security rejections.
 await assert.rejects(()=>parseZipArchive(makeZip([{path:'../evil.js',content:'x'}])),e=>e.code==='PATH_TRAVERSAL');
 await assert.rejects(()=>parseZipArchive(makeZip([{path:'C:\\evil.js',content:'x'}])),e=>e.code==='PATH_TRAVERSAL');
 await assert.rejects(()=>parseZipArchive(makeZip([{path:'manifest.json',content:'{}'},{path:'run.exe',content:'x'}])),e=>e.code==='DISALLOWED_FILE_TYPE');
 await assert.rejects(()=>parseZipArchive(makeZip([{path:'index.html',content:'hi'}])),e=>e.code==='MISSING_MANIFEST');
 await assert.rejects(()=>parseZipArchive(makeZip(files,{flags:1})),e=>e.code==='ZIP_ENCRYPTED_UNSUPPORTED');
 await assert.rejects(()=>parseZipArchive(makeZip(files,{externalAttr:(0o120777<<16)>>>0})),e=>e.code==='UNSAFE_SYMLINK');
 await assert.rejects(()=>parseZipArchive(makeZip(files,{corruptCrc:true})),e=>e.code==='ZIP_CRC_MISMATCH');

 // ZIP bomb compression ratio guard.
 const bomb=new Uint8Array(128*1024); // zeroes compress extremely tightly
 await assert.rejects(()=>parseZipArchive(makeZip([
  {path:'manifest.json',content:JSON.stringify(manifest)},
  {path:'big.txt',content:bomb,method:8},
 ])),e=>e.code==='ZIP_BOMB_DETECTED');
});

test('Manifest capabilities: pure CLI, pure Service, combined, forbidden permissions & dependencies',async()=>{
 const filesMap=new Map([
  ['cli.mjs',{path:'cli.mjs',bytes:encoder.encode('export default async()=>({ok:true});'),mime:'text/javascript',size:36,sha256:'a'}],
  ['svc.mjs',{path:'svc.mjs',bytes:encoder.encode('export default async()=>({ok:true});'),mime:'text/javascript',size:36,sha256:'b'}],
 ]);
 const cliOnly=validateExtensionManifest({
  schema_version:1,id:'pure-cli',name:'Pure CLI',version:'1.0.0',
  capabilities:{cli:[{action:'ping',handler:'cli.mjs',description:'Ping',required:['msg']}]},
 },filesMap);
 assert.equal(cliOnly.capabilities.sidebar,undefined);
 assert.equal(cliOnly.capabilities.cli.length,1);

 const svcOnly=validateExtensionManifest({
  schema_version:1,id:'pure-svc',name:'Pure Service',version:'1.0.0',
  capabilities:{services:[{name:'math.double',handler:'svc.mjs',description:'Double'}]},
 },filesMap);
 assert.equal(svcOnly.capabilities.sidebar,undefined);
 assert.equal(svcOnly.capabilities.services[0].name,'math.double');

 assert.throws(()=>validateExtensionManifest({
  schema_version:1,id:'bad-perm',name:'Bad',version:'1.0.0',
  permissions:['extension.install'],
  capabilities:{services:[{name:'s1',handler:'svc.mjs'}]},
 },filesMap),e=>e.code==='FORBIDDEN_PERMISSION');

 assert.throws(()=>validateExtensionManifest({
  schema_version:1,id:'empty-cap',name:'Bad',version:'1.0.0',
  capabilities:{},
 },filesMap),e=>e.code==='INVALID_CAPABILITIES');

 assert.throws(()=>validateExtensionManifest({
  schema_version:1,id:'missing-file',name:'Bad',version:'1.0.0',
  capabilities:{sidebar:{title:'X',entry:'missing.html'}},
 },filesMap),e=>e.code==='MISSING_ENTRY_FILE');
});

test('Transactional install, permission escalation, rollback, backup/restore, multi-tab sync, and WPS CLI integration',async()=>{
 unregisterExtensionCommands('combo-ext');
 const store=createMemoryExtensionStorage();
 const peers=new Set();
 const makeBC=name=>{
  const listeners=new Set();
  const ch={
   name,
   postMessage(msg){for(const p of peers)if(p!==ch&&p.name===name)for(const fn of p._listeners)fn({data:msg});},
   addEventListener(type,fn){if(type==='message')listeners.add(fn);},
   close(){peers.delete(ch);listeners.clear();},
   _listeners:listeners,
  };
  peers.add(ch);
  return ch;
 };
 const headless=async({callKind,targetName,args,payload,api})=>{
  if(callKind==='cli'&&targetName==='echo'){
   return {echo:args.text,self:await api.invoke('extension.self.info',{})};
  }
  if(callKind==='service'&&targetName==='combo.sum'){
   return {total:(payload.a||0)+(payload.b||0)};
  }
  return {ok:true};
 };
 const mgrA=createExtensionManager({
  actorId:'actor-1',
  storage:store,
  broadcastChannelFactory:makeBC,
  headlessExecutor:headless,
 });
 const mgrB=createExtensionManager({
  actorId:'actor-1',
  storage:store,
  broadcastChannelFactory:makeBC,
  headlessExecutor:headless,
 });
 await mgrA.init();
 await mgrB.init();

 // Orphan staging version gets cleaned up on init.
 await store.stageVersion('actor-1',{id:'ghost',version:'1.0.0',manifest:{id:'ghost'}},[{path:'manifest.json',bytes:encoder.encode('{}'),mime:'application/json',size:2,sha256:'0'}]);
 const cleaned=await store.reconcileStaging('actor-1');
 assert.deepEqual(cleaned,['ghost@1.0.0']);

 const v1Manifest={
  schema_version:1,
  id:'combo-ext',
  name:'Combo Ext',
  version:'1.0.0',
  permissions:['extension.self.info','storage.local.read','storage.local.write'],
  capabilities:{
   sidebar:{title:'Combo',icon:'layers',entry:'ui/index.html'},
   cli:[{action:'echo',handler:'cli.mjs',description:'Echo',required:['text'],rwxd:'X'}],
   services:[{name:'combo.sum',handler:'svc.mjs',description:'Sum'}],
  },
 };
 const v1Zip=makeZip([
  {path:'manifest.json',content:JSON.stringify(v1Manifest)},
  {path:'ui/index.html',content:'<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><script src="app.js"></script></body></html>'},
  {path:'ui/style.css',content:'body{color:#fff}'},
  {path:'ui/app.js',content:'console.log("ok")'},
  {path:'cli.mjs',content:'export default async()=>({});'},
  {path:'svc.mjs',content:'export default async()=>({});'},
 ]);
 const res1=await mgrA.installFromZip(v1Zip,{approveInitialPermissions:true});
 assert.equal(res1.module.activeVersion,'1.0.0');
 assert.equal(res1.pendingPermissions.length,0);
 assert.equal(getExtensionCommands().some(c=>c.id==='ext combo-ext echo'),true);

 // Multi-tab sync updated peer manager cache.
 await new Promise(r=>setTimeout(r,15));
 assert.equal(mgrB.getModules().some(m=>m.id==='combo-ext'),true);

 // Bundler inlines local CSS/JS and strips meta CSP + external scripts without adding Cluster header.
 const filesMap=await store.getVersionFiles('actor-1','combo-ext','1.0.0');
 const bundled=bundleExtensionUiHtml({
  manifest:{
   ...res1.manifest,
   capabilities:{...res1.manifest.capabilities},
  },
  filesMap,
  session:'sess-1',
  paletteVars:{'--bg':'#111'},
 });
 assert.ok(bundled.includes('window','ClusterExtension')||bundled.includes('ClusterExtension'));
 assert.ok(bundled.includes('body{color:#fff}'));
 assert.ok(bundled.includes('console.log("ok")'));

 // Command Core parses and dispatches ext command through extensionCliApi.
 const parsedCmd=parse('ext combo-ext echo --text hello');
 assert.deepEqual(parse('wps extension combo-ext echo --text hello'),parsedCmd);
 assert.equal(parsedCmd.engine,'Extension');
 assert.equal(parsedCmd.moduleId,'combo-ext');
 const localStorageStub=new MemoryStorage();
 const core=createCommandCore({
  actorId:'actor-1',
  storage:localStorageStub,
  engine:{async execute(){return {};}},
  approve:async()=>'allow-once',
  audit:()=>{},
  verifyPluginSession:async()=>true,
  locks:{request:(_n,_o,fn)=>fn(true)},
  extensionCliApi:(req,ctx)=>mgrA.invokeCli(req,ctx),
 });
 const cliOut=await core.execute('wps extension combo-ext echo --text hello');
 assert.equal(cliOut.status,'SUCCESS');
 assert.equal(cliOut.result.echo,'hello');
 assert.equal(cliOut.result.self.id,'combo-ext');

 // Service invocation works.
 const svcOut=await mgrA.invokeService('combo.sum',{a:10,b:32});
 assert.deepEqual(svcOut,{total:42});

 // Save module data via storage.local.write (policy set to A for test).
 await mgrA.registry.setApiPolicy('storage.local.write','04');
 await mgrA.registry.dispatch('storage.local.write',{key:'note',value:'keep-me'},{moduleId:'combo-ext',grantedApis:res1.module.approvedPermissions});

 // Update v1 -> v2 adding new API permission: must NOT silently escalate (PRD-44).
 const v2Manifest={
  ...v1Manifest,
  version:'1.1.0',
  permissions:[...v1Manifest.permissions,'wps.command.list'],
 };
 const v2Zip=makeZip([
  {path:'manifest.json',content:JSON.stringify(v2Manifest)},
  {path:'ui/index.html',content:'<!doctype html><html><head></head><body>v2</body></html>'},
  {path:'cli.mjs',content:'export default async()=>({});'},
  {path:'svc.mjs',content:'export default async()=>({});'},
 ]);
 const res2=await mgrA.installFromZip(v2Zip);
 assert.deepEqual(res2.addedPermissions,['wps.command.list']);
 assert.deepEqual(res2.pendingPermissions,['wps.command.list']);
 await assert.rejects(
  ()=>mgrA.registry.dispatch('wps.command.list',{},{moduleId:'combo-ext',grantedApis:res2.module.approvedPermissions}),
  e=>e.code==='MODULE_PERMISSION_NOT_GRANTED',
 );
 await mgrA.approvePermissions('combo-ext');
 const listed=await mgrA.registry.dispatch('wps.command.list',{},{moduleId:'combo-ext',grantedApis:['wps.command.list']});
 assert.ok(Array.isArray(listed.commands));
 const discovered=listed.commands.find(c=>c.id==='ext combo-ext echo');
 assert.equal(discovered.displayPath,'wps extension combo-ext echo');
 assert.equal(discovered.mcpSupported,false);
 assert.equal(discovered.runtime,'BROWSER_HOST_REQUIRED');

 // Rollback v1.1.0 -> v1.0.0 (PRD-45).
 const rolled=await mgrA.rollbackModule('combo-ext');
 assert.equal(rolled.activeVersion,'1.0.0');

 // Disable unregisters CLI & Service immediately (PRD-32).
 await mgrA.disableModule('combo-ext');
 assert.equal(getExtensionCommands().some(c=>c.id==='ext combo-ext echo'),false);
 assert.equal(mgrA.listServices().length,0);
 await mgrA.enableModule('combo-ext');

 // Export backup -> restore into fresh storage (PRD-46).
 const {blob}=await mgrA.exportBackup();
 const freshStore=createMemoryExtensionStorage();
 const mgrFresh=createExtensionManager({actorId:'actor-2',storage:freshStore,headlessExecutor:headless});
 await mgrFresh.init();
 const restored=await mgrFresh.restoreBackup(new Uint8Array(await blob.arrayBuffer()));
 assert.equal(restored.restored,1);
 const freshData=await freshStore.getModuleData('actor-2','combo-ext','note');
 assert.equal(freshData.value,'keep-me');

 // Uninstall keeps moduleData by default; deleteData:true removes it (PRD-46).
 await mgrA.uninstallModule('combo-ext',{deleteData:false});
 assert.equal((await store.getModuleData('actor-1','combo-ext','note')).value,'keep-me');
 assert.equal(getExtensionCommands().some(c=>c.id==='ext combo-ext echo'),false);

 mgrA.dispose();mgrB.dispose();mgrFresh.dispose();core.dispose();
});

test('Scale check: 64 modules and 200 APIs stay responsive (PRD-49)',async()=>{
 const store=createMemoryExtensionStorage();
 const mgr=createExtensionManager({actorId:'perf-actor',storage:store});
 await mgr.init();
 const start=performance.now();
 for(let i=0;i<200;i++){
  mgr.registry.register({
   id:`perf.group${i%10}.op${i}`,
   version:'1.0.0',
   providerId:'perf',
   component:'Perf',
   operations:['R'],
   defaultPolicy:'08',
   description:`Perf API ${i}`,
   handler:async()=>({i}),
  });
 }
 for(let i=0;i<EXTENSION_POLICY.maxModulesPerActor;i++){
  const id=`mod-${String(i).padStart(2,'0')}`;
  await mgr.installFromFiles([
   {path:'manifest.json',bytes:encoder.encode(JSON.stringify({
    schema_version:1,id,name:`Mod ${i}`,version:'1.0.0',
    capabilities:{services:[{name:`svc.${id}`,handler:'s.mjs'}]},
   }))},
   {path:'s.mjs',bytes:encoder.encode('export default async()=>({});')},
  ],{enable:true});
 }
 const elapsed=performance.now()-start;
 assert.equal(mgr.getModules().length,64);
 assert.ok(mgr.registry.listApis({query:'perf.group3'}).length===20);
 assert.ok(elapsed<5000,`Scale test took too long: ${elapsed}ms`);
 mgr.dispose();
});

test('Worker serves extension assets and sets opaque sandbox CSP on sandbox-frame.html',async()=>{
 const worker=makeWorker(()=>null);
 const env={
  O2_ENABLED:'1',
  O2_ORIGIN:'https://example.test',
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',
  O2_GOOGLE_CLIENT_SECRET:'y',
  O2_FLOW_KEY:'ab'.repeat(32),
  O2_DATABASE_URL:'postgresql://u:p@ep-test.neon.tech/db',
  ASSETS:{fetch:async req=>new Response('<!doctype html>',{status:200,headers:{'Content-Type':'text/html'}})},
 };
 for(const path of EXTENSION_ASSET_PATHS){
  const res=await worker.fetch(new Request('https://example.test'+path),env);
  assert.equal(res.status,200,`Expected 200 for ${path}`);
  if(path==='/assets/extensions/sandbox-frame.html'){
   const csp=res.headers.get('Content-Security-Policy')||'';
   assert.ok(csp.includes('sandbox allow-scripts'));
   assert.ok(!csp.includes('allow-same-origin'));
   assert.ok(csp.includes("connect-src 'none'"));
   assert.ok(csp.includes("frame-ancestors 'self'"));
  }
 }
});

test('Hardening: cross-tab revoke without BroadcastChannel, permissionRevision mismatch, and CLI uninstall abort (PRD-01..03, 18)',async()=>{
 unregisterExtensionCommands('rev-ext');
 const store=createMemoryExtensionStorage();
 const audits=[];
 const headless=async({callKind,targetName,api})=>{
  if(callKind==='cli'&&targetName==='write-twice'){
   const first=await api.invoke('storage.local.write',{key:'k',value:'v1'});
   return {first,api};
  }
  return {ok:true};
 };
 const mgrA=createExtensionManager({actorId:'u-rev',storage:store,broadcastChannelFactory:()=>null,headlessExecutor:headless,audit:e=>audits.push(e)});
 const mgrB=createExtensionManager({actorId:'u-rev',storage:store,broadcastChannelFactory:()=>null,headlessExecutor:headless});
 await mgrA.init();
 await mgrB.init();
 await mgrA.registry.setApiPolicy('storage.local.write','04');
 const manifest={
  schema_version:1,id:'rev-ext',name:'Rev Ext',version:'1.0.0',
  permissions:['extension.self.info','storage.local.write','storage.local.read'],
  capabilities:{cli:[{action:'run',handler:'cli.mjs',description:'Run'},{action:'write-twice',handler:'cli.mjs',description:'Write'}]},
 };
 await mgrA.installFromZip(makeZip([
  {path:'manifest.json',content:JSON.stringify(manifest)},
  {path:'cli.mjs',content:'export default async()=>({});'},
 ]),{approveInitialPermissions:true});

 // mgrB revokes storage.local.write policy with NO BroadcastChannel.
 await mgrB.registry.setApiPolicy('storage.local.write','00');
 await assert.rejects(
  ()=>mgrA.invokeCli({moduleId:'rev-ext',extAction:'write-twice',args:{}}),
  e=>e.code==='PERMISSION_DENIED',
 );

 // Re-enable policy, then test live permissionRevision mismatch inside an active headless session.
 await mgrB.registry.setApiPolicy('storage.local.write','04');
 let capturedApi=null;
 const mgrC=createExtensionManager({
  actorId:'u-rev',
  storage:store,
  broadcastChannelFactory:()=>null,
  headlessExecutor:async({api})=>{
   capturedApi=api;
   await mgrB.revokePermissions('rev-ext',['storage.local.write']);
   return api.invoke('storage.local.write',{key:'x',value:'blocked'});
  },
 });
 await mgrC.init();
 await assert.rejects(
  ()=>mgrC.invokeCli({moduleId:'rev-ext',extAction:'run',args:{}}),
  e=>e.code==='PERMISSION_REVISION_MISMATCH'||e.code==='SESSION_REVOKED',
 );
 assert.ok(capturedApi);

 // Cross-tab uninstall immediately aborts CLI invocation even without BroadcastChannel.
 await mgrB.uninstallModule('rev-ext');
 await assert.rejects(
  ()=>mgrA.invokeCli({moduleId:'rev-ext',extAction:'run',args:{}}),
  e=>e.code==='MODULE_DISABLED',
 );
 assert.ok(audits.some(e=>e.attributes?.actor_id==='u-rev'&&e.attributes?.operation_id));
 mgrA.dispose();mgrB.dispose();mgrC.dispose();
});

test('Hardening: CAS conflicts, VERSION_NOT_STAGING, two-phase CLI validation, and DB failure rollbacks (PRD-10..15)',async()=>{
 unregisterExtensionCommands('cas-ext');
 const baseStore=createMemoryExtensionStorage();
 const audits=[];
 let failCommit=false;
 let failPolicyWrite=false;
 const wrappedStore=Object.freeze({
  ...baseStore,
  async commitVersion(...args){
   if(failCommit)throw Object.assign(new Error('Quota exceeded'),{code:'STORAGE_QUOTA_EXCEEDED'});
   return baseStore.commitVersion(...args);
  },
  async setApiPolicy(...args){
   if(failPolicyWrite)throw Object.assign(new Error('Storage down'),{code:'STORAGE_UNAVAILABLE'});
   return baseStore.setApiPolicy(...args);
  },
  async setAllApiPolicies(...args){
   if(failPolicyWrite)throw Object.assign(new Error('Storage down'),{code:'STORAGE_UNAVAILABLE'});
   return baseStore.setAllApiPolicies(...args);
  },
 });
 const mgr=createExtensionManager({actorId:'u-cas',storage:wrappedStore,audit:e=>audits.push(e)});
 await mgr.init();
 const mkZip=(ver,action='good')=>makeZip([
  {path:'manifest.json',content:JSON.stringify({
   schema_version:1,id:'cas-ext',name:'CAS',version:ver,
   capabilities:{cli:[{action,handler:'cli.mjs',description:action}]},
  })},
  {path:'cli.mjs',content:'export default async()=>({});'},
 ]);
 await mgr.installFromZip(mkZip('1.0.0','good'));
 // CAS mismatch rejects update.
 await assert.rejects(
  ()=>mgr.installFromZip(mkZip('1.1.0','better'),{expectedActiveVersion:'0.9.0'}),
  e=>e.code==='VERSION_CAS_CONFLICT',
 );
 assert.equal((await baseStore.getModule('u-cas','cas-ext')).activeVersion,'1.0.0');

 // Committing a non-STAGING version rejects with VERSION_NOT_STAGING.
 const activeMod=await baseStore.getModule('u-cas','cas-ext');
 await assert.rejects(
  ()=>baseStore.commitVersion('u-cas',activeMod,'1.0.0',null,{allowedStatuses:['STAGING']}),
  e=>e.code==='VERSION_NOT_STAGING',
 );

 // Two-phase CLI registration leaves existing command intact when new batch has invalid spec.
 assert.throws(()=>validateExtensionCommands('cas-ext',[{action:'ok'},{action:'BAD!'}]),e=>e.code==='INVALID_ARGUMENT');
 assert.throws(()=>registerExtensionCommands('cas-ext',[{action:'ok'},{action:'BAD!'}]),e=>e.code==='INVALID_ARGUMENT');
 assert.equal(getExtensionCommands().some(c=>c.id==='ext cas-ext good'),true);

 // DB commit failure aborts staging and preserves live CLI v1.0.0.
 failCommit=true;
 await assert.rejects(()=>mgr.installFromZip(mkZip('1.1.0','better')),e=>e.code==='STORAGE_QUOTA_EXCEEDED');
 failCommit=false;
 assert.equal(await baseStore.getVersion('u-cas','cas-ext','1.1.0'),null);
 assert.equal(getExtensionCommands().some(c=>c.id==='ext cas-ext good'),true);
 assert.ok(audits.some(e=>e.event_type==='EXT_TX_ABORT'));

 // Persist-before-publish: policy write failures must not mutate in-memory policies.
 const beforeHex=mgr.registry.listApis({query:'storage.local.write'})[0].hex;
 failPolicyWrite=true;
 await assert.rejects(()=>mgr.registry.setApiPolicy('storage.local.write','04'),e=>e.code==='STORAGE_UNAVAILABLE');
 await assert.rejects(()=>mgr.registry.updateAllApiPolicies('08'),e=>e.code==='STORAGE_UNAVAILABLE');
 failPolicyWrite=false;
 assert.equal(mgr.registry.listApis({query:'storage.local.write'})[0].hex,beforeHex);
 assert.ok(audits.some(e=>e.event_type==='EXT_POLICY_FAILED'));
 mgr.dispose();
});

test('Hardening: backup integrity, elevated grant/policy opt-in, same-version conflict, stale file cleanup, and atomic batch rollback (PRD-07..11, 21)',async()=>{
 const srcStore=createMemoryExtensionStorage();
 const srcMgr=createExtensionManager({actorId:'u-bk',storage:srcStore});
 await srcMgr.init();
 const mkMod=(id,ver,extraFiles=[])=>makeZip([
  {path:'manifest.json',content:JSON.stringify({
   schema_version:1,id,name:id,version:ver,
   permissions:['extension.self.info','storage.local.write'],
   capabilities:{sidebar:{title:id,entry:'index.html'}},
  })},
  {path:'index.html',content:`<!doctype html><html><head></head><body>${id}@${ver}</body></html>`},
  ...extraFiles,
 ]);
 await srcMgr.installFromZip(mkMod('bk-a','1.0.0'),{approveInitialPermissions:true});
 await srcMgr.installFromZip(mkMod('bk-b','1.0.0'),{approveInitialPermissions:true});
 await srcMgr.registry.setApiPolicy('storage.local.write','04');
 const {blob}=await srcMgr.exportBackup();
 const backupBytes=new Uint8Array(await blob.arrayBuffer());

 // Extra entry inside backup ZIP rejected by shared ZIP32 extractor.
 const badZip=makeZip([
  {path:'extension-backup.json',content:'{"format":"cluster-extension-backup-v1","modules":[]}'},
  {path:'extra.js',content:'alert(1)'},
 ]);
 const dstStore=createMemoryExtensionStorage();
 const dstMgr=createExtensionManager({actorId:'u-dst',storage:dstStore});
 await dstMgr.init();
 await assert.rejects(()=>dstMgr.restoreBackup(badZip),e=>e.code==='INVALID_BACKUP');

 // Preview reports elevated permissions and policies without mutating storage.
 const preview=await dstMgr.previewBackup(backupBytes);
 assert.equal(preview.moduleCount,2);
 assert.equal(preview.permissionChanges.length,2);
 assert.equal(preview.policyCount,1);
 assert.equal((await dstStore.listModules('u-dst')).length,0);

 // Default restore does NOT elevate permissions or apply api_policies.
 const defaultHex=dstMgr.registry.listApis({query:'storage.local.write'})[0].hex;
 await dstMgr.restoreBackup(backupBytes);
 const modA=await dstStore.getModule('u-dst','bk-a');
 assert.deepEqual(modA.approvedPermissions,[]);
 assert.equal(modA.pendingPermissions.length,2);
 assert.equal(dstMgr.registry.listApis({query:'storage.local.write'})[0].hex,defaultHex);

 // Same-version fewer-files backup triggers VERSION_CONTENT_CONFLICT; overwriteSameVersion removes stale files.
 await dstStore.setApiPolicy('u-dst','storage.local.write',{policy:{R:'-',W:'-',X:'-',D:'-'},hex:'00',updatedAt:new Date().toISOString()});
 const richStore=createMemoryExtensionStorage();
 const richMgr=createExtensionManager({actorId:'u-rich',storage:richStore});
 await richMgr.init();
 await richMgr.installFromZip(mkMod('bk-a','1.0.0',[{path:'stale.txt',content:'old'}]),{approveInitialPermissions:false});
 await assert.rejects(()=>richMgr.restoreBackup(backupBytes),e=>e.code==='VERSION_CONTENT_CONFLICT');
 const forced=await richMgr.restoreBackup(backupBytes,{overwriteSameVersion:true,approveBackupPermissions:true,applyApiPolicies:true});
 assert.equal(forced.restored,2);
 const filesAfter=await richStore.getVersionFiles('u-rich','bk-a','1.0.0');
 assert.equal(filesAfter.has('stale.txt'),false);
 assert.deepEqual((await richStore.getModule('u-rich','bk-a')).approvedPermissions,['extension.self.info','storage.local.write']);
 assert.equal(richMgr.registry.listApis({query:'storage.local.write'})[0].hex,'04');

 // Fault-injected module #2 rollback leaves module #1 untouched.
 const faultStore=createMemoryExtensionStorage({
  beforeBatchItem:(_item,idx)=>{if(idx===1)throw Object.assign(new Error('Disk full'),{code:'STORAGE_QUOTA_EXCEEDED'});},
 });
 const faultMgr=createExtensionManager({actorId:'u-fault',storage:faultStore});
 await faultMgr.init();
 await assert.rejects(()=>faultMgr.restoreBackup(backupBytes),e=>e.code==='STORAGE_QUOTA_EXCEEDED');
 assert.equal((await faultStore.listModules('u-fault')).length,0);

 // Tampered SHA-256 rejected.
 const tamperedView=new DataView(backupBytes.buffer,backupBytes.byteOffset,backupBytes.byteLength);
 let eocd=-1;
 for(let i=backupBytes.byteLength-22;i>=0;i--)if(tamperedView.getUint32(i,true)===0x06054b50){eocd=i;break;}
 const cdOff=tamperedView.getUint32(eocd+16,true);
 const locOff=tamperedView.getUint32(cdOff+42,true);
 const lStart=locOff+30+tamperedView.getUint16(locOff+26,true)+tamperedView.getUint16(locOff+28,true);
 const uncomp=tamperedView.getUint32(cdOff+24,true);
 const parsedJson=JSON.parse(new TextDecoder().decode(backupBytes.subarray(lStart,lStart+uncomp)));
 parsedJson.modules[0].versions[0].files[0].sha256='0'.repeat(64);
 const tamperedZip=makeZip([{path:'extension-backup.json',content:JSON.stringify(parsedJson)}]);
 await assert.rejects(()=>dstMgr.restoreBackup(tamperedZip),e=>e.code==='BACKUP_INTEGRITY_MISMATCH');

 srcMgr.dispose();dstMgr.dispose();richMgr.dispose();faultMgr.dispose();
});

test('Hardening: mutating timeout fencing, LATE_COMMITTED, idempotent replay, headless bridge limits, and audit hygiene (PRD-04, 05, 19, 28)',async()=>{
 const store=createMemoryExtensionStorage();
 const audits=[];
 let slowRuns=0;
 let idemRuns=0;
 const registry=createApiRegistry({storage:store,actorId:'u-op',audit:e=>audits.push(e)});
 registry.register({
  id:'test.slow.write',version:'1.0.0',providerId:'test',component:'Test',operations:['W'],defaultPolicy:'04',timeoutMs:30,
  inputSchema:{type:'object',required:['secret'],properties:{secret:{type:'string',minLength:2}}},
  handler:async()=>{slowRuns++;await new Promise(r=>setTimeout(r,70));return {done:true};},
 });
 registry.register({
  id:'test.idem.write',version:'1.0.0',providerId:'test',component:'Test',operations:['W'],defaultPolicy:'04',
  handler:async()=>{idemRuns++;return {run:idemRuns};},
 });
 // Reject unsupported schema keywords.
 assert.ok(SUPPORTED_SCHEMA_KEYWORDS.includes('minLength'));
 assert.throws(()=>registry.register({id:'test.bad.schema',version:'1.0.0',providerId:'test',component:'Test',operations:['R'],inputSchema:{oneOf:[{type:'string'}]}}),e=>e.code==='UNSUPPORTED_SCHEMA_KEYWORD');
 // minLength enforced.
 await assert.rejects(()=>registry.dispatch('test.slow.write',{secret:'x'},{internal:false}),e=>e.code==='INVALID_REQUEST');

 // Mutating timeout produces UNKNOWN_OUTCOME and then transitions to LATE_COMMITTED.
 await assert.rejects(
  ()=>registry.dispatch('test.slow.write',{secret:'TOP_SECRET_VALUE'},{operationId:'op-slow-1'}),
  e=>e.code==='API_TIMEOUT'&&e.outcome==='UNKNOWN_OUTCOME'&&e.operationId==='op-slow-1',
 );
 await new Promise(r=>setTimeout(r,90));
 assert.equal(registry.getOperationStatus(null,'test.slow.write','op-slow-1')?.status,'LATE_COMMITTED');
 assert.ok(audits.some(e=>e.event_type==='EXT_API_LATE_COMPLETION'));
 assert.equal(slowRuns,1);
 // Audit log must never contain raw payload secret.
 assert.equal(JSON.stringify(audits).includes('TOP_SECRET_VALUE'),false);

 // Idempotent replay returns cached result without invoking handler again.
 const r1=await registry.dispatch('test.idem.write',{},{operationId:'op-idem-1'});
 const r2=await registry.dispatch('test.idem.write',{},{operationId:'op-idem-1'});
 assert.deepEqual(r1,{run:1});
 assert.deepEqual(r2,{run:1});
 assert.equal(idemRuns,1);

 // Headless CLI/Service payload & concurrency limits.
 unregisterExtensionCommands('lim-ext');
 const mgr=createExtensionManager({
  actorId:'u-lim',storage:store,
  limits:{...EXTENSION_POLICY,maxBridgePayloadBytes:64,maxConcurrentBridgeCalls:2},
  headlessExecutor:async({callKind,api})=>{
   if(callKind==='cli'){
    return api.invoke('storage.local.write',{key:'k',value:'x'.repeat(200)});
   }
   const p=[1,2,3].map(()=>api.invoke('extension.self.info',{}));
   return Promise.all(p);
  },
 });
 await mgr.init();
 await mgr.registry.setApiPolicy('storage.local.write','04');
 await mgr.installFromFiles([
  {path:'manifest.json',bytes:encoder.encode(JSON.stringify({
   schema_version:1,id:'lim-ext',name:'Lim',version:'1.0.0',
   permissions:['extension.self.info','storage.local.write'],
   capabilities:{cli:[{action:'big',handler:'h.mjs'}],services:[{name:'lim.conc',handler:'h.mjs'}]},
  }))},
  {path:'h.mjs',bytes:encoder.encode('export default async()=>({});')},
 ],{approveInitialPermissions:true});
 await assert.rejects(()=>mgr.invokeCli({moduleId:'lim-ext',extAction:'big',args:{}}),e=>e.code==='PAYLOAD_TOO_LARGE');
 await assert.rejects(()=>mgr.invokeService('lim.conc',{}),e=>e.code==='TOO_MANY_CONCURRENT_CALLS');
 mgr.dispose();
});

test('Hardening: reverse-dependency guard, cascade disable, rollback pendingPermissions, bundler edge cases, and classifyStorageError (PRD-22..27)',async()=>{
 const store=createMemoryExtensionStorage();
 const mgr=createExtensionManager({actorId:'u-dep',storage:store,broadcastChannelFactory:()=>null});
 try{
  await mgr.init();
  const mkBase=(ver,perms=['extension.self.info'])=>makeZip([
   {path:'manifest.json',content:JSON.stringify({
    schema_version:1,id:'base-ext',name:'Base',version:ver,permissions:perms,
    capabilities:{services:[{name:'base.svc',handler:'s.mjs'}]},
   })},
   {path:'s.mjs',content:'export default async()=>({});'},
  ]);
  const depZip=makeZip([
   {path:'manifest.json',content:JSON.stringify({
    schema_version:1,id:'dep-ext',name:'Dep',version:'1.0.0',
    dependencies:{'base-ext':'^2.0.0'},
    capabilities:{services:[{name:'dep.svc',handler:'s.mjs'}]},
   })},
   {path:'s.mjs',content:'export default async()=>({});'},
  ]);
  await mgr.installFromZip(mkBase('1.0.0',['extension.self.info','storage.local.read']),{approveInitialPermissions:false});
  await mgr.installFromZip(mkBase('2.0.0',['extension.self.info']),{approveAddedPermissions:false});
  await mgr.installFromZip(depZip);

  await assert.rejects(()=>mgr.disableModule('base-ext'),e=>e.code==='DEPENDENT_MODULE_ACTIVE');
  await assert.rejects(()=>mgr.pauseModule('base-ext'),e=>e.code==='DEPENDENT_MODULE_ACTIVE');
  await assert.rejects(()=>mgr.uninstallModule('base-ext'),e=>e.code==='DEPENDENT_MODULE_ACTIVE');
  await assert.rejects(()=>mgr.rollbackModule('base-ext'),e=>e.code==='REVERSE_DEPENDENCY_CONFLICT');

  // Cascade disable disables dependent first, then base.
  await mgr.disableModule('base-ext',{cascade:true});
  assert.equal((await store.getModule('u-dep','dep-ext')).enabled,false);
  assert.equal((await store.getModule('u-dep','base-ext')).enabled,false);

  // Rollback preserves pendingPermissions for v1.0.0 permissions not approved.
  await mgr.enableModule('base-ext');
  const rolled=await mgr.rollbackModule('base-ext');
  assert.equal(rolled.activeVersion,'1.0.0');
  assert.deepEqual(rolled.pendingPermissions,['extension.self.info','storage.local.read']);

  // Bundler edge cases: inline style URL, unquoted img src, external srcset strip, HTML comment preservation, uppercase HEAD, </script> in external module src, relative ES module import, external import block.
  const pngBytes=new Uint8Array([137,80,78,71]);
  const filesMap=new Map([
   ['index.html',{path:'index.html',mime:'text/html',size:0,bytes:encoder.encode('<!doctype html><HTML><HEAD><style>.bg{background:url(img.png)}</style></HEAD><body><!-- <script src="https://evil.example/cmt.js"></script> --><img src=img.png srcset="https://evil.example/x.png 2x, img.png 1x"><script type="module" src="./entry.js"></script></body></HTML>')}],
   ['entry.js',{path:'entry.js',mime:'text/javascript',size:0,bytes:encoder.encode('import {val} from "./helper.js";console.log(val,"</script>");')}],
   ['img.png',{path:'img.png',mime:'image/png',size:4,bytes:pngBytes}],
   ['helper.js',{path:'helper.js',mime:'text/javascript',size:20,bytes:encoder.encode('export const val=42;')}],
  ]);
  const htmlOut=bundleExtensionUiHtml({manifest:{id:'b',version:'1.0.0',capabilities:{sidebar:{entry:'index.html'}}},filesMap,session:'s1'});
  assert.ok(htmlOut.includes('<!-- <script src="https://evil.example/cmt.js"></script> -->'));
  assert.ok(htmlOut.includes('background:url("data:image/png;base64,'));
  assert.ok(!htmlOut.includes('https://evil.example/x.png'));
  assert.ok(htmlOut.includes('data:text/javascript;base64,'));
  assert.ok(htmlOut.includes('ClusterExtension'));
  assert.ok(htmlOut.includes('<\\/script>'));

  // Inline <script type="module"> relative import rewriting also works.
  const inlineFilesMap=new Map([
   ['index.html',{path:'index.html',mime:'text/html',size:0,bytes:encoder.encode('<!doctype html><html><head></head><body><script type="module">import {val} from "./helper.js";console.log(val);</script></body></html>')}],
   ['helper.js',{path:'helper.js',mime:'text/javascript',size:20,bytes:encoder.encode('export const val=42;')}],
  ]);
  const inlineOut=bundleExtensionUiHtml({manifest:{id:'b',version:'1.0.0',capabilities:{sidebar:{entry:'index.html'}}},filesMap:inlineFilesMap,session:'s1b'});
  assert.ok(inlineOut.includes('data:text/javascript;base64,'));

  const extImpMap=new Map([
   ['cli.mjs',{path:'cli.mjs',mime:'text/javascript',size:40,bytes:encoder.encode('import "https://evil.example/mod.js";export default ()=>1;')}],
  ]);
  assert.throws(()=>bundleHeadlessRunnerHtml({manifest:{id:'b',version:'1.0.0'},filesMap:extImpMap,handlerPath:'cli.mjs',callKind:'cli',targetName:'x',session:'s2'}),e=>e.code==='EXTERNAL_IMPORT_BLOCKED');

  // Storage error classification.
  assert.equal(classifyStorageError(Object.assign(new Error('q'),{name:'QuotaExceededError'})),'STORAGE_QUOTA_EXCEEDED');
  assert.equal(classifyStorageError(Object.assign(new Error('s'),{name:'SecurityError'})),'STORAGE_ACCESS_DENIED');
  assert.equal(classifyStorageError(Object.assign(new Error('v'),{name:'VersionError'})),'STORAGE_VERSION_CONFLICT');
  assert.equal(classifyStorageError(Object.assign(new Error('a'),{name:'AbortError'})),'STORAGE_TX_ABORTED');
  assert.equal(classifyStorageError(Object.assign(new Error('x'),{code:'VERSION_CAS_CONFLICT'})),'VERSION_CAS_CONFLICT');
  assert.equal(classifyStorageError(new Error('other')),'STORAGE_UNAVAILABLE');
 }finally{
  mgr.dispose();
 }
});

test('full permission overrides ordinary granted module policies, never grants APIs or skips explicit consent',async()=>{
 let mode={enabled:false,revision:0},consents=0,reads=0;
 const registry=createApiRegistry({actorId:'actor',getPermissionMode:async()=>mode,authorize:async()=>{consents++;return false}});
 registerCoreExtensionApis(registry,{storageRead:async()=>{reads++;return {value:1}}});
 registry.register({id:'ai.task.submit',version:'1.1.0',providerId:'core',component:'AI',operations:['X'],requiresConsent:true,defaultPolicy:'02',handler:async()=>{throw Error('MUST_NOT_SUBMIT')}});
 await registry.setApiPolicy('storage.local.read','00');
 const ctx={actorId:'actor',moduleId:'fixture.a',grantedApis:['storage.local.read','ai.task.submit']};
 await assert.rejects(()=>registry.dispatch('storage.local.read',{key:'x'},ctx),{code:'PERMISSION_DENIED'});
 mode={enabled:true,revision:1};
 assert.equal((await registry.dispatch('storage.local.read',{key:'x'},ctx)).value,1);
 await assert.rejects(()=>registry.dispatch('storage.local.read',{key:'x'},{...ctx,grantedApis:[]}),{code:'MODULE_PERMISSION_NOT_GRANTED'});
 await assert.rejects(()=>registry.dispatch('ai.task.submit',{},ctx),{code:'PERMISSION_DENIED'});
 assert.equal(consents,1);
 mode={enabled:false,revision:2};
 await assert.rejects(()=>registry.dispatch('storage.local.read',{key:'x'},ctx),{code:'PERMISSION_DENIED'});
 assert.equal(reads,1);
});

test('Viewer APIs use distinct read/edit grants and preserve consent in full-permission mode',async()=>{
 let full=false,revision=1,approved=true,consents=0,saves=0,verifyEdit;
 const registry=createApiRegistry({
  getPermissionMode:()=>({enabled:full,revision}),
  authorize:async()=>{consents++;return approved;},
 });
 registerCoreExtensionApis(registry,{viewer:async(api,{resourceId},ctx)=>{
  assert.equal(api,'viewer.edit');
  assert.equal(resourceId,'folder');
  assert.equal(ctx.fullPermission,full);
  verifyEdit=ctx.revalidateAccess;
  saves++;
  return {sessionId:'fixture',viewerId:'text',editable:true};
 }});
 const scope={moduleId:'fixture.viewer',grantedApis:['viewer.open','viewer.edit']};
 const edit=()=>registry.dispatch('viewer.edit',{resourceId:'folder'},scope);
 await assert.rejects(edit,{code:'PERMISSION_DENIED'});
 full=true;revision++;
 await assert.rejects(registry.dispatch('viewer.edit',{resourceId:'folder'},{...scope,grantedApis:['viewer.open']}),{code:'MODULE_PERMISSION_NOT_GRANTED'});
 approved=false;
 await assert.rejects(edit,{code:'PERMISSION_DENIED'});
 approved=true;
 assert.deepEqual(await edit(),{sessionId:'fixture',viewerId:'text',editable:true});
 await verifyEdit();
 full=false;revision++;
 await assert.rejects(verifyEdit(),{code:'POLICY_CHANGED'});
 await registry.setApiPolicy('viewer.edit','40');
 assert.equal((await edit()).editable,true);
 assert.equal(saves,2);
 assert.equal(consents,3);
});
