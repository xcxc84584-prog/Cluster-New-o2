import test from 'node:test';
import assert from 'node:assert/strict';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';
import {bootstrapRegistry} from '../src/plugins/database/registry.mjs';
import {neonHealthAdapter} from '../src/plugins/database/provider.mjs';
import {adaptiveDeadline,probeBudget} from '../src/plugins/database/adaptive.mjs';

const url=(host,user='fixture')=>'postgresql://'+user+':not-real-secret@'+host+'.neon.tech/test';
const configured=()=>({O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-one'),DATABASE_URL_3:url('ep-two'),DATABASE_URL_4:url('ep-three')});
const admin={authorized:true};
test('bootstrap registry is independent and refuses known original/duplicate or invalid endpoints',()=>{
 const env=configured();env.DATABASE_URL_2=url('ep-main-pooler','other');env.DATABASE_URL_3=url('ep-three-pooler');env.DATABASE_URL_4=url('ep-three');
 assert.deepEqual(bootstrapRegistry(env).map(e=>e.configuration),['conflict','conflict','conflict']);
 assert.deepEqual(bootstrapRegistry({DATABASE_URL_3:'https://example.invalid'}).map(e=>e.configuration),['missing','invalid','missing']);
 assert.equal(bootstrapRegistry({...configured(),DATABASE_URL_2:url('ep-one')+'?sslmode=disable'})[0].configuration,'invalid');
 assert(!JSON.stringify(bootstrapRegistry(configured())).includes('not-real-secret'));
});
test('deny by default, attach lazily, exact role routing and safe public status',async()=>{
 const calls=[],env=configured();let t=100;
 const plugin=createDatabasePlugin(env,{now:()=>t,adapter:secret=>({health:async()=>{calls.push(secret);t+=8;}})});
 assert.equal(plugin.init(),'initialized');
 await assert.rejects(plugin.execute('overview',{},admin),{code:'DB_PLUGIN_NOT_READY'});
 assert.equal(plugin.start(),'started');assert.equal(plugin.start(),'started');
 await assert.rejects(plugin.execute('overview',{}),{code:'DB_PLUGIN_DENIED'});
 const overview=await plugin.execute('overview',{},admin);
 assert.equal(calls.length,0);assert.equal(overview.clusters.length,4);
 assert.equal(overview.clusters.find(cluster=>cluster.id==='DB00').role,'stateful');
 assert(overview.clusters.every(c=>c.nodes[0].health==='unknown'&&!c.nodes[0].schemaVerified));
 for(const body of [{node:'DB00-02'},{node:'DB01-01',sql:'SELECT 1'},{node:42}])
   await assert.rejects(plugin.execute('probe',body,admin),{code:'DB_PLUGIN_INVALID'});
 await assert.rejects(plugin.execute('constructor',{},admin),{code:'DB_PLUGIN_INVALID'});
 const result=await plugin.execute('probe',{node:'DB02-01'},admin);
 assert.deepEqual(calls,[env.DATABASE_URL_3]);assert.equal(result.health,'healthy');
 assert.equal(result.schemaVerified,false);assert.equal(result.lifecycle,'REGISTERED');
 assert(!JSON.stringify(result).includes('not-real-secret'));
 assert.equal((await plugin.execute('overview',{},admin)).clusters[1].nodes[0].health,'unknown');
 const metric=await plugin.execute('metrics',{metric:'latency',module:'health',cluster:'DB02',node:'DB02-01',from:0,to:200},admin);
 assert.deepEqual(metric.points,[{at:108,node:'DB02-01',value:8}]);assert.equal(metric.scope,'isolate');
 await assert.rejects(plugin.execute('metrics',{metric:'latency',module:'health',cluster:'DB03',node:'DB02-01',from:0,to:200},admin),{code:'DB_PLUGIN_INVALID'});
 await plugin.dispose();await assert.rejects(plugin.execute('overview',{},admin),{code:'DB_PLUGIN_NOT_READY'});
});
test('failed probes do not expose exceptions or silently fall back to another database',async()=>{
 const calls=[], env=configured();
 const plugin=createDatabasePlugin(env,{adapter:secret=>({health:async()=>{calls.push(secret);throw Error(secret)}})});
 plugin.start();
 const result=await plugin.execute('probe',{node:'DB03-01'},admin);
 assert.equal(result.health,'unavailable');assert.deepEqual(calls,[env.DATABASE_URL_4]);assert(!JSON.stringify(result).includes('not-real-secret'));
});
test('provider sends fixed parameterized read-only query and passes caller signal',async()=>{
 const controller=new AbortController();const adapter=neonHealthAdapter(url('ep-one'),connection=>{
  assert.equal(connection,url('ep-one'));
  return {query:async(sql,values,options)=>{assert.equal(sql,'SELECT 1 AS healthy');assert.deepEqual(values,[]);assert.equal(options.fetchOptions.signal,controller.signal);return [{healthy:1}];}};
 });
 await adapter.health(controller.signal);assert.equal(adapter.capabilities.write,false);assert.equal(adapter.capabilities.transaction,false);
});
test('learned deadline stays within resource ceiling and reflects tail observations; failure resets probe',()=>{
 const samples=[10,11,12,40].map(durationMs=>({ok:true,durationMs}));
 assert.equal(adaptiveDeadline([],300),300);assert.equal(adaptiveDeadline(samples,300),108);
 assert.equal(adaptiveDeadline(samples,50),50);assert.equal(adaptiveDeadline([...samples,{ok:false}],300),300);
 assert.equal(probeBudget({DATABASE_PLUGIN_PROBE_BUDGET_MS:'900'}),900);
 assert.equal(probeBudget({DATABASE_PLUGIN_PROBE_BUDGET_MS:'Infinity'}),null);
});
test('only one in-flight probe per node; drain prevents admission and awaits active work',async()=>{
 let release;const pending=new Promise(resolve=>release=resolve);
 const plugin=createDatabasePlugin(configured(),{adapter:()=>({health:()=>pending})});plugin.start();
 const first=plugin.execute('probe',{node:'DB01-01'},admin);
 await assert.rejects(plugin.execute('probe',{node:'DB01-01'},admin),{code:'DB_PLUGIN_BUSY'});
 const draining=plugin.drain();
 await assert.rejects(plugin.execute('probe',{node:'DB02-01'},admin),{code:'DB_PLUGIN_NOT_READY'});
 release();await first;await draining;await plugin.dispose();
});
test('missing configuration and invalid budget never create provider clients',async()=>{
 const adapter=()=>{throw Error('provider must not be called')};
 const plugin=createDatabasePlugin({DATABASE_URL_3:url('ep-two'),DATABASE_PLUGIN_PROBE_BUDGET_MS:'bad'},{adapter});plugin.start();
 assert.equal((await plugin.execute('probe',{node:'DB01-01'},admin)).configuration,'missing');
 await assert.rejects(plugin.execute('probe',{node:'DB02-01'},admin),{code:'DB_PLUGIN_POLICY_INVALID'});
});

test('schema verification requires the exact deployment identity, cluster, node and version; registry stays read only',async()=>{
 const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const candidate='33333333-3333-4333-8333-333333333333';
 const env={...configured(),DATABASE_PLUGIN_ID_DB02:id,DATABASE_PLUGIN_ID_DB01:other,
  DATABASE_URL_2_NODE_02:url('ep-candidate'),DATABASE_PLUGIN_ID_DB01_NODE_02:candidate};
 let row={cluster_id:'DB02',node_id:'DB02-01',instance_id:id,schema_version:21};
 let candidateRow={cluster_id:'DB01',node_id:'DB01-02',instance_id:candidate,schema_version:5},candidateProbes=0;
 const plugin=createDatabasePlugin(env,{adapter:secret=>({
  health:async()=>{if(secret===env.DATABASE_URL_2_NODE_02)candidateProbes++;},
  identity:async()=>secret===env.DATABASE_URL_2_NODE_02?candidateRow:row,registry:async expected=>{
   assert.equal(secret,env.DATABASE_URL_3);assert.deepEqual(expected,{instance:id,versions:[12,13,14,15,16,17,18,19,20,21]});
   return {version:'3',nodes:[{cluster:'DB02',node:'DB02-01',binding:'DATABASE_URL_3',instance:id,version:'1'},
    {cluster:'DB01',node:'DB01-01',binding:'DATABASE_URL_2',instance:id,version:'2'}],
    candidates:[{cluster:'DB01',node:'DB01-02',binding:'DATABASE_URL_2_NODE_02',version:'3',lifecycle:'VALIDATING',instance:candidate}]};
  }
 })});plugin.start();
 let result=await plugin.execute('probe',{node:'DB02-01'},admin);assert.equal(result.schemaVerified,true);assert.equal(result.lifecycle,'REGISTERED');
 row={...row,schema_version:13};result=await plugin.execute('probe',{node:'DB02-01'},admin);
 assert.equal(result.health,'healthy');assert.equal(result.schemaVerified,false);assert.equal(result.schemaStatus,'mismatch');
 const registry=await plugin.execute('registry',{},admin);
 assert.equal(registry.registryVersion,'3');assert.deepEqual(registry.nodes.map(n=>n.configurationMatches),[true,false]);
 assert.deepEqual(registry.candidates,[{cluster:'DB01',node:'DB01-02',binding:'DATABASE_URL_2_NODE_02',version:'3',lifecycle:'VALIDATING',configuration:'configured',health:'unknown',schemaVerified:false}]);
 assert(!JSON.stringify(registry).includes(candidate));
 assert.equal((await plugin.execute('probe',{node:'DB01-02'},admin)).schemaVerified,true);
 candidateRow={...candidateRow,node_id:'DB01-01'};
 assert.equal((await plugin.execute('probe',{node:'DB01-02'},admin)).schemaStatus,'mismatch');
 await assert.rejects(plugin.execute('probe',{node:'DB01-03'},admin),{code:'DB_PLUGIN_NOT_READY'});
 env.DATABASE_URL_2_NODE_02=env.DATABASE_URL_2;
 await assert.rejects(plugin.execute('probe',{node:'DB01-02'},admin),{code:'DB_PLUGIN_NOT_READY'});
 assert.equal(candidateProbes,2);
 assert(!JSON.stringify(registry).includes(id));await assert.rejects(plugin.execute('registry',{sql:'UPDATE'},admin),{code:'DB_PLUGIN_INVALID'});
 await assert.rejects(plugin.execute('registry',{}),{code:'DB_PLUGIN_DENIED'});
});

test('DB00 probe intent coalesces concurrent loads and stores size on manual request only',async()=>{
 let now=1000,contacts=0,sizes=0,finishProbe;
 const env=configured();
 const instance=createDatabasePlugin(env,{now:()=>now,adapter:()=>({
  async health(){contacts++;if(contacts===1)await new Promise(resolve=>{finishProbe=resolve});},
  async storage(){sizes++;return '16384';},
  async identity(){throw Error('Legacy DB00 must not request a plugin identity');},
 })});
 instance.start();
 const pending=instance.execute('probe-intent',{},admin);
 assert.equal(contacts,1);
 const coalesced=await instance.execute('probe-intent',{},admin);
 assert.deepEqual(coalesced,{scope:'isolate',probed:null,items:[]});
 finishProbe();
 const result=await pending;
 assert.equal(result.probed,'DB00-01');
 assert.equal(result.items[0].id,'DB00-01');
 assert.equal(result.items[0].schemaStatus,'not-applicable');
 assert.equal(result.items[0].health,'healthy');
 assert.equal(sizes,0);
 await instance.execute('probe-intent',{},admin);
 assert.equal(contacts,1);
 now=2000;
 await instance.execute('probe',{node:'DB00-01'},admin);
 const cached=await instance.execute('overview',{},admin);
 assert.equal(cached.clusters[0].nodes[0].probe.storage.bytes,'16384');
 const series=await instance.execute('metrics',{module:'health',metric:'storageBytes',cluster:'DB00',node:'DB00-01',from:0,to:3000},admin);
 assert.deepEqual(series.points,[{node:'DB00-01',at:2000,value:16384}]);
 assert.equal(series.unit,'bytes');
});
