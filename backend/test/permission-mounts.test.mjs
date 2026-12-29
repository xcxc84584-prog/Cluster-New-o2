import test from 'node:test';
import assert from 'node:assert/strict';
import {createMountRegistry} from '../../modules/permission-registry/mounts.mjs';
test('metadata only, batch progress reflects real results, scoped memory',async()=>{
 const map=new Map(),store={
 list:actor=>[...map.values()].filter(r=>r.actor===actor).map(r=>({...r})),
 put:r=>map.set(JSON.stringify([r.actor,r.id]),{...r}),
 remove:(a,id)=>map.delete(JSON.stringify([a,id]))
 };
 let n=0;
 const make=(name,result)=>({name,kind:'file',queryPermission:async()=> 'prompt',
  requestPermission:async()=>result,isSameEntry:async h=>h.name===name,
  getFile(){throw new Error('MUST_NOT_READ');}});
 const a=createMountRegistry({store,actorId:'a',newId:()=>String(++n)});
 const b=createMountRegistry({store,actorId:'b'});
 const first=await a.mount(make('ok','granted'));
 assert.equal('handle' in first,false);
 assert.equal((await a.mount(make('ok','granted'))).id,first.id);
 await a.mount(make('lost','denied'));
 const progress=[];
 const done=await a.recover(null,p=>progress.push(p));
 assert.deepEqual(done,{total:2,completed:2,success:1,failed:1});
 assert.deepEqual(progress.map(p=>p.completed),[0,1,2]);
 assert.deepEqual((await a.list()).map(r=>r.state),['granted','lost']);
 assert.equal((await b.list()).length,0);
 a.dispose();
 await assert.rejects(a.list(),/REGISTRY_UNAVAILABLE/);
 assert.equal(map.size,2);
});

test('child listing returns entry metadata, not file handles or contents',async()=>{
 const map=new Map(),store={list:a=>[...map.values()].filter(r=>r.actor===a),put:r=>map.set(r.id,r)};
 const file={kind:'file',name:'child',getFile(){throw new Error('MUST_NOT_READ');}};
 const dir={kind:'directory',name:'root',queryPermission:async()=> 'granted',isSameEntry:async()=>false,async *entries(){yield ['child',file];}};
 const r=createMountRegistry({store,actorId:'a',newId:()=> 'root'});
 await r.mount(dir);
 const children=await r.children('root');
 assert.equal(children[0].name,'child');
 assert.equal(children[0].kind,'file');
 assert.equal('handle' in children[0],false);
});

test('automatic recovery tries pending handles, preserves blocked ones, excludes lost and other actors',async()=>{
 const list=[
  ['a','remembered','recover','granted'],
  ['a','blocked','recover','SecurityError'],
  ['a','denied','recover','denied'],
  ['a','missing','recover','NotFoundError'],
  ['a','lost','lost','granted'],
  ['b','other','recover','granted']
 ].map(([actor,id,state,result])=>({actor,id,state,kind:'file',name:id,handle:{
   queryPermission:async()=> 'prompt',
   requestPermission:async()=>{attempts.push(id);if(result.endsWith('Error'))throw Object.assign(new Error(result),{name:result});return result;}
 }}));
 const attempts=[];
 const store={list:a=>list.filter(r=>r.actor===a),put:()=>{}};
 const registry=createMountRegistry({store,actorId:'a'});
 const result=await registry.recover(null,()=>{},{automatic:true});
 assert.deepEqual(attempts,['remembered','blocked','denied','missing']);
 assert.deepEqual(result,{total:4,completed:4,success:1,failed:3});
 assert.deepEqual((await registry.list()).map(r=>r.state),['granted','recover','recover','lost','lost']);
 await registry.recover(['denied']);
 assert.equal(list.find(r=>r.id==='denied').state,'lost');
});

test('live handle survives durable-store clones, background probes and a later native grant change',async()=>{
 let saved,foreground=true,mode='granted',writes=0,release;
 const original={kind:'file',name:'live.txt',isSameEntry:async()=>false,
   queryPermission:async()=>{if(release){await new Promise(r=>release=r);}return mode;},
   requestPermission:async()=>mode};
 // Mimic a fresh structured clone whose native grant is not attached to the live handle.
 const clone={...original,queryPermission:async()=> 'prompt'};
 const store={
   list:()=>saved?[{...saved,handle:clone}]:[],
   put:r=>{saved={...r};writes++;},
   updateState:(actor,id,revision,state)=>{if(!saved||saved.handleRevision!==revision)return false;saved.state=state;writes++;return true;}
 };
 const registry=createMountRegistry({store,actorId:'a',newId:()=> 'root'});
 await registry.mount(original);
 assert.equal((await registry.refresh())[0].state,'granted');
 assert.equal(writes,1);
 mode='prompt';release=true;
 const inFlight=registry.refresh({shouldContinue:()=>foreground});
 while(typeof release!=='function')await new Promise(r=>setImmediate(r));
 foreground=false;const finish=release;release=null;finish();
 assert.equal((await inFlight)[0].state,'granted');
 assert.equal(writes,1);
 foreground=true;
 assert.equal((await registry.refresh())[0].state,'recover');
 mode='granted';
 assert.equal((await registry.recover(null,()=>{},{automatic:true})).success,1);
 assert.equal((await registry.list())[0].state,'granted');
 // A different explicit re-mount revision invalidates the retained native handle.
 saved={...saved,handleRevision:'replacement'};
 assert.equal((await registry.refresh())[0].state,'recover');
 registry.dispose();
});

test('manual recovery blocked by activation is retryable, not a lost file',async()=>{
 const row={actor:'a',id:'file',name:'file',kind:'file',state:'recover',handle:{
   queryPermission:async()=> 'prompt',
   requestPermission:async()=>{throw Object.assign(new Error('gesture required'),{name:'SecurityError'});}
 }};
 const registry=createMountRegistry({store:{list:()=>[row],put:()=>{}},actorId:'a'});
 assert.equal((await registry.recover(null)).failed,1);
 assert.equal((await registry.list())[0].state,'recover');
});

test('mount capability reads use the actor and resource key and retire revoked handles',async()=>{
 const original={kind:'directory'},replacement={kind:'directory'};
 const requests=[];
 let row={actor:'owner',id:'mount',handle:original,handleRevision:'r1',kind:'directory',state:'granted'};
 const store={
  async list(){assert.fail('capability lookup must not enumerate mounts');},
  async get(actor,id){requests.push([actor,id]);return row?.actor===actor&&row.id===id?{...row}:undefined;},
 };
 const owner=createMountRegistry({store,actorId:'owner'});
 const other=createMountRegistry({store,actorId:'other'});
 assert.equal((await owner.capability('mount')).handle,original);
 row={...row,handle:{kind:'directory'}};
 assert.equal((await owner.capability('mount')).handle,original);
 row={...row,handle:replacement,handleRevision:'r2'};
 assert.equal((await owner.capability('mount')).handle,replacement);
 await assert.rejects(other.capability('mount'),{message:'MOUNT_LOST'});
 row=undefined;
 await assert.rejects(owner.capability('mount'),{message:'MOUNT_LOST'});
 assert.throws(()=>owner.requestWrite('mount'),{message:'MOUNT_LOST'});
 assert.deepEqual(requests,[['owner','mount'],['owner','mount'],['owner','mount'],['other','mount'],['owner','mount']]);
});

test('module mount metadata is bounded, actor scoped and rechecks native and logical grants',async()=>{
 const {listAuthorizedMountMetadata}=await import('../../modules/permission-registry/mounts.mjs');
 const {createApiRegistry,registerCoreExtensionApis}=await import('../../modules/extensions/api-registry.mjs');
 const {createMemoryExtensionStorage}=await import('../../modules/extensions/storage.mjs');
 const rows=['a','b','c','d','e','f'].map(id=>({id,name:'name-'+id,kind:'directory',state:id==='f'?'recover':'granted'}));
 const policies=new Map(rows.map(r=>[r.id,{R:r.id==='b'?'Q':'A'}]));
 const rev=new Map(rows.map(r=>[r.id,1]));
 const probes=[];
 const mounts={list:async()=>rows,capability:async id=>({revision:rev.get(id),handle:{queryPermission:async()=>{
  probes.push(id);if(id==='c')return 'prompt';if(id==='d')rev.set(id,2);
  return 'granted';
 },requestPermission(){throw Error('MUST_NOT_PROMPT');}}})};
 const permissions={get:async id=>policies.get(id)};
 const adapter=(payload)=>listAuthorizedMountMetadata({mounts,permissions,payload});
 const registry=createApiRegistry({storage:createMemoryExtensionStorage(),actorId:'a',authorize:async()=>true});
 registerCoreExtensionApis(registry,{mountList:adapter});
 await registry.setApiPolicy('file.mount.list','08');
 const ctx={moduleId:'notes',grantedApis:['file.mount.list']};
 await assert.rejects(()=>registry.dispatch('file.mount.list',{}, {...ctx,grantedApis:[]}),e=>e.code==='MODULE_PERMISSION_NOT_GRANTED');
 const first=await registry.dispatch('file.mount.list',{limit:1},ctx);
 assert.deepEqual(first,{items:[{id:'a',name:'name-a',kind:'directory'}],nextCursor:'a'});
 assert.equal(probes.includes('b'),false);
 assert.equal(probes.includes('f'),false);
 // A stale native grant, replaced handle, QUERY policy and recover state
 // never enter the result, including on subsequent cursor pages.
 policies.set('d',{R:'D'});
 const second=await registry.dispatch('file.mount.list',{limit:1,cursor:first.nextCursor},ctx);
 assert.deepEqual(second,{items:[{id:'e',name:'name-e',kind:'directory'}],nextCursor:null});
 const controller=new AbortController();controller.abort();
 await assert.rejects(listAuthorizedMountMetadata({mounts,permissions,signal:controller.signal}),e=>e.code==='CANCELLED');
});

test('stale native directory handles do not poison new explicit mounts',async()=>{
 const rows=[{actor:'a',id:'old',name:'old',kind:'directory',state:'lost',handle:{name:'old'},handleRevision:'v1'}];
 const store={list:actor=>rows.filter(r=>r.actor===actor),put:r=>rows.push(r)};
 const handle={kind:'directory',name:'new',queryPermission:async()=> 'granted',isSameEntry:async()=>{throw new DOMException('missing','NotFoundError')}};
 const r=createMountRegistry({store,actorId:'a',newId:()=> 'new'});
 assert.equal((await r.mount(handle)).id,'new');assert.equal((await r.list()).length,2);
 assert.equal((await r.list()).find(x=>x.id==='old').state,'lost');
 r.dispose();
});
