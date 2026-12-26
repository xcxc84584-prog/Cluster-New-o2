import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';
import {boundControlAdapter} from '../src/plugins/database/control-budget.mjs';
const url=host=>'postgresql://fixture:fixture@'+host+'.neon.tech/db';
const env={O2_DATABASE_URL:url('ep-main'),DATABASE_URL_3:url('ep-state'),DATABASE_PLUGIN_ID_DB02:id(),
 DATABASE_PLUGIN_STATE_ENABLED:'1',DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'3000'};
const owner=id(),tenant=id(),actor=id();
const coordinator=({deny=false,trace=[]}={})=>({ready:true,poolId:'db02.state',ownerId:owner,
 acquirePermit:async p=>{trace.push(['acquire',p.operationName,p.tenantId]);return deny?{granted:false,reason:'POOL_EXHAUSTED'}:{granted:true,permitId:id(),token:'1',leaseUntil:new Date(Date.now()+2000).toISOString()};},
 releasePermit:async p=>{trace.push(['release',p.outcome]);return {status:p.outcome==='unknown'?'QUARANTINED':'RELEASED'};}
});
test('DB02 internal factories remain default off, management API cannot enter state or index',async()=>{
 const plugin=createDatabasePlugin({...env,DATABASE_PLUGIN_STATE_ENABLED:'0'});plugin.start();
 for(const method of ['statePlane','cache','indexPlane'])assert.throws(()=>plugin[method](),{code:'DB_PLUGIN_STATE_UNAVAILABLE'});
 await assert.rejects(plugin.execute('state.read',{}, {authorized:true}),{code:'DB_PLUGIN_INVALID'});
 await plugin.dispose();
});
test('state cache and index reuse exact DB02 pool; L1 adds no cache RPC, denial before admission, drain closes gateways',async()=>{
 const trace=[],permitCoordinator=coordinator({trace}),plugin=createDatabasePlugin(env);plugin.start();
 const descriptors={meta:{kind:'derived',version:'1',authorize:async()=>({tenant,actor,scope:'meta',revision:'1'}),read:async()=>({revision:'1',value:'value'})}};
 const cache=plugin.cache({permitCoordinator,descriptors,adapter:{claim:async()=>({status:'claimed',token:id()}),publish:async()=>true,invalidate:async()=>true}});
 const req={namespace:'meta',key:'one',consistency:'eventual'};
 assert.equal((await cache.read(req,{})).value,'value');
 const first=trace.length;assert.equal(first,4);
 assert.equal((await cache.read(req,{})).tier,'L1');assert.equal(trace.length,first);
 const index=plugin.indexPlane({permitCoordinator,authorize:async(_,ctx)=>ctx,adapter:()=>({mapping:async()=>({authoritative:false}),page:async()=>({authoritative:false}),apply:async()=>({authoritative:false})})});
 await assert.rejects(index.page({tenantId:tenant,kind:'state'},{tenantId:id()}),{code:'INDEX_DENIED'});assert.equal(trace.length,first);
 assert.equal((await index.page({tenantId:tenant,kind:'state'},{tenantId:tenant})).authoritative,false);
 assert.deepEqual(trace.slice(first),[['acquire','index.page',tenant],['release','ok']]);
 await plugin.drain();await assert.rejects(cache.read(req,{}),{code:'DB_PLUGIN_STATE_UNAVAILABLE'});
 assert.throws(()=>plugin.indexPlane(),{code:'DB_PLUGIN_STATE_UNAVAILABLE'});
 await plugin.dispose();
});
test('control budget accounts physical trips and does not replay unknown or denied work',async()=>{
 const policy={operationBudgetMs:2000,permitTtlMs:2000,maxConcurrency:4,cleanupReserveMs:100};
 const trace=[],metrics=[];let invoked=0;
 const adapter={rpc:async()=>{invoked++;throw Error('lost ack');}};
 const make=c=>boundControlAdapter(adapter,{coordinator:c,policy,controller:{recordPhysical:r=>metrics.push(r)},operations:{rpc:{name:'index.page'}}});
 await assert.rejects(make(coordinator({trace})).rpc([id(),tenant]),/lost ack/);
 assert.equal(invoked,1);assert.equal(metrics[0].sqlRoundTrips,1);assert.equal(metrics[0].permitRoundTrips,2);assert.equal(metrics[0].unknownSqlRoundTrips,1);assert.equal(metrics[0].observedQuarantinedPermitUnits,1);
 assert.deepEqual(trace,[['acquire','index.page',tenant],['release','unknown']]);
 await assert.rejects(make(coordinator({deny:true})).rpc([id(),tenant]),{code:'POOL_EXHAUSTED'});
 assert.equal(invoked,1);assert.equal(metrics[1].sqlRoundTrips,0);
});
