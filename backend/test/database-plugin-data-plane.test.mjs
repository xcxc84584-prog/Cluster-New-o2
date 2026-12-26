import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createDatabaseDataPlane,neonResourceAdapter} from '../src/plugins/database/data-plane.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

const id=()=>crypto.randomUUID();
const node=id(),tenant=id(),otherTenant=id(),owner=id(),resourceId=id();
const url=host=>'postgresql://fixture:fake-secret@'+host+'.neon.tech/test';
const env=()=>({O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-data'),DATABASE_URL_3:url('ep-state'),DATABASE_URL_4:url('ep-backup'),
 DATABASE_PLUGIN_ID_DB01:node,DATABASE_PLUGIN_DATA_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'20000'});
const context=(overrides={})=>({tenantId:tenant,epoch:'1',leaseOwner:owner,leaseToken:'1',deadlineAt:Date.now()+20000,...overrides});
const req=(operation,input,operationId=operation==='resource.read'||operation==='resource.list'?undefined:id())=>({
 version:1,requestId:id(),traceId:id(),operation,deadlineAt:Date.now()+20000,input,...(operationId===undefined?{}:{operationId})
});
const record=(version='1',title='fixture')=>({resourceId,kind:'note',title,version,deleted:false});

test('DB01 gateway is disabled by default, authorizes internal context and rejects arbitrary SQL/tenant/route before provider',async()=>{
 let calls=0;
 const adapter=()=>{calls++;throw Error('never create adapter');};
 const disabled=createDatabaseDataPlane({...env(),DATABASE_PLUGIN_DATA_ENABLED:'0'},{adapter,authorize:async c=>c});
 assert.equal((await disabled.execute(req('resource.read',{resourceId}),context())).error.code,'DB_PLUGIN_NOT_READY');
 const gateway=createDatabaseDataPlane(env(),{adapter,authorize:async()=>null});
 for(const request of [
   {...req('resource.read',{resourceId}),tenantId:otherTenant},
   {...req('resource.read',{resourceId}),cluster:'DB00'},
   req('resource.read',{resourceId,sql:'SELECT *'}),
   req('constructor',{}),req('resource.list',{limit:1001}),
   req('resource.update',{resourceId,kind:'note',title:'fixture',expectedVersion:'99999999999999999999'})
 ])assert.equal((await gateway.execute(request,context())).error.code,'DB_PLUGIN_INVALID');
 assert.equal((await gateway.execute(req('resource.read',{resourceId}),context())).error.code,'DB_PLUGIN_DENIED');
 assert.equal(calls,0);
});

test('gateway routes only to captured DB01, snapshots input, passes exact typed parameters and scoped identity',async()=>{
 const e=env(),operation=id(),request=req('resource.create',{resourceId,kind:'note',title:'fixture'},operation);
 const gateway=createDatabaseDataPlane(e,{
   authorize:async(c,op,meta)=>{assert.equal(op.namespace,'database.resource');assert.equal(op.cluster,'DB01');assert.equal(meta.input.title,'fixture');
     request.input.title='modified';return c;},
   adapter:connection=>{assert.equal(connection,url('ep-data'));return {mutate:async(args,signal)=>{
     assert.deepEqual(args,[node,tenant,'1',owner,'1',operation,'create',resourceId,null,'note','fixture']);
     assert.equal(signal.aborted,false);return {operationId:operation,eventId:id(),resource:record()};
   }}}
 });
 e.DATABASE_URL_2=e.O2_DATABASE_URL; // no later config mutation can reroute this instance
 const response=await gateway.execute(request,context());
 assert.equal(response.status,'committed');assert.equal(response.output.resource.title,'fixture');
 assert.equal(response.requestId,request.requestId);assert.equal(response.traceId,request.traceId);
});

test('the opt-in DB02 route map is read after authorization and before DB01 dispatch',async()=>{
 const control=id(),calls=[];
 const e={...env(),DATABASE_PLUGIN_ID_DB02:control,DATABASE_PLUGIN_ROUTING_ENABLED:'1'};
 const route={namespace:'database.resource',version:'1',hash:1,lower:0,upper:65536,node:'DB01-01',instance:node};
 let selected=route;
 const gateway=createDatabaseDataPlane(e,{
  authorize:async c=>{calls.push('auth');return c;},
  permitCoordinator:{acquirePermit:async()=>({granted:true,permitId:id(),token:'1'}),releasePermit:async()=>({status:'RELEASED'})},
  routeAdapter:(connection,instance)=>{assert.equal(connection,e.DATABASE_URL_3);assert.equal(instance,control);
   return async key=>{calls.push('route');assert.equal(key,tenant);return selected;};},
  adapter:()=>({read:async()=>{calls.push('read');return record();}})
 });
 const response=await gateway.execute(req('resource.read',{resourceId}),context());
 assert.equal(response.status,'ok');assert.equal(response.meta.routeVersion,'1');assert.equal(response.meta.sqlRoundTrips,2);
 assert.deepEqual(calls,['auth','auth','route','read']);
 selected={...route,node:'DB01-02'};
 const rejected=await gateway.execute(req('resource.read',{resourceId}),context());
 assert.equal(rejected.error.code,'DB_PLUGIN_ROUTE_UNAVAILABLE');assert.equal(calls.filter(c=>c==='read').length,1);
});

test('dispatch loss is unknown, no automatic retries; explicit SQL rejection is failed and errors are redacted',async()=>{
 let calls=0;const operation=id(),receipt={operationId:operation,eventId:id(),resource:record()};
 const gateway=createDatabaseDataPlane(env(),{authorize:async c=>c,adapter:()=>({
   mutate:async()=>{calls++;throw Error('postgresql://fixture:fake-secret@host');},
   lookup:async()=>receipt
 })});
 const failed=await gateway.execute(req('resource.create',{resourceId,kind:'note',title:'fixture'},operation),context());
 assert.equal(failed.status,'unknown');assert.equal(calls,1);assert(!JSON.stringify(failed).includes('fake-secret'));
 const reconciled=await gateway.execute(req('resource.operation',{},operation),context({epoch:undefined,leaseOwner:undefined,leaseToken:undefined}));
 assert.equal(reconciled.status,'committed');assert.equal(reconciled.output.eventId,receipt.eventId);
 const rejection=createDatabaseDataPlane(env(),{authorize:async c=>c,adapter:()=>({mutate:async()=>{throw Object.assign(Error('FENCE_REJECTED'),{code:'P0001'})}})});
 assert.deepEqual((await rejection.execute(req('resource.create',{resourceId,kind:'note',title:'fixture'}),context())).error,{code:'FENCE_REJECTED'});
 const absent=createDatabaseDataPlane(env(),{authorize:async c=>c,adapter:()=>({lookup:async()=>null})});
 assert.equal((await absent.execute(req('resource.operation',{},id()),context())).status,'unknown');
});

test('dynamic caller and authorization deadline bound dispatch without retry, lease fields are mandatory',async()=>{
 let calls=0;const gateway=createDatabaseDataPlane(env(),{authorize:async c=>c,adapter:()=>({
   mutate:()=>{calls++;return new Promise(()=>{});}
 })});
 assert.equal((await gateway.execute(req('resource.create',{resourceId,kind:'note',title:'fixture'}),context({leaseToken:undefined}))).error.code,'DB_PLUGIN_DENIED');
 assert.equal((await gateway.execute({...req('resource.read',{resourceId}),deadlineAt:Date.now()-1},context())).error.code,'DB_PLUGIN_DEADLINE');
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),20);
 try{
  const result=await gateway.execute(req('resource.create',{resourceId,kind:'note',title:'fixture'}),context(),{signal:controller.signal});
  assert.equal(result.status,'unknown');assert.equal(calls,1);
 }finally{clearTimeout(timer);}
});

test('Neon adapter uses only registered parameterized statements, never raw SQL',async()=>{
 const signal=new AbortController().signal,queries=[];
 const adapter=neonResourceAdapter(url('ep-data'),target=>({
   query:async(sql,args,options)=>{assert.equal(target,url('ep-data'));assert.equal(options.fetchOptions.signal,signal);queries.push({sql,args});return [{value:null}];}
 }));
 await adapter.read([node,tenant,'1',resourceId],signal);
 await adapter.list([node,tenant,'1',null,5],signal);
 await adapter.lookup([node,tenant,id()],signal);
 assert(queries.every(q=>q.sql.startsWith('SELECT cluster_db_plugin.resource_')&&q.sql.includes('$1::uuid')));
 assert.equal(queries[0].args[3],resourceId);
});

test('real PostgreSQL: v2 upgrade, concurrent idempotency, tenant CAS, lost ACK, tombstone, atomic rollback & outbox',
 {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});await admin.connect();
 const suffix=id().replaceAll('-',''),database='dbp_data_'+suffix,role='dbp_worker_'+suffix;
 let created=false,first,second,control;
 try{
   await admin.query('CREATE ROLE '+role+' LOGIN');await admin.query('CREATE DATABASE '+database);created=true;
   const conn=new URL(origin);conn.pathname='/'+database;
   control=new Client({connectionString:conn.toString()});await control.connect();
   const {rows:[dbOwner]}=await control.query('SELECT current_user AS owner');
   const plan={cluster:'DB01',node:'DB01-01',instance:node,database,owner:dbOwner.owner,role,budget:30000};
   // Simulate an already provisioned v2 DB01 with an existing authority row.
   for(const [i,file] of ['001-common.sql','002-authority.sql'].entries()){
     const sql=await readFile(new URL('../../database-plugin/migrations/'+file,import.meta.url),'utf8');
     await control.query(sql);
     if(i===0)await control.query("INSERT INTO cluster_db_plugin.node_identity(cluster_id,node_id,instance_id) VALUES('DB01','DB01-01',$1)",[node]);
     await control.query('INSERT INTO cluster_db_plugin.migrations(version,checksum) VALUES($1,$2)',[i+1,createHash('sha256').update(sql).digest('hex')]);
   }
   for(const t of [tenant,otherTenant])await control.query("SELECT cluster_db_plugin.register_partition('database.resource',$1,60000)",[t]);
   const upgrade=await provisionDatabase(control,plan);assert.equal(upgrade.version,5);
   assert.deepEqual(await provisionDatabase(control,plan),upgrade);
   assert.equal((await control.query("SELECT to_regclass('cluster_db_plugin.registry_nodes') AS t")).rows[0].t,null);
   first=new Client({connectionString:conn.toString()});second=new Client({connectionString:conn.toString()});
   await Promise.all([first.connect(),second.connect()]);
   for(const client of [first,second])await client.query('SET ROLE '+role);
   for(const t of [tenant,otherTenant])await first.query("SELECT * FROM cluster_db_plugin.acquire_lease('database.resource',$1,1,$2,30000)",[t,owner]);
   await assert.rejects(first.query('SELECT * FROM cluster_db_plugin.resource_catalog'),{code:'42501'});
   await assert.rejects(first.query('SELECT * FROM cluster_db_plugin.outbox'),{code:'42501'});
   await assert.rejects(first.query('SELECT * FROM cluster_db_plugin.operation_ledger'),{code:'42501'});
   await assert.rejects(first.query("SELECT cluster_db_plugin.resource_mutate($1,$2,1,$3,1,$4,'create',$5,NULL,'note','wrong target')",
     [id(),tenant,owner,id(),id()]),/RESOURCE_TARGET_MISMATCH/);
   const make=(client,loseAck=false)=>createDatabaseDataPlane(env(),{authorize:async c=>c,adapter:target=>neonResourceAdapter(target,()=>({
     query:async(sql,args)=>{const result=await client.query(sql,args);if(loseAck&&sql.includes('resource_mutate'))throw Error('fixture acknowledgement lost');return result.rows;}
   }))});
   const a=make(first),b=make(second),call=(gateway,request,ctx=context())=>gateway.execute(request,ctx);
   const create=req('resource.create',{resourceId,kind:'note',title:'first'});
   const [r1,r2]=await Promise.all([call(a,create),call(b,create)]);
   assert.equal(r1.status,'committed');assert.equal(r2.status,'committed');assert.deepEqual(r1.output,r2.output);
   const totals=async()=> (await control.query("SELECT (SELECT count(*) FROM cluster_db_plugin.resource_catalog)::int AS resources,(SELECT count(*) FROM cluster_db_plugin.operation_ledger)::int AS receipts,(SELECT count(*) FROM cluster_db_plugin.outbox)::int AS events")).rows[0];
   assert.deepEqual(await totals(),{resources:1,receipts:1,events:1});
   assert.equal((await call(a,{...create,input:{...create.input,title:'changed'}})).error.code,'OPERATION_PAYLOAD_CONFLICT');
   assert.equal((await call(a,req('resource.read',{resourceId}),context({tenantId:otherTenant}))).output,null);
   assert.equal((await call(a,req('resource.operation',{},create.operationId),context({tenantId:otherTenant}))).status,'unknown');
   const update1=req('resource.update',{resourceId,kind:'note',title:'second',expectedVersion:'1'});
   const update2=req('resource.update',{resourceId,kind:'note',title:'third',expectedVersion:'1'});
   const updates=await Promise.all([call(a,update1),call(b,update2)]);
   assert.equal(updates.filter(x=>x.status==='committed').length,1);
   assert.equal(updates.find(x=>x.status==='failed').error.code,'RESOURCE_VERSION_CONFLICT');
   assert.deepEqual(await totals(),{resources:1,receipts:2,events:2});
   const lost=req('resource.create',{resourceId:id(),kind:'note',title:'lost ACK'});
   assert.equal((await call(make(first,true),lost)).status,'unknown');
   const ack=await call(a,req('resource.operation',{},lost.operationId));
   assert.equal(ack.status,'committed');assert.deepEqual((await call(b,lost)).output,ack.output);
   const isolated=req('resource.create',{resourceId:id(),kind:'other',title:'other tenant'});
   assert.equal((await call(b,isolated,context({tenantId:otherTenant}))).status,'committed');
   const page1=await call(a,req('resource.list',{limit:1}));assert.equal(page1.output.items.length,1);assert(page1.output.nextCursor);
   const page2=await call(a,req('resource.list',{limit:1,after:page1.output.nextCursor}));
   assert.equal(page2.output.items.length,1);assert.equal(page2.output.nextCursor,null);
   assert.notEqual(page1.output.items[0].resourceId,page2.output.items[0].resourceId);
   assert(![page1.output.items[0].resourceId,page2.output.items[0].resourceId].includes(isolated.input.resourceId));
   const before=await totals();
   await control.query("CREATE FUNCTION cluster_db_plugin.fixture_abort_event() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture outbox failure'; END$$");
   await control.query('CREATE TRIGGER fixture_outbox_fail BEFORE INSERT ON cluster_db_plugin.outbox FOR EACH ROW EXECUTE FUNCTION cluster_db_plugin.fixture_abort_event()');
   const rollback=req('resource.create',{resourceId:id(),kind:'note',title:'must rollback'});
   assert.equal((await call(a,rollback)).status,'unknown');
   assert.deepEqual(await totals(),before);
   assert.equal((await call(a,req('resource.operation',{},rollback.operationId))).status,'unknown');
   await control.query('DROP TRIGGER fixture_outbox_fail ON cluster_db_plugin.outbox; DROP FUNCTION cluster_db_plugin.fixture_abort_event()');
   const deletion=req('resource.delete',{resourceId,expectedVersion:'2'});
   assert.equal((await call(a,deletion)).output.resource.deleted,true);
   assert.equal((await call(a,req('resource.read',{resourceId}))).output,null);
   const tombstone=(await control.query("SELECT payload FROM cluster_db_plugin.outbox WHERE event_type='delete'")).rows[0].payload;
   assert.deepEqual(tombstone,{resourceId,version:'3',deleted:true});
   assert.equal((await call(a,req('resource.create',{resourceId,kind:'note',title:'recreate'}))).error.code,'RESOURCE_VERSION_CONFLICT');
   await control.query("SELECT cluster_db_plugin.fence_partition('database.resource',$1,1)",[tenant]);
   assert.equal((await call(a,req('resource.create',{resourceId:id(),kind:'note',title:'stale'}))).error.code,'FENCE_REJECTED');
   assert.equal((await call(a,req('resource.read',{resourceId}))).error.code,'FENCE_REJECTED');
   assert.deepEqual((await call(a,create)).output,r1.output); // committed replay, not a write
 }finally{
   for(const client of [first,second,control])if(client)await client.end().catch(()=>{});
   if(created)await admin.query('DROP DATABASE '+database);
   await admin.query('DROP ROLE IF EXISTS '+role);await admin.end();
 }
});

test('plugin lifecycle drains admitted typed data operations and blocks new operations',async()=>{
 const {createDatabasePlugin}=await import('../src/plugins/database/index.mjs');
 const plugin=createDatabasePlugin(env()),operationId=id();
 let release,started;
 const pending=new Promise(resolve=>release=resolve),begin=new Promise(resolve=>started=resolve);
 const gateway=plugin.dataPlane({authorize:async c=>c,adapter:()=>({mutate:()=>{started();return pending;}}),
   permitCoordinator:{ready:true,acquirePermit:async()=>({granted:true,permitId:id(),token:'1'}),releasePermit:async()=>({status:'RELEASED'})}});
 const request=req('resource.create',{resourceId,kind:'note',title:'fixture'},operationId);
 assert.equal((await gateway.execute(request,context())).error.code,'DB_PLUGIN_NOT_READY');
 plugin.start();
 const active=gateway.execute(request,context());await begin;
 const draining=plugin.drain();
 assert.equal((await gateway.execute(request,context())).error.code,'DB_PLUGIN_NOT_READY');
 release({operationId,eventId:id(),resource:{...record(),secret:'must not return'},internal:'must not return'});
 const result=await active;await draining;
 assert.equal(result.status,'committed');assert(!JSON.stringify(result).includes('must not return'));
 await plugin.dispose();assert.equal((await gateway.execute(request,context())).error.code,'DB_PLUGIN_NOT_READY');
});
