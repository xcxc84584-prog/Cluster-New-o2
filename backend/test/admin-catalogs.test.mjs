import test from 'node:test';
import assert from 'node:assert/strict';
import {createParameterRegistry,createProviderRegistry,normalizeCatalogIcon} from '../src/plugins/admin-catalogs.mjs';
import {adminCatalogOperation,adminCatalogsFor} from '../src/plugins/admin-catalog-api.mjs';
import {recordChatProviderObservation} from '../src/plugins/chat-admin-registration.mjs';
import {makeWorker} from '../src/index.mjs';

function memory(){
 let state={revision:'0',values:{}};
 return {read:async()=>structuredClone(state),write:async(revision,values)=>{
  if(revision!==state.revision)return null;
  state={revision:String(BigInt(revision)+1n),values:structuredClone(values)};return state.revision;
 }};
}
const limit={id:'fixture.limit',name:'Limit',type:'integer',currentValue:2,defaultValue:2,mutable:true,exportable:true,validation:{min:1,max:8}};
const config=()=>{const storage=memory(),registry=createParameterRegistry({persistence:storage});const owner=registry.forModule('fixture');
 owner.registerParameters([limit,{id:'fixture.secret',name:'Protected',type:'string',sensitive:true,mutable:true,exportable:true,currentValue:'secret-canary',defaultValue:'default-canary'}]);
 return {storage,registry,owner};
};

test('provider registry maintains ownership, hierarchy, null versus zero, safe icons and subscriptions',()=>{
 const registry=createProviderRegistry(),one=registry.forModule('one'),two=registry.forModule('two'),events=[];
 const off=registry.subscribe(event=>events.push(event));
 one.registerProvider({id:'provider',name:{en:'Fixture'},icon:{kind:'system',name:'provider'}});
 assert.throws(()=>two.registerProvider({id:'provider',name:'Other'}),{code:'CATALOG_DUPLICATE'});
 assert.throws(()=>two.registerService('unknown',{id:'srv',name:'Service'}),{code:'CATALOG_PARENT'});
 two.registerService('provider',{id:'srv',name:'Service',metrics:[{id:'rps',name:'Requests',value:0},{id:'delay',name:'Delay'}]});
 assert.throws(()=>one.updateService('srv',{name:'Other'}),{code:'CATALOG_OWNER'});
 assert.throws(()=>one.unregisterProvider('provider'),{code:'CATALOG_PARENT_IN_USE'});
 assert.throws(()=>normalizeCatalogIcon({kind:'svg',paths:[{d:'M 1 2',fill:'url(https://unexpected.test)'}]}),{code:'CATALOG_ICON_INVALID'});
 assert.throws(()=>normalizeCatalogIcon({kind:'asset',path:'https://unexpected.test/logo.svg'}),{code:'CATALOG_ICON_INVALID'});
 assert.deepEqual(normalizeCatalogIcon({kind:'svg',paths:[{d:'M1 2L3 4Z',fill:'#123abc'}]}).paths[0].fill,'#123abc');
 assert.equal(registry.listProviders()[0].status,'UNKNOWN');
 assert.deepEqual(registry.getService('srv').metrics.map(m=>m.value),[null,0]);
 two.updateStatus('service','srv','HEALTHY');two.updateIcon('service','srv',null);
 off();two.unregisterService('srv');one.unregisterProvider('provider');
 assert.equal(events.length,4);assert.deepEqual(registry.listProviders(),[]);
});

test('parameter mutations validate atomically with CAS, redaction, defaults, compatibility and export',async()=>{
 const {storage,registry,owner}=config();
 const other=registry.forModule('other');
 assert.throws(()=>other.unregisterParameter(limit.id),{code:'CATALOG_OWNER'});
 assert.throws(()=>owner.registerParameters([{...limit,id:'fixture.new'},limit]),{code:'CATALOG_DUPLICATE'});
 const document={version:1,items:[{id:limit.id,type:'integer',value:5}]};
 owner.registerCompatibility(get=>get('fixture.limit')!==7);
 const snapshot=await registry.listParameters();
 assert.equal(snapshot.items.length,2);assert(!JSON.stringify(snapshot).includes('canary'));
 const events=[];registry.subscribe(event=>events.push(event));
 const bad={version:1,items:[...document.items,{id:'unknown',type:'integer',value:2}]};
 assert.deepEqual((await registry.validateImport(bad)).issues,[{index:1,code:'PARAMETER_UNKNOWN'}]);
 await assert.rejects(registry.importParameters(bad,snapshot.revision),{code:'PARAMETER_VALIDATION'});
 assert.equal((await storage.read()).revision,'0');
 await assert.rejects(registry.setValue({...document.items[0],value:7},'0'),{code:'PARAMETER_VALIDATION'});
 assert.equal((await registry.importParameters(document,'0')).revision,'1');
 assert.equal(await owner.getValue(limit.id),5);
 assert.equal((await registry.exportParameters()).items[0].value,5);
 assert(!JSON.stringify(await registry.exportParameters()).includes('secret'));
 const competing=await Promise.allSettled([registry.resetParameter(limit.id,'1'),registry.resetParameter(limit.id,'1')]);
 assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);
 assert.equal(await owner.getValue(limit.id),2);
 await assert.rejects(registry.setValue({id:'fixture.secret',type:'string',value:'modify'},'2'),{code:'PARAMETER_VALIDATION'});
 assert.deepEqual(await registry.previewReset(),{revision:'2',count:1,skipped:1});
 assert.equal(events.length,2);
});

test('admin catalog routes enforce live session and origin, expose no registration or protected values, and audit writes',async()=>{
 const sessions=new Set(),events=[],{registry}=config();
 const providers=createProviderRegistry(),origin='https://worker.test',password='fixture-admin-password';
 const admin={admit:async()=>true,issue:async key=>(sessions.add(key),true),valid:async key=>sessions.has(key),revoke:async key=>sessions.delete(key)};
 const worker=makeWorker(()=>({admin,recordSystemEvent:async event=>events.push(event)}),undefined,undefined,()=>({providers,parameters:registry}));
 const env={O2_ENABLED:'1',O2_ORIGIN:origin,O2_FLOW_KEY:'a1'.repeat(32),DATABASE_PASSWORD:password,O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',O2_DATABASE_URL:'postgresql://fixture:fake@db00.neon.tech/fixture',ASSETS:{fetch:async()=>new Response('fixture')}};
 const call=(action,body={},cookie='',site=origin)=>worker.fetch(new Request(origin+'/api/v1/database/'+action,{method:'POST',headers:{Origin:site,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 assert.equal((await call('provider-list')).status,401);
 const login=await call('login',{password});assert.equal(login.status,200);
 const cookie=login.headers.get('Set-Cookie').split(';')[0];
 assert.equal((await call('parameter-list',{},cookie,'https://other.test')).status,403);
 assert.equal((await call('provider-register',{},cookie)).status,404);
 const response=await call('parameter-list',{},cookie);
 assert.equal(response.status,200);assert(!JSON.stringify((await response.json()).output).includes('canary'));
 const write=await call('parameter-set',{revision:'0',item:{id:limit.id,type:'integer',value:4}},cookie);
 assert.equal(write.status,200);
 const conflict=await call('parameter-set',{revision:'0',item:{id:limit.id,type:'integer',value:6}},cookie);
 assert.equal(conflict.status,409);
 await call('logout',{},cookie);
 assert.equal((await call('parameter-list',{},cookie)).status,401);
 assert(events.some(event=>event.event_type==='PARAMETERS_SET'&&event.status==='SUCCESS'));
 assert(!JSON.stringify(events).includes('canary'));
});

test('provider list and detail read persisted Chat counters from another catalog instance',async()=>{
 const rows=new Map();
 const repository={
  async recordProviderMetric(input){
   const row=rows.get(input.serviceId)??{serviceId:input.serviceId,requests:0,errors:0,windowStartedAt:10,updatedAt:20};
   rows.set(input.serviceId,{...row,requests:row.requests+1,errors:row.errors+Number(!input.ok)});
  },
 };
 const plugin=()=>({chatAiStore:()=>({listProviderMetrics:async()=>[...rows.values()]})});
 const env={CHAT_DB02_ENABLED:'1'};
 const writer=adminCatalogsFor(env,plugin);
 const reader=adminCatalogsFor({...env},plugin);
 await recordChatProviderObservation(env,{serviceId:'openai.responses',ok:true,catalogs:writer,repository});
 await recordChatProviderObservation(env,{serviceId:'openai.responses',ok:false,catalogs:writer,repository});
 assert.equal(reader.providers.getService('openai.responses').metrics.find(metric=>metric.id==='success_count').value,null);
 const list=await adminCatalogOperation('provider-list').run(reader,{});
 const service=list.items.find(item=>item.id==='openai').services.find(item=>item.id==='openai.responses');
 assert.equal(service.metrics.find(metric=>metric.id==='latency_ms').value,null);
 assert.equal(service.metrics.find(metric=>metric.id==='success_count').value,1);
 const {item}=await adminCatalogOperation('provider-detail').run(reader,{kind:'service',id:service.id});
 assert.equal(item.metrics.find(metric=>metric.id==='error_count').value,1);
 const detail=await adminCatalogOperation('provider-detail').run(reader,{kind:'provider',id:'openai'});
 assert.deepEqual(detail.item,reader.providers.getProvider('openai'));
});

test('trusted MainCore provider and parameter catalog reports only configured or unobserved actual services', async () => {
 const storage=memory(),plugin=()=>({adminParameterStore:()=>storage});
 const env={O2_ENABLED:'1',O2_ORIGIN:'https://worker.test',O2_FLOW_KEY:'a1'.repeat(32),
   O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'secret-canary',
   O2_DATABASE_URL:'postgresql://fixture:db-secret@db00.neon.tech/fixture',
   CHAT_WORKERS_AI_ENABLED:'1',AI:{run:async()=>{throw Error('must not call provider');}},
   DATABASE_PASSWORD:'fixture-admin-password',ASSETS:{fetch:async()=>new Response('fixture')}};
 const sessions=new Set();
 const admin={admit:async()=>true,issue:async key=>(sessions.add(key),true),valid:async key=>sessions.has(key),revoke:async key=>sessions.delete(key)};
 const worker=makeWorker(()=>({admin,recordSystemEvent:async()=>{}}),undefined,plugin);
 const call=async(action,body={},cookie='')=>worker.fetch(new Request(env.O2_ORIGIN+'/api/v1/database/'+action,{method:'POST',headers:{Origin:env.O2_ORIGIN,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 const login=await call('login',{password:env.DATABASE_PASSWORD});assert.equal(login.status,200);
 const cookie=login.headers.get('Set-Cookie').split(';')[0];
 const query=async(action,body={})=>{const response=await call(action,body,cookie);assert.equal(response.status,200);return (await response.json()).output;};
 const catalog=adminCatalogsFor(env,plugin),providers=(await query('provider-list')).items;
 const services=providers.flatMap(p=>p.services);
 assert.equal(services.find(s=>s.id==='google.oauth').status,'UNKNOWN');
 for(const id of ['browser.native_fs','browser.indexeddb','browser.web_locks','browser.wps','cluster.db_gateway','cluster.db02_authority','windows.powershell','cluster.lps_relay','browser.viewer']){
  const s=services.find(s=>s.id===id);assert.ok(s,id);assert(s.metrics.every(m=>m.value===null));
 }
 assert.equal(services.find(s=>s.id==='cloudflare.workers_ai').status,'DISABLED');
 assert.equal(catalog.providers.getService('cloudflare.workers_ai').metadata.bindingConfigured,true);
 assert.equal(catalog.providers.getService('cloudflare.workers_ai').metadata.productionRoute,false);
 assert.equal(new Set(services.map(s=>s.id)).size,services.length);
 const params=await query('parameter-list');
 const byId=id=>params.items.find(p=>p.id===id);
 assert.equal(byId('core.identity.visitor_ttl_seconds').currentValue,7*86400);
 assert.equal(byId('core.wps.command_bytes_ceiling_mib').currentValue,64);
 assert.equal(byId('core.wps.stream_chunk_bytes').currentValue,2**20);
 assert.equal(byId('core.identity.visitor_ttl_seconds').mutable,false);
 assert.equal(byId('core.viewer.extension_edit_ceiling').currentValue,2**21);
 assert.equal(byId('core.lps.heartbeat_stale_seconds').mutable,false);
 assert.equal(byId('core.database.queue_depth').currentValue,128);
 assert.equal(byId('core.database.scheduler_enabled').currentValue,false);
 assert.equal(byId('core.database.scheduler_enabled').mutable,false);
 assert.equal((await query('provider-detail',{kind:'service',id:'anthropic.native_search'})).item.status,'UNCONFIGURED');
 assert.equal((await query('provider-probe-intent')).item.status,'UNCONFIGURED');
 assert(!JSON.stringify({providers,params,detail:await query('provider-detail',{kind:'service',id:'google.oauth'})}).includes('secret-canary'));
 assert(!JSON.stringify({providers,params,detail:await query('provider-detail',{kind:'service',id:'cluster.db_gateway'})}).includes('db-secret'));
});
