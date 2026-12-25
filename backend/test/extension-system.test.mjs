import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {makeWorker} from '../src/index.mjs';
import {EXTENSION_ASSET_PATHS} from '../src/extension-assets.mjs';
import {EXTENSION_POLICY} from '../../modules/core/ai-main-core.mjs';
import {createApiRegistry,registerCoreExtensionApis} from '../../modules/extensions/api-registry.mjs';
import {parseZipArchive,readFolderEntries} from '../../modules/extensions/zip-reader.mjs';
import {validateExtensionManifest} from '../../modules/extensions/manifest.mjs';
import {createMemoryExtensionStorage} from '../../modules/extensions/storage.mjs';
import {bundleExtensionUiHtml} from '../../modules/extensions/bundler.mjs';
import {createExtensionManager} from '../../modules/extensions/runtime.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {parse,getExtensionCommands,unregisterExtensionCommands} from '../../modules/command-core/registry.mjs';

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
 const cliOut=await core.execute('ext combo-ext echo --text hello');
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
